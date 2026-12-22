import "server-only";
import { getUserConfig } from "@/lib/userConfigCache";
import { loadCatalog } from "@/lib/indexer/catalog";
import { getAgentUsage, getSkillUsage } from "@/lib/data/index";
import { readPluginScopeMcp } from "@/lib/scanner/pluginMcp";
import { demoMode } from "@/lib/demo/demoMode";
import { readModModules, readUnregisteredPlugins } from "@/lib/plugins/unregistered";
import { originOf, pluginId, type PluginOrigin } from "@/lib/plugins/shared";
import type { Provenance } from "@/lib/indexer/types";
import type { PluginEntry } from "@/lib/types";

export interface PluginRollupRow {
  plugin: PluginEntry;
  origin: PluginOrigin;
  /** Set when the plugin loads code into Claude Code (a mod). */
  mod?: {
    modules: string[];
    /** Enabled, but `disableAllHooks` stops it from running. */
    stopped?: boolean;
  };
  displayName?: string;
  description?: string;
  /** Marketplace a claude.ai plugin came from. */
  sourceLabel?: string;
  /** Load remarks from Claude Code. */
  notes?: string[];
  /** Enabled, but skipped because a local plugin has the same name. */
  shadowed?: boolean;
  agentCount: number;
  skillCount: number;
  mcpServerCount: number;
  totalInvocations: number;
}

const CACHE_TTL_MS = 2 * 60 * 1000;

const g = globalThis as unknown as {
  __pluginRollupCache?: { data: PluginRollupRow[]; cachedAt: number } | null;
};

function getCache(): PluginRollupRow[] | null {
  const slot = g.__pluginRollupCache;
  if (!slot) return null;
  if (Date.now() - slot.cachedAt < CACHE_TTL_MS) return slot.data;
  g.__pluginRollupCache = null;
  return null;
}

export function invalidatePluginRollupCache(): void {
  g.__pluginRollupCache = null;
}

/** Two marketplaces can ship a plugin with the same name, so match both parts. */
function belongsTo(
  entry: { pluginName?: string; provenance?: Provenance },
  plugin: PluginEntry,
): boolean {
  if (entry.pluginName !== plugin.name) return false;
  const p = entry.provenance;
  return p?.kind !== "marketplace-plugin" || p.marketplace === plugin.marketplace;
}

export async function loadPluginRollup(): Promise<PluginRollupRow[]> {
  // The slot isn't keyed by mode, so demo traffic neither reads nor fills it.
  const demo = await demoMode();
  const cached = demo ? null : getCache();
  if (cached) return cached;

  const [userConfig, catalog, agentUsage, skillUsage, mcpServers, unregistered] = await Promise.all([
    getUserConfig(),
    loadCatalog({ includeProjects: false }),
    getAgentUsage(),
    getSkillUsage(),
    readPluginScopeMcp(),
    readUnregisteredPlugins(),
  ]);

  // Settings can name an unregistered plugin too; the row read from its folder
  // knows more than the bare setting does.
  const fromFolders = new Set(unregistered.rows.map((r) => pluginId(r.plugin)));
  const plugins = userConfig.plugins.plugins.filter((p) => !fromFolders.has(pluginId(p)));

  const agentInvocations = new Map<string, number>(
    agentUsage.stats.map((s) => [s.name, s.invocations])
  );
  const skillInvocations = new Map<string, number>(
    skillUsage.stats.map((s) => [s.name, s.invocations])
  );

  const rows: PluginRollupRow[] = [];

  for (const plugin of plugins) {
    const pluginAgents = catalog.agents.filter((a) => belongsTo(a, plugin));
    const pluginSkills = catalog.skills.filter((s) => belongsTo(s, plugin));

    const agentInvTotal = pluginAgents.reduce(
      (sum, a) => sum + (agentInvocations.get(a.name) ?? 0),
      0
    );
    const skillInvTotal = pluginSkills.reduce(
      (sum, s) => sum + (skillInvocations.get(s.name) ?? 0),
      0
    );

    // MCP servers: match by installPath prefix of sourcePath
    const mcpServerCount = plugin.installPath
      ? mcpServers.filter((m) =>
          m.sourcePath.startsWith(plugin.installPath! + "/") ||
          m.sourcePath.startsWith(plugin.installPath! + "\\")
        ).length
      : 0;

    const modules = plugin.installPath && !demo ? await readModModules(plugin.installPath) : [];

    rows.push({
      plugin,
      origin: originOf(plugin.marketplace),
      ...(modules.length > 0 ? { mod: { modules } } : {}),
      agentCount: pluginAgents.length,
      skillCount: pluginSkills.length,
      mcpServerCount,
      totalInvocations: agentInvTotal + skillInvTotal,
    });
  }

  rows.push(...unregistered.rows);
  if (unregistered.modsDisabled) {
    for (const row of rows) if (row.mod) row.mod.stopped = true;
  }

  if (!demo) g.__pluginRollupCache = { data: rows, cachedAt: Date.now() };
  return rows;
}
