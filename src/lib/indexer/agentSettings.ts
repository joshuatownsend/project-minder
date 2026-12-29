import { coerceFrontmatterBoolean } from "./parseFrontmatter";
import type { AgentSettings } from "./types";

/** `tools`-style lists: a comma-separated string or a YAML list. */
export function parseNameList(raw: unknown): string[] | undefined {
  if (typeof raw === "string") return splitOutsideParens(raw);
  if (Array.isArray(raw)) return raw.map(String);
  return undefined;
}

/** A permission specifier may itself hold commas (`Bash(git add, git push)`), so only split outside parentheses. */
function splitOutsideParens(raw: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of raw) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      out.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  out.push(current);
  return out.map((t) => t.trim()).filter(Boolean);
}

function positiveInt(raw: unknown): number | undefined {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;
}

function text(raw: unknown): string | undefined {
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

/** Server names only: an inline definition can carry credentials in its `env` or `headers`. */
function mcpServerNames(raw: unknown): string[] | undefined {
  const names: string[] = [];
  const items = Array.isArray(raw) ? raw : [raw];
  for (const item of items) {
    if (typeof item === "string") names.push(...splitOutsideParens(item));
    else if (item && typeof item === "object") names.push(...Object.keys(item));
  }
  return names.length > 0 ? names : undefined;
}

/**
 * The subagent settings Claude Code documents beyond name, description, tools,
 * model and color. A setting that is absent or unreadable is left out, which is
 * not the same as an explicit `false`. Returns undefined when none are declared.
 */
export function parseAgentSettings(fm: Record<string, unknown>): AgentSettings | undefined {
  const experimental = fm.experimental as { cacheTtl?: unknown } | null | undefined;
  const all: AgentSettings = {
    disallowedTools: parseNameList(fm.disallowedTools),
    permissionMode: text(fm.permissionMode),
    maxTurns: positiveInt(fm.maxTurns),
    autoCompactWindow: positiveInt(fm.autoCompactWindow),
    skills: parseNameList(fm.skills),
    mcpServers: mcpServerNames(fm.mcpServers),
    memory: text(fm.memory),
    background: coerceFrontmatterBoolean(fm.background),
    omitClaudeMd: coerceFrontmatterBoolean(fm.omitClaudeMd),
    effort: text(fm.effort),
    isolation: text(fm.isolation),
    cacheTtl: text(experimental?.cacheTtl),
  };
  const set = Object.entries(all).filter(
    ([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0),
  );
  return set.length > 0 ? (Object.fromEntries(set) as AgentSettings) : undefined;
}
