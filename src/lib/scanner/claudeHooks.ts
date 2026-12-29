import { promises as fs } from "fs";
import path from "path";
import { HookCommand, HookEntry, HookHandler, HookSource, HooksInfo } from "../types";
import { tryParseJsonc } from "./util/jsonc";

export interface ReadHookOptions {
  /** Keep every setting verbatim. Only for writing a hook back out; never send the result to a client. */
  allOptions?: boolean;
}

const DISPLAY_OPTIONS = new Set(["args", "if", "async", "asyncRewake", "once"]);

/**
 * Reads `.claude/settings.json` and `.claude/settings.local.json` and
 * extracts hook entries (PreToolUse, PostToolUse, SessionStart, etc.).
 * Each entry retains its source file path so a future template-builder
 * can copy units across projects.
 */
export async function scanClaudeHooks(
  projectPath: string,
  opts: ReadHookOptions = {}
): Promise<HooksInfo | undefined> {
  const sources: { file: string; source: HookSource }[] = [
    { file: ".claude/settings.json",       source: "project" },
    { file: ".claude/settings.local.json", source: "local"   },
  ];

  const entries: HookEntry[] = [];

  for (const { file, source } of sources) {
    const absolute = path.join(projectPath, file);
    try {
      const raw = await fs.readFile(absolute, "utf-8");
      const doc = tryParseJsonc<Record<string, unknown>>(raw);
      if (!doc || typeof doc !== "object") continue;

      const hooks = (doc as { hooks?: unknown }).hooks;
      entries.push(...extractHookEntries(hooks, source, absolute, opts));
    } catch {
      // File doesn't exist or couldn't be read — skip silently.
    }
  }

  if (entries.length === 0) return undefined;
  return { entries };
}

export function extractHookEntries(
  hooks: unknown,
  source: HookSource,
  sourcePath: string,
  opts: ReadHookOptions = {}
): HookEntry[] {
  const out: HookEntry[] = [];
  if (!hooks || typeof hooks !== "object") return out;

  for (const [event, group] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(group)) continue;

    for (const entry of group) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as { matcher?: unknown; hooks?: unknown };

      const matcher = typeof e.matcher === "string" ? e.matcher : undefined;
      const commands = normalizeCommands(e.hooks, opts);
      const handlers = normalizeHandlers(e.hooks);
      if (commands.length === 0 && handlers.length === 0) continue;

      out.push({
        event,
        matcher,
        commands,
        ...(handlers.length > 0 ? { handlers } : {}),
        source,
        sourcePath,
      });
    }
  }

  return out;
}

function normalizeCommands(value: unknown, { allOptions }: ReadHookOptions): HookCommand[] {
  if (!Array.isArray(value)) return [];
  const out: HookCommand[] = [];

  for (const cmd of value) {
    if (!cmd || typeof cmd !== "object") continue;
    const { type, command, timeout, ...rest } = cmd as Record<string, unknown>;
    const options = allOptions
      ? rest
      : Object.fromEntries(Object.entries(rest).filter(([k]) => DISPLAY_OPTIONS.has(k)));
    if (type !== undefined && type !== "command") continue;
    if (typeof command !== "string" || command.length === 0) continue;
    out.push({
      type: "command",
      command,
      timeout: typeof timeout === "number" ? timeout : undefined,
      ...(Object.keys(options).length > 0 ? { options } : {}),
    });
  }

  return out;
}

function normalizeHandlers(value: unknown): HookHandler[] {
  if (!Array.isArray(value)) return [];
  const out: HookHandler[] = [];

  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const h = item as Record<string, unknown>;
    if (typeof h.type !== "string" || h.type === "command") continue;
    const summary = summarizeHandler(h);
    if (summary === undefined) continue;
    out.push({
      type: h.type,
      summary,
      timeout: typeof h.timeout === "number" ? h.timeout : undefined,
    });
  }

  return out;
}

/** Undefined when a known type lacks the field Claude Code requires of it. */
function summarizeHandler(h: Record<string, unknown>): string | undefined {
  const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  switch (h.type) {
    case "http": {
      const url = text(h.url);
      return url === undefined ? undefined : redactUrl(url);
    }
    case "mcp_tool": {
      const server = text(h.server);
      const tool = text(h.tool);
      return server && tool ? `${server} / ${tool}` : undefined;
    }
    case "prompt":
    case "agent":
      return text(h.prompt)?.slice(0, 300);
    default:
      return "";
  }
}

/** Host only: a webhook's token is often in the path (Slack, Discord), not just the query or login. */
function redactUrl(url: string): string {
  try {
    const { protocol, host, pathname } = new URL(url);
    return host ? `${protocol}//${host}${pathname === "/" ? "" : "/…"}` : "(URL not shown)";
  } catch {
    return "(URL not shown)";
  }
}
