import path from "path";
import { promises as fs } from "fs";
import {
  ApplyRequest,
  ApplyResult,
  ApplySource,
  ApplyTarget,
  HookEntry,
  McpServer,
  MinderConfig,
  ScanResult,
} from "../types";
import { LIBRARY } from "./library";
import { readConfig } from "../config";
import { getCachedScan, setCachedScan, invalidateCache as invalidateScanCache } from "../cache";
import { scanAllProjects, toSlug } from "../scanner";
import { extractHookEntries, scanClaudeHooks } from "../scanner/claudeHooks";
import { tryParseJsonc } from "../scanner/util/jsonc";
import { scanMcpServers } from "../scanner/mcpServers";
import { invalidateCatalogCache } from "../indexer/catalog";
import { invalidateClaudeConfigRouteCache } from "@/app/api/claude-config/route";
import { invalidateCommandsRouteCache } from "@/app/api/commands/route";
import os from "os";
import { walkProjectCommands, walkUserCommands } from "../indexer/walkCommands";
import { walkProjectAgents, walkUserAgents } from "../indexer/walkAgents";
import { walkProjectSkills, walkUserSkills } from "../indexer/walkSkills";
import { loadProvenanceContext } from "../indexer/provenance";
import { getUserConfig } from "../userConfigCache";
import type { AgentEntry, SkillEntry } from "../indexer/types";
import { applySingleFile, applyDirectory } from "./applyFile";
import { applyHook } from "./applyHook";
import { applyMcp } from "./applyMcp";
import { applyPlugin } from "./applyPlugin";
import { applyWorkflow } from "./applyWorkflow";
import { applySettings } from "./applySettings";
import { ensureInsideDevRoots, assertProjectConfigContained, assertTargetConfigNotLinked, PathSafetyError } from "./pathSafety";
import { explodeHookCommands, findHookByKey, findMcpByKey } from "./unitKey";
import { scanProjectPluginEnables } from "../scanner/projectPlugins";
import { recordPreWrite, removeBackup, type BackupId } from "../configHistory";
import { withFileLock } from "../atomicWrite";

/** Snapshot every target file before a non-dryRun apply mutates it.
 *  Returns the recorded BackupIds so callers can roll them back if the
 *  apply primitive turns out to be a no-op. Failure to snapshot is
 *  logged inside recordPreWrite and returns null — never blocks the
 *  apply (a missing backup is unfortunate, an aborted apply is worse).
 *
 *  Bundled-skill applies write whole directories and are intentionally
 *  skipped (per Wave 1.2 scope — directory backups are a separate
 *  retention problem).
 *
 *  Slug resolution: for `target.kind === "existing"` we use the
 *  existing slug; for `target.kind === "path"` we look it up in the
 *  cached scan so snapshots from `applyTemplate` (which routes
 *  bootstrapped projects through the path branch) still surface in
 *  `/api/config-history?project=<slug>` filtered queries. Returns
 *  undefined slug for paths that don't match a scanned project — those
 *  snapshots still record under the global manifest, just unscoped.
 *
 *  Known limitation: `applyHook` writes BOTH the target settings.json
 *  (which the dispatcher locks via withFileLocks) AND copies hook
 *  scripts into `.claude/hooks/` (NOT locked — the script destinations
 *  are computed inside applyHook based on invocation parsing, so the
 *  dispatcher can't know them up-front). Concurrent re-applies that
 *  overwrite the same script file therefore retain the snapshot/apply
 *  race for that secondary surface. The original PR-#59 review only
 *  flagged the primary settings.json write; in practice script
 *  collisions are rare (each hook entry copies a uniquely named
 *  script). Future work: thread script destinations back through to
 *  the dispatcher OR move snapshotting inside applyHook's lock
 *  callback per-script. */
async function snapshotBeforeApply(
  request: ApplyRequest,
  targetProjectPath: string,
  targetFiles: string[],
): Promise<BackupId[]> {
  if (request.dryRun) return [];
  const projectSlug = await resolveSnapshotSlug(request.target, targetProjectPath);
  const label = `apply-${request.unit.kind}:${request.unit.key}`;
  const ids: BackupId[] = [];
  for (const f of targetFiles) {
    // The path the apply already resolved, not the slug re-resolved: Config History scopes by it (#635),
    // and a dev-root reorder between two scans could map the slug to a different project.
    const id = await recordPreWrite(f, { projectSlug, projectPath: targetProjectPath, label });
    if (id) ids.push(id);
  }
  return ids;
}

/** The slug recorded with a snapshot, for display only (root order decides which same-named project owns
 *  an undecorated slug). applyTemplate routes new-project bootstraps through target.kind="path" BEFORE
 *  refreshing the scan cache, so the lookup can miss; the canonical toSlug derives what the scanner will. */
async function resolveSnapshotSlug(target: ApplyTarget, projectPath: string): Promise<string | undefined> {
  if (target.kind === "existing") return target.slug;
  const fromScan = (await getOrLoadScan()).projects.find((p) => p.path === projectPath)?.slug;
  const dirName = path.basename(projectPath);
  return fromScan ?? (dirName ? toSlug(dirName) : undefined);
}

/** Roll back snapshots when an apply primitive turned out to be a
 *  no-op (skipped, would-apply, or errored). The snapshot was recorded
 *  before we knew the apply's verdict; without rollback, the manifest
 *  fills with misleading "restore points" for events that didn't
 *  change disk — bloating prune work and confusing the Config History
 *  tab. Rollback failures are swallowed inside removeBackup. */
async function finalizeSnapshots<T extends ApplyResult>(
  ids: BackupId[],
  result: T,
): Promise<T> {
  if (ids.length === 0) return result;
  const wroteToDisk =
    result.ok && (result.status === "applied" || result.status === "merged");
  if (!wroteToDisk) {
    await Promise.all(ids.map((id) => removeBackup(id)));
  }
  return result;
}

/** Run `fn` with file locks held on every path in `files` for the entire
 *  duration. Locks are acquired in sorted order so two concurrent calls
 *  with overlapping path sets never deadlock (canonical AB/BA fix).
 *
 *  Used by the dispatchers to ensure snapshot-then-apply runs as one
 *  atomic unit per target file: without this, two concurrent applies
 *  on the same file could each snapshot the pre-A bytes (because
 *  snapshot was outside the lock), and the second restore would skip
 *  past A entirely. withFileLock is reentrant, so the apply primitive's
 *  internal `withFileLock(targetMcpPath, ...)` (or equivalent) runs as
 *  a no-op when the dispatcher already holds it. */
async function withFileLocks<T>(
  files: string[],
  fn: () => Promise<T>,
): Promise<T> {
  if (files.length === 0) return fn();
  const sorted = [...new Set(files.map((f) => path.resolve(f)))].sort();
  // Build the nested call right-to-left so the outermost lock is the
  // first sorted path, and the innermost callback is `fn`.
  let inner: () => Promise<T> = fn;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const file = sorted[i];
    const prevInner = inner;
    inner = () => withFileLock(file, prevInner);
  }
  return inner();
}

/** Resolved source location: either a virtual-project root path (with a slug
 *  used only by walkers for entry-id construction) or a user-scope flag. */
type ResolvedSource =
  | { kind: "project"; path: string; slug: string }
  | { kind: "user" };

function resolveSource(source: ApplySource, scan: ScanResult): ResolvedSource | { error: { code: string; message: string } } {
  switch (source.kind) {
    case "user":
      return { kind: "user" };
    case "project": {
      const proj = scan.projects.find((p) => p.slug === source.slug);
      if (!proj) {
        return { error: { code: "UNKNOWN_SOURCE_PROJECT", message: `No project with slug "${source.slug}".` } };
      }
      return { kind: "project", path: proj.path, slug: proj.slug };
    }
    case "path":
      // Internal-only — used by the template apply layer with snapshot bundles
      // and live-source projects. Slug is a synthetic placeholder used only by
      // walkers when they construct entry ids.
      return { kind: "project", path: source.path, slug: "template" };
    case "library":
      // Library sources are intercepted by applyUnit before resolveSource is
      // called, so this branch should never be reached.
      return { error: { code: "UNEXPECTED_LIBRARY_SOURCE", message: "Library source reached resolveSource — this is a bug." } };
  }
}

/** Where a source's files must stay once links are resolved. Only repository-controlled sources are bounded;
 *  `~/.claude` is the user's own and routinely holds links to a dotfiles checkout (#640). */
function containRoot(source: ResolvedSource): string | undefined {
  return source.kind === "project" ? source.path : undefined;
}

function resolveTarget(target: ApplyTarget, scan: ScanResult): { path: string } | { error: { code: string; message: string } } {
  switch (target.kind) {
    case "existing": {
      const proj = scan.projects.find((p) => p.slug === target.slug);
      if (!proj) {
        return { error: { code: "UNKNOWN_TARGET_PROJECT", message: `No project with slug "${target.slug}".` } };
      }
      return { path: proj.path };
    }
    case "new":
      // applyUnit doesn't bootstrap directories — the template apply layer
      // handles "new" by creating the directory first, then dispatching with
      // target.kind === "path". Reject here so a misuse is loud.
      return {
        error: {
          code: "UNSUPPORTED_TARGET",
          message: `applyUnit doesn't accept target.kind="new"; route via applyTemplate instead.`,
        },
      };
    case "path":
      return { path: target.path };
  }
}

/** Resolve a library source by writing item content to a temp dir, then
 *  re-entering applyUnit with source.kind="path". The temp dir is cleaned up
 *  after the apply completes (success or failure). */
async function applyFromLibrary(
  request: ApplyRequest,
  safeTargetPath: string,
): Promise<ApplyResult> {
  const libSrc = request.source as { kind: "library"; libraryId: string };
  const item = LIBRARY.find((i) => i.id === libSrc.libraryId);
  if (!item) {
    return errorResult("LIBRARY_ITEM_NOT_FOUND", `Library item "${libSrc.libraryId}" not found.`);
  }

  let relPath: string;
  switch (item.kind) {
    case "agent":   relPath = path.join(".claude", "agents",   `${item.slug}.md`); break;
    case "skill":   relPath = path.join(".claude", "skills",   `${item.slug}.md`); break;
    case "command": relPath = path.join(".claude", "commands", `${item.slug}.md`); break;
    default:
      return errorResult("UNSUPPORTED_LIBRARY_KIND", `Library kind "${(item as { kind: string }).kind}" is not supported for apply.`);
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pm-lib-"));
  try {
    const tmpFile = path.join(tmpDir, relPath);
    await fs.mkdir(path.dirname(tmpFile), { recursive: true });
    await fs.writeFile(tmpFile, item.content, "utf-8");

    // Use path source/target to skip redundant resolution in the recursive call.
    // Override unit.key for skills: the dispatcher's findSkill splits on ":" to get
    // [slug, layout], so bare slugs produce layout=undefined and UNIT_NOT_FOUND.
    const pathRequest: ApplyRequest = {
      ...request,
      unit: {
        kind: item.kind,
        key: item.kind === "skill" ? `${item.slug}:standalone` : item.slug,
      },
      source: { kind: "path", path: tmpDir },
      target: { kind: "path", path: safeTargetPath },
    };
    return applyUnit(pathRequest);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Top-level orchestrator. Resolves source + target paths, dispatches to the
 * right primitive, and (on a successful non-dryRun) invalidates the caches
 * that the dashboard / browsers read from.
 */
export async function applyUnit(request: ApplyRequest): Promise<ApplyResult> {
  const config = await readConfig();
  const scan = await getOrLoadScan();

  const targetResolved = resolveTarget(request.target, scan);
  if ("error" in targetResolved) {
    return errorResult(targetResolved.error.code, targetResolved.error.message);
  }

  let safeTargetPath: string;
  try {
    safeTargetPath = ensureInsideDevRoots(targetResolved.path, config);
    assertProjectConfigContained(safeTargetPath);
    await assertTargetConfigNotLinked(safeTargetPath);
  } catch (e) {
    if (e instanceof PathSafetyError) {
      return errorResult(e.code, e.message);
    }
    throw e;
  }

  // Library source: write item content to a temp dir, then re-enter as path source.
  if (request.source.kind === "library") {
    return applyFromLibrary(request, safeTargetPath);
  }

  const sourceResolved = resolveSource(request.source, scan);
  if ("error" in sourceResolved) {
    return errorResult(sourceResolved.error.code, sourceResolved.error.message);
  }
  if (sourceResolved.kind === "project") {
    try {
      assertProjectConfigContained(sourceResolved.path);
    } catch (e) {
      if (e instanceof PathSafetyError) return errorResult(e.code, e.message);
      throw e;
    }
  }

  // Dispatch by unit kind.
  let result: ApplyResult;
  try {
    switch (request.unit.kind) {
      case "agent":
        result = await dispatchAgent(request, sourceResolved, safeTargetPath);
        break;
      case "skill":
        result = await dispatchSkill(request, sourceResolved, safeTargetPath);
        break;
      case "command":
        result = await dispatchCommand(request, sourceResolved, safeTargetPath);
        break;
      case "hook":
        result = await dispatchHook(request, sourceResolved, safeTargetPath);
        break;
      case "mcp":
        result = await dispatchMcp(request, sourceResolved, safeTargetPath);
        break;
      case "plugin":
        result = await dispatchPlugin(request, sourceResolved, safeTargetPath);
        break;
      case "workflow":
        result = await dispatchWorkflow(request, sourceResolved, safeTargetPath);
        break;
      case "settingsKey":
        result = await dispatchSettings(request, sourceResolved, safeTargetPath);
        break;
      default:
        result = errorResult("UNKNOWN_UNIT_KIND", `Unsupported unit kind "${request.unit.kind}".`);
    }
  } catch (e) {
    result = errorResult("APPLY_THREW", (e as Error).message);
  }

  // Invalidate caches on a successful, non-dryRun apply. We invalidate every
  // catalog/route cache that could have served stale data for the unit kind
  // we just wrote, regardless of which kind it was — figuring out per-kind
  // which caches are affected is more error-prone than just clearing all four.
  if (result.ok && !request.dryRun && result.status !== "skipped") {
    invalidateScanCache();
    invalidateCatalogCache();
    invalidateClaudeConfigRouteCache();
    invalidateCommandsRouteCache();
  }

  return result;
}

async function dispatchAgent(
  request: ApplyRequest,
  source: ResolvedSource,
  targetProjectPath: string
): Promise<ApplyResult> {
  const entry = await findAgent(request.unit.key, source);
  if (!entry) return errorResult("UNIT_NOT_FOUND", `Agent "${request.unit.key}" not found in source.`);

  const sourceFile = entry.realPath ?? entry.filePath;
  const targetFile = path.join(targetProjectPath, ".claude", "agents", `${entry.slug}.md`);
  return withFileLocks([targetFile], async () => {
    const snaps = await snapshotBeforeApply(request, targetProjectPath, [targetFile]);
    return finalizeSnapshots(snaps, await applySingleFile({
      sourcePath: sourceFile,
      targetPath: targetFile,
      conflict: request.conflict,
      dryRun: request.dryRun,
      sourceRoot: containRoot(source),
      targetRoot: targetProjectPath,
    }));
  });
}

async function dispatchSkill(
  request: ApplyRequest,
  source: ResolvedSource,
  targetProjectPath: string
): Promise<ApplyResult> {
  const entry = await findSkill(request.unit.key, source);
  if (!entry) return errorResult("UNIT_NOT_FOUND", `Skill "${request.unit.key}" not found in source.`);

  if (entry.layout === "bundled") {
    const sourceDir = path.dirname(entry.realPath ?? entry.filePath);
    const targetDir = path.join(targetProjectPath, ".claude", "skills", entry.slug);
    // Bundled skills write a directory tree — directory snapshots are
    // out of scope for Wave 1.2 (TODO #56 covers files only).
    return applyDirectory({
      sourceDir,
      targetDir,
      conflict: request.conflict,
      dryRun: request.dryRun,
      sourceRoot: containRoot(source),
      targetRoot: targetProjectPath,
    });
  }
  const sourceFile = entry.realPath ?? entry.filePath;
  const targetFile = path.join(targetProjectPath, ".claude", "skills", `${entry.slug}.md`);
  return withFileLocks([targetFile], async () => {
    const snaps = await snapshotBeforeApply(request, targetProjectPath, [targetFile]);
    return finalizeSnapshots(snaps, await applySingleFile({
      sourcePath: sourceFile,
      targetPath: targetFile,
      conflict: request.conflict,
      dryRun: request.dryRun,
      sourceRoot: containRoot(source),
      targetRoot: targetProjectPath,
    }));
  });
}

async function dispatchCommand(
  request: ApplyRequest,
  source: ResolvedSource,
  targetProjectPath: string
): Promise<ApplyResult> {
  const entries =
    source.kind === "user"
      ? await walkUserCommands()
      : await walkProjectCommands(source.path, source.slug);
  const entry = entries.find((e) => e.slug === request.unit.key);
  if (!entry) return errorResult("UNIT_NOT_FOUND", `Command "${request.unit.key}" not found in source.`);

  const sourceFile = entry.realPath ?? entry.filePath;
  const targetFile = path.join(targetProjectPath, ".claude", "commands", `${entry.slug}.md`);
  return withFileLocks([targetFile], async () => {
    const snaps = await snapshotBeforeApply(request, targetProjectPath, [targetFile]);
    return finalizeSnapshots(snaps, await applySingleFile({
      sourcePath: sourceFile,
      targetPath: targetFile,
      conflict: request.conflict,
      dryRun: request.dryRun,
      sourceRoot: containRoot(source),
      targetRoot: targetProjectPath,
    }));
  });
}

async function dispatchHook(
  request: ApplyRequest,
  source: ResolvedSource,
  targetProjectPath: string
): Promise<ApplyResult> {
  let allEntries: HookEntry[];
  let sourceHooksDir: string;
  let sourceRootForRejection: string;

  if (source.kind === "user") {
    const userCfg = await getUserConfig();
    const userClaude = path.join(os.homedir(), ".claude");
    allEntries = [
      ...(await readUserHooksForCopy(path.join(userClaude, "settings.json"))),
      ...userCfg.hooks.entries.filter((e) => e.source !== "user"),
    ];
    sourceHooksDir = path.join(userClaude, "hooks");
    // Reject literal absolute paths into ~/.claude (would break in any other
    // user's checkout). We don't reject `~` itself — that's the user's home
    // dir and may legitimately appear in hook commands like `cd ~/.bashrc`.
    sourceRootForRejection = userClaude;
  } else {
    const hooksInfo = await scanClaudeHooks(source.path, { allOptions: true });
    allEntries = hooksInfo?.entries ?? [];
    sourceHooksDir = path.join(source.path, ".claude", "hooks");
    sourceRootForRejection = source.path;
  }

  const exploded = allEntries.flatMap(explodeHookCommands);
  const entry = findHookByKey(exploded, request.unit.key);
  if (!entry) return errorResult("UNIT_NOT_FOUND", `Hook "${request.unit.key}" not found in source.`);

  const targetFile = path.join(targetProjectPath, ".claude", "settings.json");
  return withFileLocks([targetFile], async () => {
    const snaps = await snapshotBeforeApply(request, targetProjectPath, [targetFile]);
    return finalizeSnapshots(snaps, await applyHook({
      entry,
      sourceHooksDir,
      sourceRootForRejection,
      sourceContainRoot: containRoot(source),
      targetProjectPath,
      conflict: request.conflict,
      dryRun: request.dryRun,
    }));
  });
}

/** The cached user config omits settings Minder doesn't show, so a copy re-reads the file for all of them. */
async function readUserHooksForCopy(settingsPath: string): Promise<HookEntry[]> {
  try {
    const doc = tryParseJsonc<{ hooks?: unknown }>(await fs.readFile(settingsPath, "utf-8"));
    return extractHookEntries(doc?.hooks, "user", settingsPath, { allOptions: true });
  } catch {
    return [];
  }
}

async function dispatchMcp(
  request: ApplyRequest,
  source: ResolvedSource,
  targetProjectPath: string
): Promise<ApplyResult> {
  let all: McpServer[];
  let sourceSlug: string | undefined;

  if (source.kind === "user") {
    const userCfg = await getUserConfig();
    // The user-scope merged list now includes read-only sources
    // (managed, desktop, plugin) alongside actual user-scope entries.
    // findMcpByKey matches by name only — without this filter, a
    // managed/desktop/plugin server sharing a name with a user-scope
    // one could win the lookup (managed-first merge order makes that
    // the typical outcome). applyMcp would then reject with
    // UNSUPPORTED_MCP_SOURCE_FOR_APPLY, surfacing as "can't apply"
    // even though a writable user-scope entry exists. Filtering to
    // writable sources here keeps the lookup honest.
    all = userCfg.mcpServers.servers.filter((s) => s.source === "user");
    sourceSlug = "user";
  } else {
    const mcpInfo = await scanMcpServers(source.path);
    // scanMcpServers now merges project-scope (.mcp.json) entries with
    // local-scope entries from ~/.claude.json projects[<path>].mcpServers.
    // Local entries are read-only — applyMcp rejects them — so filter
    // them out before name lookup so the apply doesn't deterministically
    // fail when a project has a local-scope shadow with the same name
    // (or pick the wrong duplicate when names match).
    all = (mcpInfo?.servers ?? []).filter((s) => s.source === "project");
    sourceSlug = source.slug;
  }

  // Ambiguity guard: even after the writable-source filter, the
  // user-scope list can still hold two entries with the same name —
  // one from ~/.claude/settings.json (legacy plugin-touched location)
  // and one from ~/.claude.json (Claude Code's actual user-scope
  // store). findMcpByKey matches by name only and would silently pick
  // the first by merge order, applying the WRONG entry's command/env.
  // Refuse to apply when ambiguous so the user is forced to clean up
  // the duplicate rather than getting silently-wrong behavior.
  const matches = all.filter((s) => s.name === request.unit.key);
  if (matches.length > 1) {
    const sources = matches.map((s) => s.sourcePath).join("; ");
    return errorResult(
      "AMBIGUOUS_MCP_SOURCE",
      `Multiple writable MCP servers named "${request.unit.key}" found in: ${sources}. ` +
        `Remove the duplicate from one of these files before applying.`,
    );
  }
  const server = matches[0] ?? findMcpByKey(all, request.unit.key);
  if (!server) return errorResult("UNIT_NOT_FOUND", `MCP server "${request.unit.key}" not found in source.`);

  const targetFile = path.join(targetProjectPath, ".mcp.json");
  return withFileLocks([targetFile], async () => {
    const snaps = await snapshotBeforeApply(request, targetProjectPath, [targetFile]);
    return finalizeSnapshots(snaps, await applyMcp({
      server,
      targetProjectPath,
      conflict: request.conflict,
      sourceSlug,
      dryRun: request.dryRun,
    }));
  });
}

async function dispatchWorkflow(
  request: ApplyRequest,
  source: ResolvedSource,
  targetProjectPath: string
): Promise<ApplyResult> {
  if (source.kind !== "project") {
    return errorResult(
      "UNSUPPORTED_SOURCE",
      "Workflow source must be a project (user-scope workflows don't exist)."
    );
  }
  const targetFile = path.join(targetProjectPath, ".github", "workflows", request.unit.key);
  return withFileLocks([targetFile], async () => {
    const snaps = await snapshotBeforeApply(request, targetProjectPath, [targetFile]);
    return finalizeSnapshots(snaps, await applyWorkflow({
      sourceProjectPath: source.path,
      workflowKey: request.unit.key,
      targetProjectPath,
      conflict: request.conflict,
      dryRun: request.dryRun,
    }));
  });
}

async function dispatchSettings(
  request: ApplyRequest,
  source: ResolvedSource,
  targetProjectPath: string
): Promise<ApplyResult> {
  const sourceSettingsFile =
    source.kind === "user"
      ? path.join(os.homedir(), ".claude", "settings.json")
      : path.join(source.path, ".claude", "settings.json");

  const targetFile = path.join(targetProjectPath, ".claude", "settings.json");
  return withFileLocks([targetFile], async () => {
    const snaps = await snapshotBeforeApply(request, targetProjectPath, [targetFile]);
    return finalizeSnapshots(snaps, await applySettings({
      settingsPath: request.unit.key,
      sourceSettingsFile,
      targetProjectPath,
      conflict: request.conflict,
      sourceScope: source.kind === "user" ? "user" : "project",
      dryRun: request.dryRun,
    }));
  });
}

async function dispatchPlugin(
  request: ApplyRequest,
  source: ResolvedSource,
  targetProjectPath: string
): Promise<ApplyResult> {
  // Verify the plugin is actually enabled in the source — refuse to template
  // a disabled or unknown enable. The applyPlugin primitive itself doesn't
  // re-read the source; that's the dispatch layer's job.
  let isEnabled = false;
  let isPresent = false;
  if (source.kind === "user") {
    const userCfg = await getUserConfig();
    const found = userCfg.plugins.plugins.find((p) => {
      const key = p.marketplace ? `${p.name}@${p.marketplace}` : p.name;
      return key === request.unit.key;
    });
    isPresent = !!found;
    isEnabled = !!found?.enabled;
  } else {
    const enables = await scanProjectPluginEnables(source.path);
    const found = enables.find((e) => e.key === request.unit.key);
    isPresent = !!found;
    isEnabled = !!found?.enabled;
  }

  if (!isPresent) {
    return errorResult(
      "UNIT_NOT_FOUND",
      source.kind === "user"
        ? `Plugin "${request.unit.key}" is not present in the user's enabledPlugins.`
        : `Plugin "${request.unit.key}" is not present in the source project's enabledPlugins.`
    );
  }
  if (!isEnabled) {
    return errorResult(
      "PLUGIN_NOT_ENABLED",
      `Plugin "${request.unit.key}" is set to false in the source — refusing to template a disabled enable.`
    );
  }
  const targetFile = path.join(targetProjectPath, ".claude", "settings.json");
  return withFileLocks([targetFile], async () => {
    const snaps = await snapshotBeforeApply(request, targetProjectPath, [targetFile]);
    return finalizeSnapshots(snaps, await applyPlugin({
      pluginKey: request.unit.key,
      targetProjectPath,
      conflict: request.conflict,
      sourceScope: source.kind === "user" ? "user" : "project",
      dryRun: request.dryRun,
    }));
  });
}

async function findAgent(
  unitKey: string,
  source: ResolvedSource
): Promise<AgentEntry | undefined> {
  const ctx = await loadProvenanceContext();
  if (source.kind === "user") {
    const all = await walkUserAgents(ctx);
    return all.find((a) => a.slug === unitKey);
  }
  const all = await walkProjectAgents(source.path, source.slug, ctx);
  return all.find((a) => a.slug === unitKey);
}

async function findSkill(
  unitKey: string,
  source: ResolvedSource
): Promise<SkillEntry | undefined> {
  const ctx = await loadProvenanceContext();
  // Skill keys are "<slug>:<layout>"
  const [slug, layout] = unitKey.split(":");
  const layoutMatch = (e: SkillEntry) => e.slug === slug && e.layout === layout;
  if (source.kind === "user") {
    const all = await walkUserSkills(ctx);
    return all.find(layoutMatch);
  }
  const all = await walkProjectSkills(source.path, source.slug, ctx);
  return all.find(layoutMatch);
}

async function getOrLoadScan(): Promise<ScanResult> {
  const cached = getCachedScan();
  if (cached) return cached;
  const fresh = await scanAllProjects();
  setCachedScan(fresh);
  return fresh;
}

function errorResult(code: string, message: string): ApplyResult {
  return { ok: false, status: "error", changedFiles: [], error: { code, message } };
}

// Re-export used by the API route.
export type { ApplyRequest, ApplyResult, MinderConfig };
