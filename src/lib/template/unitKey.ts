import { createHash } from "crypto";
import { HookEntry, McpServer } from "../types";

/**
 * Stable per-kind identity keys used by the apply API to address a unit
 * deterministically. Keys must be filesystem-safe and survive serialization.
 *
 * Hooks fold the command into the key so re-applying never produces a
 * duplicate at the same `event+matcher` — a single matcher can carry many
 * commands, and identity has to discriminate them.
 */

export function agentKey(slug: string): string {
  return slug;
}

export function skillKey(slug: string, layout: "bundled" | "standalone"): string {
  return `${slug}:${layout}`;
}

export function commandKey(slug: string): string {
  return slug;
}

export function hookKey(entry: Pick<HookEntry, "event" | "matcher" | "commands">): string {
  // One command per key — for entries with multiple commands, callers must
  // expand into per-command refs (the apply layer handles this).
  const c = entry.commands[0];
  return makeHookKey(entry.event, entry.matcher, c?.command ?? "", c?.options);
}

/**
 * `options` holds the hook's other settings. `args` and `if` are part of the
 * identity: two hooks can both run `node` and differ only there. A hook with
 * neither keeps the key it always had, because keys are stored in templates and
 * in disabled-hooks.json.
 */
export function makeHookKey(
  event: string,
  matcher: string | undefined,
  command: string,
  options?: { args?: unknown; if?: unknown },
): string {
  const m = matcher ?? "*";
  const args = Array.isArray(options?.args) && options.args.length > 0 ? options.args : null;
  const condition = typeof options?.if === "string" && options.if ? options.if : null;
  const identity = args || condition ? JSON.stringify([command, args, condition]) : command;
  const sha = sha256(identity).slice(0, 16);
  return `${event}|${m}|${sha}`;
}

export function mcpKey(server: { name: string }): string {
  return server.name;
}

/** Expand a HookEntry with N commands into N HookEntry-like singletons, each
 *  with one command. The single-command shape is what the apply layer writes;
 *  the source scanner emits multi-command entries because that's how settings
 *  files are authored.
 */
export function explodeHookCommands(entry: HookEntry): HookEntry[] {
  if (entry.commands.length === 1) return [entry];
  // An entry without a shell command yields nothing: there is no command to copy.
  return entry.commands.map((c) => ({ ...entry, commands: [c] }));
}

/** Re-find a single-command HookEntry inside a list of multi-command entries by key. */
export function findHookByKey(entries: HookEntry[], key: string): HookEntry | undefined {
  // Templates saved before args and `if` counted hold a key made from the command
  // alone. Honour one only when a single hook fits it, never by guessing.
  const byCommandOnly: HookEntry[] = [];
  for (const e of entries) {
    for (const c of e.commands) {
      const single = { ...e, commands: [c] };
      if (hookKey(single) === key) return single;
      if (makeHookKey(e.event, e.matcher, c.command) === key) byCommandOnly.push(single);
    }
  }
  return byCommandOnly.length === 1 ? byCommandOnly[0] : undefined;
}

/** Re-find an McpServer by name. */
export function findMcpByKey(servers: McpServer[], key: string): McpServer | undefined {
  return servers.find((s) => s.name === key);
}

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}
