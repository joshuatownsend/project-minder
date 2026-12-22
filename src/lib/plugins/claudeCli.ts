import "server-only";
import { execFile } from "child_process";
import { promises as fs } from "fs";
import path from "path";
import os from "os";
import { demoMode } from "@/lib/demo/demoMode";
import { summarizeModAccess, type CliPlugin, type ModAccess, type PluginCliInfo } from "./shared";

/**
 * Optional detail from the `claude` command. Built-in plugins, load remarks and
 * what a mod's code uses are known only to Claude Code. Nothing here may throw
 * or hold up the plugin list: a missing command is an answer, not an error.
 */

const OK_TTL_MS = 10 * 60_000;
const FAIL_TTL_MS = 60_000;
const TIMEOUT_MS = 60_000;

interface Slot<T> {
  value: Promise<T>;
  expires: number;
}

const g = globalThis as unknown as {
  __pluginCliList?: Slot<PluginCliInfo> | null;
  __modAccess?: Map<string, Slot<ModAccess>>;
};

/** Absolute path of `claude`, so a plugin folder can never supply its own. */
async function findClaude(): Promise<string | null> {
  const names = process.platform === "win32" ? ["claude.exe", "claude.cmd"] : ["claude"];
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter((d) => path.isAbsolute(d));
  // The tray app can start with a shorter PATH than a terminal has.
  dirs.push(path.join(os.homedir(), ".local", "bin"));
  for (const dir of dirs) {
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        if ((await fs.stat(file)).isFile()) return file;
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

/** Run `claude` and parse its JSON. A non-zero exit still counts if it printed JSON. */
async function runClaudeJson(args: string[]): Promise<{ ok: true; doc: unknown } | { ok: false; reason: "not-found" | "failed" }> {
  const bin = await findClaude();
  if (!bin) return { ok: false, reason: "not-found" };

  let cmd = bin;
  let argv = args;
  let verbatim = false;
  if (bin.toLowerCase().endsWith(".cmd")) {
    // cmd.exe has no safe escape for these even inside quotes.
    if (args.some((a) => /["%!\r\n]/.test(a))) return { ok: false, reason: "failed" };
    cmd = process.env.ComSpec ?? "cmd.exe";
    argv = ["/d", "/s", "/c", `"${[bin, ...args].map((a) => `"${a}"`).join(" ")}"`];
    verbatim = true;
  }

  return new Promise((resolve) => {
    execFile(
      cmd,
      argv,
      {
        cwd: os.homedir(),
        timeout: TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        windowsVerbatimArguments: verbatim,
      },
      (_err, stdout) => {
        try {
          resolve({ ok: true, doc: JSON.parse(String(stdout)) });
        } catch {
          resolve({ ok: false, reason: "failed" });
        }
      },
    );
  });
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : [];
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** @internal Exported for vitest. Returns null when the output has no plugin list. */
export function parsePluginList(doc: unknown): CliPlugin[] | null {
  const raw = Array.isArray(doc) ? doc : obj(doc).installed;
  if (!Array.isArray(raw)) return null;
  const out: CliPlugin[] = [];
  for (const p of list(raw)) {
    const id = str(p.id);
    // An install tied to one project says nothing about the user's own state.
    if (!id || str(p.projectPath)) continue;
    const version = str(p.version);
    out.push({
      id,
      enabled: p.enabled === true,
      version: version === "unknown" ? undefined : version,
      displayName: str(p.displayName),
      description: str(p.summary),
      notes: [...strings(p.errors), ...strings(p.notes)],
      ...(list(p.noteDetails).some((n) => n.type === "synced-plugin-shadowed") ? { shadowed: true } : {}),
    });
  }
  return out;
}

/** @internal Exported for vitest. Returns null when the report describes no module. */
export function parseModAccess(doc: unknown): Extract<ModAccess, { available: true }> | null {
  const report = obj(doc);
  const events = new Set<string>();
  const calls = new Set<string>();
  const gates = new Set<string>();
  const env = new Set<string>();
  const commands = new Set<string>();
  const tools = new Set<string>();
  const hosts = new Set<string>(strings(obj(report.hosts).named));
  let modules = 0;

  for (const content of [obj(report.manifest), ...list(report.contents)]) {
    for (const gate of list(content.gatingHooks)) {
      const hook = str(gate.hook) ?? str(gate.pattern);
      if (hook) gates.add(hook);
    }
    for (const mod of list(content.modules)) {
      modules++;
      const uses = obj(mod.uses);
      const registers = obj(uses.registers);
      strings(uses.events).forEach((x) => events.add(x));
      strings(uses.calls).forEach((x) => calls.add(x));
      strings(obj(uses.env).reads).forEach((x) => env.add(x));
      strings(obj(uses.hosts).named).forEach((x) => hosts.add(x));
      strings(registers.command).forEach((x) => commands.add(x));
      strings(registers.tool).forEach((x) => tools.add(x));
    }
  }
  if (modules === 0) return null;

  const access = { events: [...events], calls: [...calls], env: [...env] };
  return {
    available: true,
    summary: summarizeModAccess(access),
    ...access,
    gates: [...gates],
    hosts: [...hosts],
    commands: [...commands],
    tools: [...tools],
  };
}

/** Cache the promise so concurrent requests share one process. */
function remember<T extends { available: boolean }>(slot: Slot<T>): Slot<T> {
  void slot.value.then((v) => {
    if (!v.available) slot.expires = Date.now() + FAIL_TTL_MS;
  });
  return slot;
}

export async function getPluginCliInfo(): Promise<PluginCliInfo> {
  if (await demoMode()) {
    const { demoPluginCliInfo } = await import("@/lib/demo/plugins");
    return demoPluginCliInfo();
  }
  const slot = g.__pluginCliList;
  if (slot && slot.expires > Date.now()) return slot.value;
  const value = runClaudeJson(["plugin", "list", "--json"]).then((r): PluginCliInfo => {
    if (!r.ok) return { available: false, reason: r.reason };
    const plugins = parsePluginList(r.doc);
    return plugins ? { available: true, plugins } : { available: false, reason: "failed" };
  });
  g.__pluginCliList = remember({ value, expires: Date.now() + OK_TTL_MS });
  return value;
}

/** `installPath` must come from Minder's own plugin list, never from a request. */
export async function getModAccess(installPath: string): Promise<ModAccess> {
  const cache = (g.__modAccess ??= new Map());
  const slot = cache.get(installPath);
  if (slot && slot.expires > Date.now()) return slot.value;
  const value = runClaudeJson(["plugin", "validate", "--json", installPath]).then(
    (r): ModAccess =>
      r.ok ? (parseModAccess(r.doc) ?? { available: false, reason: "failed" }) : { available: false, reason: r.reason },
  );
  cache.set(installPath, remember({ value, expires: Date.now() + OK_TTL_MS }));
  return value;
}

export function invalidatePluginCliCache(): void {
  g.__pluginCliList = null;
  g.__modAccess?.clear();
}
