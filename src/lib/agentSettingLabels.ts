import type { AgentEntry } from "./indexer/types";

export interface AgentSettingLabel {
  key: string;
  label: string;
  value: string;
  title: string;
}

const list = (names: string[]) => (names.length > 2 ? `${names.length}` : names.join(", "));

/** Client-safe: the settings an agent declares, in display order. */
export function agentSettingLabels(entry: Pick<AgentEntry, "settings" | "source">): AgentSettingLabel[] {
  const s = entry.settings;
  if (!s) return [];
  const out: AgentSettingLabel[] = [];
  const add = (key: string, label: string, value: string, title: string) =>
    out.push({ key, label, value, title });
  // Claude Code ignores these two on agents that a plugin supplies.
  const ignored = entry.source === "plugin" ? " Claude Code ignores this on plugin agents." : "";

  if (s.effort) add("effort", "effort", s.effort, "Effort level this agent runs at.");
  if (s.maxTurns) add("maxTurns", "max turns", `${s.maxTurns}`, `Stops after ${s.maxTurns} turns.`);
  if (s.autoCompactWindow) {
    const n = s.autoCompactWindow.toLocaleString("en-US");
    add("autoCompactWindow", "compacts at", n, `Auto-compact window lowered to ${n} tokens.`);
  }
  if (s.omitClaudeMd !== undefined) {
    add(
      "omitClaudeMd",
      "CLAUDE.md",
      s.omitClaudeMd ? "skipped" : "loaded",
      s.omitClaudeMd ? "Starts without your CLAUDE.md files." : "Starts with your CLAUDE.md files.",
    );
  }
  if (s.background !== undefined) {
    add(
      "background",
      "background",
      s.background ? "always" : "no",
      s.background ? "Stays in the background even when Claude asks to wait for it." : "Sets background to false.",
    );
  }
  if (s.permissionMode) {
    add("permissionMode", "permissions", s.permissionMode, `Permission mode this agent asks for.${ignored}`);
  }
  if (s.isolation) add("isolation", "isolation", s.isolation, "Where this agent does its work.");
  if (s.memory) add("memory", "memory", s.memory, "Keeps memory between sessions, at this scope.");
  if (s.skills) add("skills", "skills", list(s.skills), `Preloaded skills: ${s.skills.join(", ")}`);
  if (s.disallowedTools) {
    add("disallowedTools", "denied tools", list(s.disallowedTools), `Denied tools: ${s.disallowedTools.join(", ")}`);
  }
  if (s.mcpServers) {
    add("mcpServers", "MCP", list(s.mcpServers), `Adds MCP servers: ${s.mcpServers.join(", ")}.${ignored}`);
  }
  if (s.cacheTtl) add("cacheTtl", "cache", s.cacheTtl, "Prompt cache lifetime (experimental).");
  return out;
}
