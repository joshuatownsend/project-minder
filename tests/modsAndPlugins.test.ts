import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { promises as fs } from "fs";
import os from "os";
import path from "path";

vi.mock("server-only", () => ({}));

import { readModModules, readUnregisteredPlugins } from "@/lib/plugins/unregistered";
import { parseModAccess, parsePluginList } from "@/lib/plugins/claudeCli";
import { filterPluginRows, mergeCliInfo, originOf, pluginId, webUrl } from "@/lib/plugins/shared";
import type { PluginRollupRow } from "@/lib/data/pluginRollup";
import { preserveEnvVars } from "./_helpers/preserveEnv";

preserveEnvVars(["MINDER_DEMO"]);

let home: string;
const claude = (...p: string[]) => path.join(home, ".claude", ...p);

async function write(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, typeof value === "string" ? value : JSON.stringify(value));
}

const manifest = (dir: string, value: unknown) => write(path.join(dir, ".claude-plugin", "plugin.json"), value);

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "pm-mods-"));
  vi.spyOn(os, "homedir").mockReturnValue(home);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(home, { recursive: true, force: true });
});

const byId = (rows: PluginRollupRow[]) => new Map(rows.map((r) => [pluginId(r.plugin), r]));

describe("readUnregisteredPlugins", () => {
  it("finds a mod in the skills folder and ignores plain skills", async () => {
    const dir = claude("skills", "bg-jobs");
    await manifest(dir, { name: "bg-jobs", version: "0.1.0", description: "Shows jobs." });
    await write(path.join(dir, "hooks", "hooks.json"), { modules: ["./register.ts"] });
    await write(claude("skills", "plain", "SKILL.md"), "# plain");

    const { rows } = await readUnregisteredPlugins();
    expect(rows.map((r) => pluginId(r.plugin))).toEqual(["bg-jobs@skills-dir"]);
    expect(rows[0]).toMatchObject({
      origin: "skills-dir",
      description: "Shows jobs.",
      mod: { modules: ["./register.ts"] },
      plugin: { version: "0.1.0", enabled: true, installPath: dir },
    });
  });

  it("is on by default, off by setting, and off when the manifest says so", async () => {
    await manifest(claude("skills", "a"), { name: "a" });
    await manifest(claude("skills", "b"), { name: "b" });
    await manifest(claude("skills", "c"), { name: "c", defaultEnabled: false });
    await manifest(claude("skills", "d"), { name: "d", defaultEnabled: false });
    await write(claude("settings.json"), { enabledPlugins: { "b@skills-dir": false, "d@skills-dir": true } });

    const rows = byId((await readUnregisteredPlugins()).rows);
    expect(["a", "b", "c", "d"].map((n) => rows.get(`${n}@skills-dir`)?.plugin.enabled)).toEqual([
      true, false, false, true,
    ]);
  });

  it("reads claude.ai plugins with their source and contents, newest download only", async () => {
    const bucket = claude("plugins", "synced", "org_account");
    // Listed first, so a reader that ignores generations would keep it.
    await manifest(path.join(bucket, "notes"), { name: "notes", version: "1.0.0" });
    await manifest(path.join(bucket, "notes~g2"), { name: "notes", version: "2.0.0" });
    await manifest(path.join(bucket, "notes~g10"), { name: "notes", version: "10.0.0" });
    await write(path.join(bucket, "notes~g10.meta.json"), { marketplace_name: "My Uploads" });
    await write(path.join(bucket, "notes~g10", "agents", "x.md"), "x");
    await write(path.join(bucket, "notes~g10", "skills", "s1", "SKILL.md"), "s");
    await write(path.join(bucket, "notes~g10", "skills", "s2", "SKILL.md"), "s");

    const { rows } = await readUnregisteredPlugins();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      origin: "synced",
      sourceLabel: "My Uploads",
      agentCount: 1,
      skillCount: 2,
      plugin: { name: "notes", marketplace: "synced", version: "10.0.0", enabled: true },
    });
    expect(rows[0].mod).toBeUndefined();
  });

  it("reads only the signed-in account when several have synced plugins", async () => {
    await manifest(claude("plugins", "synced", "o1_a1", "mine"), { name: "mine" });
    await manifest(claude("plugins", "synced", "o2_a2", "other"), { name: "other" });
    await write(path.join(home, ".claude.json"), { oauthAccount: { organizationUuid: "o1", accountUuid: "a1" } });
    const { rows } = await readUnregisteredPlugins();
    expect(rows.map((r) => r.plugin.name)).toEqual(["mine"]);
  });

  it("ignores plugins left behind by an account that is no longer signed in", async () => {
    await manifest(claude("plugins", "synced", "o2_a2", "other"), { name: "other" });
    await write(path.join(home, ".claude.json"), { oauthAccount: { organizationUuid: "o1", accountUuid: "a1" } });
    expect((await readUnregisteredPlugins()).rows).toEqual([]);

    await manifest(claude("plugins", "synced", "o3_a3", "third"), { name: "third" });
    expect((await readUnregisteredPlugins()).rows).toEqual([]);
  });

  it("keeps a blocked plugin blocked", async () => {
    await manifest(claude("skills", "a"), { name: "a" });
    await manifest(claude("skills", "b"), { name: "b" });
    await manifest(claude("plugins", "synced", "o1_a1", "c"), { name: "c" });
    await write(claude("settings.json"), { enabledPlugins: { "a@skills-dir": true } });
    await write(claude("plugins", "blocklist.json"), { plugins: [{ plugin: "a@skills-dir" }, { plugin: "c@synced" }] });
    const rows = byId((await readUnregisteredPlugins()).rows);
    expect(["a@skills-dir", "b@skills-dir", "c@synced"].map((id) => rows.get(id)?.plugin.blocked)).toEqual([
      true, false, true,
    ]);
  });

  it("reports disableAllHooks, and survives a missing or broken home", async () => {
    expect(await readUnregisteredPlugins()).toEqual({ rows: [], modsDisabled: false });
    await write(claude("settings.json"), { disableAllHooks: true });
    await write(claude("skills", "bad", ".claude-plugin", "plugin.json"), "{ nope");
    expect(await readUnregisteredPlugins()).toEqual({ rows: [], modsDisabled: true });
  });

  it("serves fixtures in demo mode without reading the home", async () => {
    process.env.MINDER_DEMO = "1";
    const readdir = vi.spyOn(fs, "readdir");
    const { rows } = await readUnregisteredPlugins();
    expect(rows.some((r) => r.mod)).toBe(true);
    for (const r of rows) expect(r.plugin.installPath).toContain("\\Users\\demo\\");
    expect(readdir).not.toHaveBeenCalled();
  });
});

describe("readModModules", () => {
  it("follows a hooks file named in the manifest but never leaves the plugin", async () => {
    const dir = claude("skills", "m");
    await manifest(dir, { name: "m", hooks: ["./hooks/other.json", "../outside.json"] });
    await write(path.join(dir, "hooks", "other.json"), { modules: ["./inside.ts"] });
    await write(claude("skills", "outside.json"), { modules: ["./outside.ts"] });
    expect(await readModModules(dir)).toEqual(["./inside.ts"]);
  });

  it("does not call ordinary command hooks a mod", async () => {
    const dir = claude("skills", "h");
    await write(path.join(dir, "hooks", "hooks.json"), {
      hooks: { Stop: [{ hooks: [{ type: "command", command: "echo hi" }] }] },
    });
    expect(await readModModules(dir)).toEqual([]);
  });
});

describe("claude command output", () => {
  it("reads the list, drops project installs and keeps remarks", () => {
    const parsed = parsePluginList([
      { id: "cc-plugin-privacy@builtin", enabled: true, version: "unknown", displayName: "Privacy", summary: "Blocks" },
      { id: "vercel@synced", enabled: true, notes: ["not loaded"], errors: ["boom"], noteDetails: [{ type: "synced-plugin-shadowed" }] },
      { id: "codex@openai-codex", enabled: true, projectPath: "C:\\dev\\x" },
      { nope: 1 },
    ]);
    expect(parsed).toEqual([
      { id: "cc-plugin-privacy@builtin", enabled: true, version: undefined, displayName: "Privacy", description: "Blocks", notes: [] },
      { id: "vercel@synced", enabled: true, version: undefined, displayName: undefined, description: undefined, notes: ["boom", "not loaded"], shadowed: true },
    ]);
    expect(parsePluginList({ installed: [] })).toEqual([]);
    expect(parsePluginList({ error: "x" })).toBeNull();
  });

  it("summarizes what a mod uses", () => {
    const access = parseModAccess({
      hosts: { named: ["api.example.com"] },
      contents: [
        {
          gatingHooks: [{ pattern: "tool.call", hook: "tool.call{tool=Bash}" }],
          modules: [
            {
              uses: {
                events: ["tool.call"],
                calls: ["process.run", "fs.read", "fs.write", "http.fetch"],
                env: { reads: ["TOKEN"] },
                hosts: { named: ["api.example.com", "b.example.com"] },
                registers: { command: ["jobs"], tool: ["count"] },
              },
            },
          ],
        },
      ],
    });
    expect(access).toMatchObject({
      gates: ["tool.call{tool=Bash}"],
      hosts: ["api.example.com", "b.example.com"],
      env: ["TOKEN"],
      commands: ["jobs"],
      tools: ["count"],
      summary: [
        "Runs programs on this computer",
        "Changes files",
        "Reads files",
        "Makes network requests",
        "Reads environment variables",
        "Sees Claude's tool calls",
      ],
    });
  });

  it("says nothing rather than 'uses nothing' when the report has no module", () => {
    expect(parseModAccess({ contents: [], provides: null })).toBeNull();
    expect(parseModAccess("garbage")).toBeNull();
  });
});

describe("webUrl", () => {
  it("accepts web addresses only", () => {
    expect(webUrl("https://github.com/a/b")).toBe("https://github.com/a/b");
    for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "file:///c:/x", "a/b", {}, undefined]) {
      expect(webUrl(bad), String(bad)).toBeUndefined();
    }
  });
});

describe("merging and filtering", () => {
  const row = (name: string, marketplace: string, extra: Partial<PluginRollupRow> = {}): PluginRollupRow => ({
    plugin: { name, marketplace, enabled: true, blocked: false },
    origin: originOf(marketplace),
    agentCount: 0,
    skillCount: 0,
    mcpServerCount: 0,
    totalInvocations: 0,
    ...extra,
  });
  const rows = [row("handoff", "skills-dir", { mod: { modules: ["./r.ts"] } }), row("vercel", "synced"), row("vercel", "official")];
  const cli = {
    available: true as const,
    plugins: [
      { id: "vercel@synced", enabled: false, notes: ["shadowed"], shadowed: true },
      { id: "cc-plugin-privacy@builtin", enabled: true, displayName: "Privacy", notes: [] },
    ],
  };

  it("adds built-ins and applies remarks to the exact id only", () => {
    const merged = byId(mergeCliInfo(rows, cli));
    expect(merged.size).toBe(4);
    expect(merged.get("vercel@synced")).toMatchObject({ notes: ["shadowed"], shadowed: true, plugin: { enabled: false } });
    expect(merged.get("vercel@official")?.plugin.enabled).toBe(true);
    expect(merged.get("vercel@official")?.shadowed).toBeUndefined();
    expect(merged.get("cc-plugin-privacy@builtin")).toMatchObject({ origin: "builtin", displayName: "Privacy" });
  });

  it("keeps the file-based list when the command is unavailable", () => {
    expect(mergeCliInfo(rows, { available: false, reason: "not-found" })).toBe(rows);
    expect(mergeCliInfo(rows, null)).toBe(rows);
  });

  it("filters by kind and searches display names", () => {
    const merged = mergeCliInfo(rows, cli);
    expect(filterPluginRows(merged, "mods", "").map((r) => r.plugin.name)).toEqual(["handoff"]);
    expect(filterPluginRows(merged, "builtin", "").map((r) => r.displayName)).toEqual(["Privacy"]);
    expect(filterPluginRows(merged, "all", "PRIVACY")).toHaveLength(1);
  });
});
