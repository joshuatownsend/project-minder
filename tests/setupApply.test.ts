import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { applySetup } from "@/lib/setupApply";
import * as wsl from "@/lib/wsl";
import { PLANNING_HOOK_SOURCE, PLANNING_RULES_BLOCK } from "@/lib/setup-content";

let root: string;
let project: string;
let claudeHome: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "setup-apply-test-"));
  project = path.join(root, "project");
  claudeHome = path.join(root, "home", ".claude");
  await fs.mkdir(path.join(project, ".claude"), { recursive: true });
});

// maxRetries/retryDelay: on Windows, recursive rm can transiently throw
// ENOTEMPTY/EBUSY when a just-closed file handle hasn't been released yet.
afterEach(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const read = (...p: string[]) => fs.readFile(path.join(...p), "utf-8");
const exists = (...p: string[]) => fs.access(path.join(...p)).then(() => true, () => false);

describe("applySetup: instructions", () => {
  it("creates both files in an empty project", async () => {
    const { instructions } = await applySetup(project, "instructions");
    expect(instructions).toMatchObject({ layout: "none", agents: "applied", claude: "applied" });
    expect(await read(project, "AGENTS.md")).toContain(PLANNING_RULES_BLOCK);
    expect(await read(project, "CLAUDE.md")).toBe("@AGENTS.md\n");
  });

  it("replaces old rules, backs up the original, and is a no-op the second time", async () => {
    const original = "# CLAUDE.md\n\n## TODO\n- old\n\n## Other\n\nkeep\n";
    await fs.writeFile(path.join(project, "CLAUDE.md"), original);
    await applySetup(project, "instructions");
    const agents = await read(project, "AGENTS.md");
    expect(agents).toBe(`# AGENTS.md\n\n${PLANNING_RULES_BLOCK}\n\n## Other\n\nkeep\n`);
    expect(await read(project, "CLAUDE.md.minder-bak")).toBe(original);

    const again = await applySetup(project, "instructions");
    expect(again.instructions).toMatchObject({ agents: "already-present", claude: "already-present" });
    expect(await read(project, "AGENTS.md")).toBe(agents);
  });

  it("changes nothing on a dry run or when the files need merging", async () => {
    await fs.writeFile(path.join(project, "CLAUDE.md"), "a\n");
    const dry = await applySetup(project, "instructions", { dryRun: true });
    expect(dry.instructions?.agents).toBe("applied");
    expect(await exists(project, "AGENTS.md")).toBe(false);

    await fs.writeFile(path.join(project, "AGENTS.md"), "b\n");
    const merge = await applySetup(project, "instructions");
    expect(merge.instructions).toMatchObject({ needsMerge: true, onlyInAgents: ["b"] });
    expect(await read(project, "AGENTS.md")).toBe("b\n");
    expect(await read(project, "CLAUDE.md")).toBe("a\n");
  });
});

describe("applySetup: hooks", () => {
  it("installs the user-level check once and keeps other settings", async () => {
    await fs.mkdir(claudeHome, { recursive: true });
    await fs.writeFile(
      path.join(claudeHome, "settings.json"),
      JSON.stringify({ model: "x", hooks: { Stop: [], PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "mine" }] }] } })
    );
    const first = await applySetup(project, "hooks", { claudeHome });
    expect(first.hooks).toEqual({ script: "applied", settings: "applied", retired: [], rulesMissing: true });
    expect(await read(claudeHome, "hooks", "planning-files-check.mjs")).toBe(PLANNING_HOOK_SOURCE);
    const settings = JSON.parse(await read(claudeHome, "settings.json"));
    expect(settings.model).toBe("x");
    expect(settings.hooks.Stop).toEqual([]);
    expect(settings.hooks.PreToolUse).toHaveLength(2);

    const second = await applySetup(project, "hooks", { claudeHome });
    expect(second.hooks).toEqual({ script: "already-present", settings: "already-present", retired: [], rulesMissing: true });
  });

  it("turns off older project validators and leaves other hooks", async () => {
    const cmd = (name: string) => ({ type: "command", command: `node "$CLAUDE_PROJECT_DIR/.claude/hooks/${name}"` });
    await fs.writeFile(
      path.join(project, ".claude", "settings.json"),
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Write|Edit", hooks: [cmd("validate-todo-format.mjs"), cmd("block-env-edits.mjs")] }] } })
    );
    await fs.writeFile(
      path.join(project, ".claude", "settings.local.json"),
      JSON.stringify({ permissions: {}, hooks: { PreToolUse: [{ matcher: "Write|Edit", hooks: [cmd("validate-manual-steps.mjs")] }] } })
    );
    // Without the new rules the new check ignores the project, so the old ones stay.
    await fs.writeFile(path.join(project, "CLAUDE.md"), "a\n");
    await fs.writeFile(path.join(project, "AGENTS.md"), "b\n");
    for (const action of ["hooks", "both"] as const) {
      const before = await applySetup(project, action, { claudeHome });
      expect(before.hooks).toMatchObject({ retired: [], rulesMissing: true });
    }

    await fs.writeFile(path.join(project, "AGENTS.md"), PLANNING_RULES_BLOCK);
    const { hooks } = await applySetup(project, "hooks", { claudeHome });
    expect(hooks?.rulesMissing).toBe(false);
    expect(hooks?.retired).toEqual([
      "settings.json: validate-todo-format.mjs",
      "settings.local.json: validate-manual-steps.mjs",
    ]);
    const shared = JSON.parse(await read(project, ".claude", "settings.json"));
    expect(shared.hooks.PreToolUse[0].hooks).toEqual([cmd("block-env-edits.mjs")]);
    expect(JSON.parse(await read(project, ".claude", "settings.local.json"))).toEqual({ permissions: {} });
  });

  it("keeps the old validators of a project inside WSL", async () => {
    const settings = JSON.stringify({
      hooks: { PreToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "node validate-todo-format.mjs" }] }] },
    });
    await fs.writeFile(path.join(project, ".claude", "settings.json"), settings);
    await fs.writeFile(path.join(project, "AGENTS.md"), PLANNING_RULES_BLOCK);
    const spy = vi.spyOn(wsl, "parseWslUncPath").mockReturnValue({ distro: "Ubuntu" });
    const { hooks } = await applySetup(project, "hooks", { claudeHome }).finally(() => spy.mockRestore());
    expect(hooks?.retired).toEqual([]);
    expect(await read(project, ".claude", "settings.json")).toBe(settings);
  });

  it("writes nothing when a settings file is invalid", async () => {
    await fs.writeFile(path.join(project, ".claude", "settings.local.json"), "{ nope");
    await expect(applySetup(project, "hooks", { claudeHome })).rejects.toThrow(/invalid JSON/i);
    expect(await exists(claudeHome, "settings.json")).toBe(false);
    expect(await exists(claudeHome, "hooks")).toBe(false);
  });
});
