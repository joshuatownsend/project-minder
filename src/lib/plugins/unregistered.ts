import { promises as fs } from "fs";
import path from "path";
import os from "os";
import { tryParseJsonc } from "@/lib/scanner/util/jsonc";
import { readPluginScopeMcp } from "@/lib/scanner/pluginMcp";
import { resolvePluginSkillsRoots } from "@/lib/indexer/walkPlugins";
import { getPrimaryClaudeHome } from "@/lib/claudeHome";
import { readBlocklist } from "@/lib/userConfigCache";
import { demoMode } from "@/lib/demo/demoMode";
import type { PluginRollupRow } from "@/lib/data/pluginRollup";
import { pluginId, webUrl } from "./shared";

/**
 * Plugins Claude Code loads that `installed_plugins.json` never lists: folders
 * under `~/.claude/skills/` with a plugin manifest (`@skills-dir`, where mods
 * usually live) and plugins downloaded from the claude.ai account (`@synced`).
 *
 * Kept apart from `loadInstalledPlugins` on purpose. That registry feeds the
 * catalogs, hooks, MCP and template code; widening it would change all of them.
 */

interface Manifest {
  name?: unknown;
  version?: unknown;
  description?: unknown;
  repository?: unknown;
  defaultEnabled?: unknown;
  hooks?: unknown;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return tryParseJsonc<T>(await fs.readFile(file, "utf-8"));
  } catch {
    return null;
  }
}

const readManifest = (dir: string) => readJson<Manifest>(path.join(dir, ".claude-plugin", "plugin.json"));

function moduleList(doc: unknown): string[] {
  const modules = (doc as { modules?: unknown } | null)?.modules;
  return Array.isArray(modules) ? modules.filter((m): m is string => typeof m === "string") : [];
}

/**
 * The hooks modules a plugin loads; non-empty means it is a mod. Read from
 * `hooks/hooks.json` and from any hooks file the manifest points at inside the
 * plugin's own folder.
 */
export async function readModModules(installPath: string): Promise<string[]> {
  const base = path.resolve(installPath);
  const files = new Set([path.join(base, "hooks", "hooks.json")]);
  const declared = (await readManifest(base))?.hooks;
  const found = moduleList(declared);
  for (const entry of Array.isArray(declared) ? declared : [declared]) {
    if (typeof entry !== "string") continue;
    const file = path.resolve(base, entry);
    if (file.startsWith(base + path.sep)) files.add(file);
  }
  for (const file of files) found.push(...moduleList(await readJson(file)));
  return [...new Set(found)];
}

async function subdirs(dir: string): Promise<string[]> {
  try {
    const names = (await fs.readdir(dir)).filter((n) => !n.startsWith("."));
    const checked = await Promise.all(
      names.map(async (n) => {
        try {
          // stat, not lstat: a skills folder may be a link to where the mod is developed.
          return (await fs.stat(path.join(dir, n))).isDirectory() ? n : null;
        } catch {
          return null;
        }
      }),
    );
    return checked.filter((n): n is string => n !== null).sort();
  } catch {
    return [];
  }
}

async function countSkills(dir: string): Promise<number> {
  const found = new Set<string>();
  for (const root of await resolvePluginSkillsRoots(dir)) {
    const candidates = [root, ...(await subdirs(root)).map((d) => path.join(root, d))];
    for (const c of candidates) {
      const file = path.join(c, "SKILL.md");
      try {
        await fs.access(file);
        found.add(file);
      } catch {
        // not a skill folder
      }
    }
  }
  return found.size;
}

async function countAgents(dir: string): Promise<number> {
  try {
    return (await fs.readdir(path.join(dir, "agents"))).filter((n) => n.endsWith(".md")).length;
  } catch {
    return 0;
  }
}

async function buildRow(
  dir: string,
  origin: "skills-dir" | "synced",
  enabledPlugins: Record<string, unknown>,
  extra: { sourceLabel?: string } = {},
): Promise<PluginRollupRow | null> {
  const manifest = await readManifest(dir);
  if (!manifest) return null;
  const name = str(manifest.name) ?? path.basename(dir);
  const [modules, skillCount, agentCount, mcp] = await Promise.all([
    readModModules(dir),
    countSkills(dir),
    countAgents(dir),
    readPluginScopeMcp([{ pluginName: name, marketplace: origin, installPath: dir }]),
  ]);
  // Unlike marketplace plugins these load with no `enabledPlugins` entry at all.
  const setting = enabledPlugins[pluginId({ name, marketplace: origin })];
  const enabled = typeof setting === "boolean" ? setting : manifest.defaultEnabled !== false;
  return {
    plugin: {
      name,
      marketplace: origin,
      enabled,
      blocked: false,
      version: str(manifest.version),
      installPath: dir,
      pluginRepoUrl: webUrl(manifest.repository),
    },
    origin,
    description: str(manifest.description),
    ...extra,
    ...(modules.length > 0 ? { mod: { modules } } : {}),
    agentCount,
    skillCount,
    mcpServerCount: mcp.length,
    totalInvocations: 0,
  };
}

/**
 * Synced plugins sit in `<org>_<account>` folders. With a known account only its
 * own folder counts, even when it has none: what is left then belongs to an
 * account that was used before, and Claude Code doesn't load it.
 */
async function syncedBuckets(home: string): Promise<string[]> {
  const root = path.join(home, "plugins", "synced");
  const buckets = await subdirs(root);
  if (buckets.length === 0) return [];
  const doc = await readJson<{ oauthAccount?: { organizationUuid?: string; accountUuid?: string } }>(
    path.join(os.homedir(), ".claude.json"),
  );
  const { organizationUuid: org, accountUuid: account } = doc?.oauthAccount ?? {};
  const picked = org && account ? buckets.filter((b) => b === `${org}_${account}`) : buckets;
  return picked.map((b) => path.join(root, b));
}

/** Folder names end `~g2`, `~g3`, … as a plugin is re-downloaded; an older copy can linger. */
function generation(dir: string): number {
  const m = path.basename(dir).match(/~g(\d+)$/);
  return m ? Number(m[1]) : 1;
}

export interface UnregisteredPlugins {
  rows: PluginRollupRow[];
  /** `disableAllHooks` is set, which stops every mod except the built-in ones. */
  modsDisabled: boolean;
}

export async function readUnregisteredPlugins(): Promise<UnregisteredPlugins> {
  if (await demoMode()) {
    const { demoUnregisteredPlugins } = await import("@/lib/demo/plugins");
    return demoUnregisteredPlugins();
  }

  const home = getPrimaryClaudeHome();
  const settings = await readJson<{ enabledPlugins?: Record<string, unknown>; disableAllHooks?: unknown }>(
    path.join(home, "settings.json"),
  );
  const enabled = settings?.enabledPlugins ?? {};

  const skillsRoot = path.join(home, "skills");
  const local = await Promise.all(
    (await subdirs(skillsRoot)).map((d) => buildRow(path.join(skillsRoot, d), "skills-dir", enabled)),
  );

  const syncedDirs = (
    await Promise.all(
      (await syncedBuckets(home)).map(async (b) => (await subdirs(b)).map((d) => path.join(b, d))),
    )
  ).flat();
  const synced = await Promise.all(
    syncedDirs.map(async (dir) => {
      const meta = await readJson<{ marketplace_name?: unknown }>(`${dir}.meta.json`);
      return buildRow(dir, "synced", enabled, { sourceLabel: str(meta?.marketplace_name) });
    }),
  );
  const newest = new Map<string, PluginRollupRow>();
  for (const row of synced) {
    if (!row) continue;
    const prev = newest.get(row.plugin.name);
    if (!prev || generation(row.plugin.installPath!) > generation(prev.plugin.installPath!)) {
      newest.set(row.plugin.name, row);
    }
  }

  const rows = [...local.filter((r): r is PluginRollupRow => r !== null), ...newest.values()];
  const blocked = new Set(await readBlocklist(path.join(home, "plugins", "blocklist.json")));
  for (const row of rows) row.plugin.blocked = blocked.has(pluginId(row.plugin));

  return {
    rows,
    modsDisabled: settings?.disableAllHooks === true,
  };
}
