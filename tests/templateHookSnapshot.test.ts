import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { saveAsSnapshot } from "@/lib/template/promote";
import { makeHookKey } from "@/lib/template/unitKey";
import type { MinderConfig } from "@/lib/types";

let root: string;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "hooksnap-")));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function findFile(dir: string, name: string): Promise<string[]> {
  const all = await fs.readdir(dir, { recursive: true });
  return all.filter((f) => path.basename(f) === name).map((f) => path.join(dir, f));
}

describe("saving a hook into a template", () => {
  it("keeps every setting but env values, and the script that only args names", async () => {
    const proj = path.join(root, "src");
    await fs.mkdir(path.join(proj, ".claude", "hooks"), { recursive: true });
    await fs.writeFile(path.join(proj, ".claude", "hooks", "g.mjs"), "x");
    const hook = {
      type: "command",
      command: "node",
      args: ["${CLAUDE_PROJECT_DIR}/.claude/hooks/g.mjs"],
      if: "Bash(git *)",
      async: true,
      env: { LEVEL: "strict" },
      timeout: 5,
    };
    await fs.writeFile(
      path.join(proj, ".claude", "settings.json"),
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [hook] }] } }),
    );
    const cfg = { statuses: {}, hidden: [], portOverrides: {}, devRoot: root, devRoots: [root] } as MinderConfig;
    const manifest = {
      schemaVersion: 1,
      slug: "t",
      name: "T",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      kind: "live",
      liveSourceSlug: "src",
      units: {
        agents: [], skills: [], commands: [], mcp: [], plugins: [], workflows: [], settings: [],
        hooks: [{ kind: "hook", key: makeHookKey("PreToolUse", "Bash", "node") }],
      },
    } as never;
    const r = await saveAsSnapshot(cfg, { projects: [{ slug: "src", path: proj }] } as never, "t", manifest);
    expect(r).not.toHaveProperty("error");

    const bundle = path.join(root, ".minder", "templates", "t");
    const [settings] = await findFile(bundle, "settings.json");
    expect(JSON.parse(await fs.readFile(settings, "utf-8")).hooks.PreToolUse[0].hooks).toEqual([{ ...hook, env: { LEVEL: "" } }]);
    expect(await findFile(bundle, "g.mjs")).toHaveLength(1);
  });
});
