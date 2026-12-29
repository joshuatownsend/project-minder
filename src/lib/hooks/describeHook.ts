import type { HookCommand, HookEntry } from "@/lib/types";

const HANDLER_LABELS: Record<string, string> = {
  http: "HTTP",
  mcp_tool: "MCP tool",
  prompt: "prompt",
  agent: "agent",
};

/** `args` belongs to the command: without it an exec-form hook reads as a bare `node`. */
export function commandText(c: HookCommand): string {
  const args = c.options?.args;
  return Array.isArray(args) ? [c.command, ...args.map(String)].join(" ") : c.command;
}

export interface HookDescription {
  /** Set for a hook that isn't a shell command, e.g. "HTTP". */
  typeLabel?: string;
  /** One line per hook in the entry. */
  lines: string[];
  /** Conditions and modes that change when or how the command runs. */
  notes: string[];
  /** False when nothing here can be copied or switched off: those act on commands only. */
  hasCommand: boolean;
}

export function describeHook(h: Pick<HookEntry, "commands" | "handlers">): HookDescription {
  const handlers = h.handlers ?? [];
  const label = (type: string) => HANDLER_LABELS[type] ?? type;
  const hasCommand = h.commands.length > 0;
  const notes: string[] = [];
  // Only a single command: on a merged entry the note wouldn't say which one it is about.
  if (h.commands.length === 1) {
    const o = h.commands[0].options ?? {};
    if (typeof o.if === "string" && o.if) notes.push(`if ${o.if}`);
    if (o.async === true || o.asyncRewake === true) notes.push("background");
    if (o.once === true) notes.push("once");
  }
  return {
    typeLabel: !hasCommand && handlers.length === 1 ? label(handlers[0].type) : undefined,
    lines: [
      ...h.commands.map(commandText),
      ...handlers.map((x) =>
        !hasCommand && handlers.length === 1 ? x.summary : `${label(x.type)}: ${x.summary}`,
      ),
    ],
    notes,
    hasCommand,
  };
}

/** One entry per hook, so each row can be addressed on its own. */
export function splitHookEntry(e: HookEntry): HookEntry[] {
  const { handlers, commands, ...rest } = e;
  return [
    ...commands.map((c) => ({ ...rest, commands: [c] })),
    ...(handlers ?? []).map((x) => ({ ...rest, commands: [], handlers: [x] })),
  ];
}
