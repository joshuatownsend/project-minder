import { promises as fs } from "fs";
import path from "path";
import {
  ApplyResult,
  ConflictPolicy,
  HookCommand,
  HookEntry,
} from "../types";
import { tryParseJsonc } from "../scanner/util/jsonc";
import {
  atomicWriteFile,
  ensureDir,
  fileExists,
  withFileLock,
} from "./atomicFs";
import { hookKey, makeHookKey } from "./unitKey";
import { commandText } from "../hooks/describeHook";
import { PathSafetyError, assertContained, assertNotLink } from "./pathSafety";

interface ApplyHookArgs {
  /** Single-command HookEntry (callers pre-explode multi-command entries). */
  entry: HookEntry;
  /** Where hook script files live in the source.
   *  Project: `<projectPath>/.claude/hooks`. User: `~/.claude/hooks`. */
  sourceHooksDir: string;
  /** Literal path to refuse in invocations (would silently break in target).
   *  Project: `<projectPath>`. User: `~/.claude`. The existing project-case rule
   *  rejects any reference into the source project, not just into `.claude/`,
   *  which is why this is a separate param from `sourceHooksDir`. */
  sourceRootForRejection: string;
  /** When set, hook scripts must resolve (through links) to somewhere inside this root. Given for
   *  repository-controlled sources; omitted for the user's own `~/.claude`. */
  sourceContainRoot?: string;
  targetProjectPath: string;
  conflict: ConflictPolicy;
  dryRun?: boolean;
}

/**
 * Merge a single hook into the target's `.claude/settings.json`.
 *
 *  - Always writes to `settings.json` (project-shared), never `settings.local.json`.
 *    `local` and `user` sources auto-promote; the warning surfaces this to the UI.
 *  - Identity = `event + matcher + sha256(invocation)` so re-applying is idempotent.
 *  - Referenced hook scripts (`.claude/hooks/<name>` or `$CLAUDE_PROJECT_DIR/...`)
 *    are copied from `sourceHooksDir`. Literal absolute paths into the source
 *    root (`sourceRootForRejection`) are rejected.
 */
export async function applyHook(args: ApplyHookArgs): Promise<ApplyResult> {
  const { entry, sourceHooksDir, sourceRootForRejection, targetProjectPath, conflict, dryRun } = args;

  if (entry.commands.length !== 1) {
    return errorResult(
      "MULTI_COMMAND_ENTRY",
      "applyHook expects a single-invocation HookEntry. Pre-explode multi-invocation entries first."
    );
  }
  const invocation = entry.commands[0];
  // Exec-form hooks keep their script path in `args`, so the path checks and
  // the script copy below have to look there as well as at `command`.
  const fullInvocation = commandText(invocation);
  const targetKey = hookKey(entry);
  const sameInvocation = (h: unknown) => {
    const { command, ...rest } = (h ?? {}) as Record<string, unknown>;
    return (
      typeof command === "string" &&
      makeHookKey(entry.event, entry.matcher, command, rest) === targetKey
    );
  };

  const targetSettingsPath = path.join(targetProjectPath, ".claude", "settings.json");
  const warnings: string[] = [];
  if (entry.source === "local") {
    warnings.push("local-scope source promoted to project-shared (settings.json)");
  }
  if (entry.source === "user") {
    warnings.push("user-scope source promoted to project-shared (settings.json) — will apply to anyone using this repo");
  }

  const envKeys = hookEnvKeys(invocation);
  if (envKeys.length > 0) {
    warnings.push(
      `${envKeys.length} env value${envKeys.length === 1 ? "" : "s"} to fill in: ${envKeys.join(", ")}`
    );
  }

  // Reject literal absolute paths into the source root (would silently break in target).
  const projPathCheck = checkSourceRootPath(fullInvocation, sourceRootForRejection);
  if (projPathCheck) {
    return errorResult("PROJECT_PATH_IN_SOURCE", projPathCheck);
  }

  try {
    assertContained(targetSettingsPath, targetProjectPath);
    await assertNotLink(targetSettingsPath);
  } catch (e) {
    if (e instanceof PathSafetyError) return errorResult(e.code, e.message);
    throw e;
  }

  // Resolve referenced hook scripts from the source's hooks dir.
  const scriptRefs = extractHookScriptRefs(fullInvocation);
  const scriptCopies: { from: string; to: string }[] = [];
  for (const ref of scriptRefs) {
    const from = path.join(sourceHooksDir, ref);
    if (!(await fileExists(from))) continue;
    const to = path.join(targetProjectPath, ".claude", "hooks", ref);
    try {
      if (args.sourceContainRoot) assertContained(from, args.sourceContainRoot);
      assertContained(to, targetProjectPath);
      assertContained(targetSettingsPath, targetProjectPath);
      await assertNotLink(to);
    } catch (e) {
      if (e instanceof PathSafetyError) return errorResult(e.code, e.message);
      throw e;
    }
    scriptCopies.push({ from, to });
  }

  return withFileLock(targetSettingsPath, async () => {
    let doc: Record<string, unknown> = {};
    if (await fileExists(targetSettingsPath)) {
      try {
        const raw = await fs.readFile(targetSettingsPath, "utf-8");
        if (raw.trim().length > 0) {
          const parsed = tryParseJsonc<Record<string, unknown>>(raw);
          if (parsed === null) {
            return errorResult(
              "MALFORMED_TARGET",
              `Target ${targetSettingsPath} is not valid JSON. Refusing to overwrite.`
            );
          }
          doc = parsed ?? {};
        }
      } catch (e) {
        return errorResult(
          "TARGET_READ_FAILED",
          `Could not read ${targetSettingsPath}: ${(e as Error).message}`
        );
      }
    }

    const hooksObj = (doc.hooks as Record<string, unknown> | undefined) ?? {};
    const eventArr = ensureArray(hooksObj[entry.event]);

    let matcherGroup = eventArr.find(
      (g) =>
        typeof g === "object" &&
        g !== null &&
        (g as { matcher?: unknown }).matcher === entry.matcher
    ) as Record<string, unknown> | undefined;

    let existed = false;
    if (matcherGroup) {
      const existingHooks = ensureArray(matcherGroup.hooks);
      existed = existingHooks.some(sameInvocation);
    }

    if (existed && conflict === "skip") {
      return { ok: true, status: "skipped" as const, changedFiles: [], warnings };
    }
    if (existed && conflict === "rename") {
      return errorResult(
        "RENAME_NOT_SUPPORTED_FOR_HOOK",
        "Hook units cannot be renamed; use skip, overwrite, or merge."
      );
    }

    const newInvocation = toSettingsHook(invocation);

    const newEventArr = [...eventArr];
    if (matcherGroup) {
      const idx = newEventArr.indexOf(matcherGroup);
      const existingHooks = ensureArray(matcherGroup.hooks);
      let newHooks: unknown[];
      if (existed && conflict === "overwrite") {
        newHooks = existingHooks.map((h) => (sameInvocation(h) ? newInvocation : h));
      } else if (existed && conflict === "merge") {
        newHooks = existingHooks;
      } else {
        newHooks = [...existingHooks, newInvocation];
      }
      newEventArr[idx] = { ...matcherGroup, hooks: newHooks };
    } else {
      const newGroup: Record<string, unknown> = entry.matcher
        ? { matcher: entry.matcher, hooks: [newInvocation] }
        : { hooks: [newInvocation] };
      newEventArr.push(newGroup);
    }

    const newDoc = {
      ...doc,
      hooks: { ...hooksObj, [entry.event]: newEventArr },
    };

    const serialized = JSON.stringify(newDoc, null, 2) + "\n";
    const changedFiles = [targetSettingsPath, ...scriptCopies.map((c) => c.to)];

    if (dryRun) {
      const action = existed
        ? conflict === "overwrite"
          ? "[overwrite hook]"
          : "[no change — already present]"
        : "[append hook]";
      const preview =
        `${action} key=${targetKey}\n` +
        `event: ${entry.event}\n` +
        `matcher: ${entry.matcher ?? "(none)"}\n` +
        `invocation: ${fullInvocation}\n` +
        // The object itself, so nothing is written that the preview didn't show.
        `writes: ${JSON.stringify(newInvocation, null, 2)}\n` +
        (scriptCopies.length > 0
          ? `referenced scripts: ${scriptCopies.map((s) => path.basename(s.to)).join(", ")}\n`
          : "");
      return {
        ok: true,
        status: "would-apply" as const,
        changedFiles,
        diffPreview: preview,
        warnings,
      };
    }

    await ensureDir(path.dirname(targetSettingsPath));
    await atomicWriteFile(targetSettingsPath, serialized);

    for (const c of scriptCopies) {
      await ensureDir(path.dirname(c.to));
      // fs.copyFile preserves the source's mode bits. readFile + atomicWriteFile
      // would silently strip the executable bit on `.sh` scripts, breaking any
      // command like `bash ./.claude/hooks/foo.sh` at the target.
      await fs.copyFile(c.from, c.to);
    }

    const status = existed && conflict === "merge" ? "merged" : "applied";
    return { ok: true, status, changedFiles, warnings };
  });
}

/** Returns an error message if the invocation literally references the source
 * filesystem path — those references will silently break in the target.
 * `sourceRoot` is the project path for project-source hooks, or `~/.claude`
 * for user-source hooks. Otherwise returns null.
 */
export function checkSourceRootPath(invocation: string, sourceRoot: string): string | null {
  const norm = (s: string) => s.replace(/\\/g, "/").toLowerCase();
  const cmdN = norm(invocation);
  const srcN = norm(path.resolve(sourceRoot));
  if (cmdN.includes(srcN)) {
    return (
      `Invocation contains an absolute path into the source ("${sourceRoot}"). ` +
      `Rewrite to use a relative path or $CLAUDE_PROJECT_DIR before applying.`
    );
  }
  return null;
}

/** Pulls referenced hook script *names* (relative to `.claude/hooks/`) out of an invocation string.
 * Recognizes `.claude/hooks/<file>` and `$CLAUDE_PROJECT_DIR/.claude/hooks/<file>`.
 */
export function extractHookScriptRefs(invocation: string): string[] {
  const refs = new Set<string>();
  const patterns = [
    /\.claude[\\/]hooks[\\/]([\w.\-]+)/g,
    /\$\{?CLAUDE_PROJECT_DIR\}?[\\/]\.claude[\\/]hooks[\\/]([\w.\-]+)/g,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(invocation)) !== null) {
      refs.add(m[1]);
    }
  }
  return [...refs];
}

/** Names in the hook's `env`, whose values a copy leaves blank. */
function hookEnvKeys(c: HookCommand): string[] {
  const env = c.options?.env;
  return env && typeof env === "object" && !Array.isArray(env) ? Object.keys(env) : [];
}

/**
 * The hook object as Claude Code's settings file holds it, with every setting it
 * was read with. `env` keeps its names but never its values, as in `applyMcp`:
 * the result goes into a template or a `settings.json` that is usually committed.
 */
export function toSettingsHook(c: HookCommand): Record<string, unknown> {
  const { env: _env, ...options } = c.options ?? {};
  const envKeys = hookEnvKeys(c);
  return {
    ...options,
    ...(envKeys.length > 0 ? { env: Object.fromEntries(envKeys.map((k) => [k, ""])) } : {}),
    type: c.type,
    command: c.command,
    ...(typeof c.timeout === "number" ? { timeout: c.timeout } : {}),
  };
}

function ensureArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function errorResult(code: string, message: string): ApplyResult {
  return { ok: false, status: "error", changedFiles: [], error: { code, message } };
}
