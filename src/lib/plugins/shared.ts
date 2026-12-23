import type { PluginRollupRow } from "@/lib/data/pluginRollup";

/**
 * Client-safe types and pure logic for plugins and mods. A mod is a plugin with
 * a hooks module: code Claude Code loads into its own process, unsandboxed.
 */

/** Where a plugin came from. Claude Code reserves the last four as id suffixes. */
export type PluginOrigin = "marketplace" | "skills-dir" | "synced" | "builtin" | "inline";

const RESERVED = new Set<string>(["skills-dir", "synced", "builtin", "inline"]);

export function originOf(marketplace: string): PluginOrigin {
  return RESERVED.has(marketplace) ? (marketplace as PluginOrigin) : "marketplace";
}

export function pluginId(p: { name: string; marketplace: string }): string {
  return p.marketplace ? `${p.name}@${p.marketplace}` : p.name;
}

/** A link from a plugin's own manifest, only when it is a web address. */
export function webUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** One `claude plugin list --json` entry, reduced to what Minder shows. */
export interface CliPlugin {
  id: string;
  enabled: boolean;
  version?: string;
  displayName?: string;
  description?: string;
  /** Load problems and remarks, e.g. a synced plugin shadowed by a local one. */
  notes: string[];
  /** Enabled, but Claude Code skips it because a local plugin has the same name. */
  shadowed?: boolean;
}

export type CliUnavailableReason = "not-found" | "failed";

export type PluginCliInfo =
  | { available: true; plugins: CliPlugin[] }
  | { available: false; reason: CliUnavailableReason };

export type ModAccess =
  | {
      available: true;
      /** Plain-language summary of what the code uses. */
      summary: string[];
      events: string[];
      calls: string[];
      /** Hooks that can stop or change what they see. */
      gates: string[];
      hosts: string[];
      env: string[];
      commands: string[];
      tools: string[];
    }
  | { available: false; reason: CliUnavailableReason };

/**
 * Add what only Claude Code itself knows: built-in plugins (they exist in no
 * folder), load remarks, and the enabled state it settled on.
 */
export function mergeCliInfo(rows: PluginRollupRow[], cli: PluginCliInfo | null): PluginRollupRow[] {
  if (!cli?.available) return rows;
  const byId = new Map(cli.plugins.map((p) => [p.id, p]));
  const seen = new Set<string>();

  const merged = rows.map((row) => {
    const id = pluginId(row.plugin);
    seen.add(id);
    const hit = byId.get(id);
    if (!hit) return row;
    return {
      ...row,
      plugin: { ...row.plugin, enabled: hit.enabled, version: row.plugin.version ?? hit.version },
      displayName: row.displayName ?? hit.displayName,
      description: row.description ?? hit.description,
      notes: hit.notes.length > 0 ? hit.notes : row.notes,
      ...(hit.shadowed ? { shadowed: true } : {}),
    };
  });

  for (const p of cli.plugins) {
    if (seen.has(p.id)) continue;
    const at = p.id.lastIndexOf("@");
    const name = at > 0 ? p.id.slice(0, at) : p.id;
    const marketplace = at > 0 ? p.id.slice(at + 1) : "";
    merged.push({
      plugin: { name, marketplace, enabled: p.enabled, blocked: false, version: p.version },
      origin: originOf(marketplace),
      displayName: p.displayName,
      description: p.description,
      notes: p.notes,
      agentCount: 0,
      skillCount: 0,
      mcpServerCount: 0,
      totalInvocations: 0,
    });
  }
  return merged;
}

export type PluginFilter = "all" | "mods" | "builtin";

export function filterPluginRows(
  rows: PluginRollupRow[],
  filter: PluginFilter,
  query: string,
): PluginRollupRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => {
    if (filter === "mods" && !r.mod) return false;
    if (filter === "builtin" && r.origin !== "builtin") return false;
    if (!q) return true;
    return [r.plugin.name, r.plugin.marketplace, r.plugin.version, r.displayName, r.description]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(q);
  });
}

const CAPABILITIES: Array<[label: string, test: (call: string) => boolean]> = [
  ["Runs programs on this computer", (c) => c.startsWith("process.")],
  ["Changes files", (c) => /^fs\.(write|remove|rename|copy)$/.test(c)],
  ["Reads files", (c) => /^fs\.(read|stat|list|exists|ancestors)$/.test(c)],
  ["Makes network requests", (c) => c.startsWith("http.")],
  ["Calls a Claude model, which uses your plan", (c) => c.startsWith("model.") || /^agent\.(spawn|call)$/.test(c)],
  ["Reads the conversation", (c) => c === "session.messages"],
  ["Reads environment variables", (c) => c === "env.get"],
  ["Reads settings", (c) => c === "settings.read"],
  ["Uses your MCP servers", (c) => c.startsWith("mcp.")],
  ["Runs tools itself", (c) => c === "tool.call"],
];

/** What a mod's code uses, in plain words. Not a permission boundary: mods are unsandboxed. */
export function summarizeModAccess(a: { calls: string[]; events: string[]; env: string[] }): string[] {
  const out = CAPABILITIES.filter(([, test]) => a.calls.some(test)).map(([label]) => label);
  if (a.env.length > 0 && !out.includes("Reads environment variables")) out.push("Reads environment variables");
  if (a.events.includes("tool.call")) out.push("Sees Claude's tool calls");
  if (a.events.includes("prompt.submit")) out.push("Sees your prompts");
  return out;
}
