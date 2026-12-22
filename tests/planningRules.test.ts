import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "child_process";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { archiveFinishedManualSteps, archiveFinishedTodos } from "@/lib/planning/archiveFinished";
import { planInstructions, stripPlanningSections, withPlanningRules } from "@/lib/planning/instructions";
import { PLANNING_HOOK_SOURCE } from "@/lib/planning/hookSource";
import { PLANNING_RULES_BLOCK } from "@/lib/planning/rulesBlock";
import * as config from "@/lib/config";
import { canonicalProjectDir } from "@/lib/canonicalProjectPath";
import { listLinkedWorktrees, mainCheckoutOf } from "@/lib/gitWorktree";
import { manualStepsOnlyInWorktree, todosOnlyInWorktree } from "@/lib/scanner/worktrees";
import { parseManualStepsMd } from "@/lib/scanner/manualStepsMd";
import { parseTodoMd } from "@/lib/scanner/todoMd";

let dir: string;
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "planning-")));
  await fs.writeFile(path.join(dir, "check.mjs"), PLANNING_HOOK_SOURCE);
});
afterEach(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const LEGACY = `## TODO
- If I give you a TODO, save it to TODO.md in our repo.

## Manual Steps Logging (add this block to your CLAUDE.md)

---

### Manual Step Logging

Append only.

#### Format

\`\`\`
## YYYY-MM-DD HH:MM | <slug> | <title>

- [ ] First

---
\`\`\`

#### Rules

1. **Append only**

#### Example entry

\`\`\`
## 2026-03-17 14:32 | auth | Clerk

- [ ] Install

---
\`\`\`
`;

describe("withPlanningRules", () => {
  it("replaces old sections in place and keeps everything around them", () => {
    const { text, removed } = withPlanningRules(`# P\n\nIntro\n\n${LEGACY}\n## After\n\nKeep me\n`);
    expect(text).toBe(`# P\n\nIntro\n\n${PLANNING_RULES_BLOCK}\n\n## After\n\nKeep me\n`);
    expect(removed).toHaveLength(2);
    expect(withPlanningRules(text)).toEqual({ text, removed: [] });
  });

  it("handles numbered headings and separated sections, and leaves similar headings alone", () => {
    const src =
      "# 14. TODO\n\n- old\n\n# 15. Deploy\n\nx\n\n## 9. Manual Steps Logging\n\nold\n\n## Tracking TODO.md / MANUAL_STEPS.md in Git\n\nkeep\n";
    const { text } = withPlanningRules(src);
    expect(text).toBe(
      `${PLANNING_RULES_BLOCK}\n\n# 15. Deploy\n\nx\n\n## Tracking TODO.md / MANUAL_STEPS.md in Git\n\nkeep\n`
    );
  });

  it("ignores headings inside code fences", () => {
    const src = "# P\n\n```\n## TODO\n```\n";
    expect(stripPlanningSections(src).removed).toEqual([]);
  });

  it("leaves a marked block shown as an example alone", () => {
    const example = "```markdown\n<!-- planning-rules:v2 start -->\nold\n<!-- planning-rules:v2 end -->\n```";
    const { text, removed } = withPlanningRules(`# P\n\n${example}\n`);
    expect(removed).toEqual([]);
    expect(text).toBe(`# P\n\n${example}\n\n${PLANNING_RULES_BLOCK}\n`);
    expect(withPlanningRules(text).text).toBe(text);
  });

  it("keeps CRLF line endings", () => {
    const { text } = withPlanningRules(`# P\n\n${LEGACY}\n## After\n`.replace(/\n/g, "\r\n"));
    expect(text.replace(/\r\n/g, "")).not.toContain("\n");
    expect(withPlanningRules(text).text).toBe(text);
  });

  it("upgrades an older marked block", () => {
    const old = "a\n\n<!-- planning-rules:v2 start -->\n## TODO\nold\n<!-- planning-rules:v2 end -->\n\nb\n";
    expect(withPlanningRules(old).text).toBe(`a\n\n${PLANNING_RULES_BLOCK}\n\nb\n`);
  });
});

describe("planInstructions", () => {
  it("moves CLAUDE.md into AGENTS.md and imports it", () => {
    const plan = planInstructions(`# CLAUDE.md\n\nUse Claude well\n\n${LEGACY}`, null);
    expect(plan.layout).toBe("claude-only");
    expect(plan.claude).toBe("@AGENTS.md\n");
    expect(plan.agents).toContain("# AGENTS.md\n\nUse Claude well\n");
    expect(planInstructions(plan.claude, plan.agents)).toMatchObject({ layout: "imports", agents: null, claude: null });
  });

  it("treats a converted copy as a copy, and refuses files that differ", () => {
    const claude = "# CLAUDE.md\n\nUse Claude Code\n\nNewer line\n";
    const converted = `# AGENTS.md\n\nUse Codex\n\n${LEGACY.replace("your CLAUDE.md", "your AGENTS.md")}`;
    expect(planInstructions(claude, converted).layout).toBe("copy");
    const plan = planInstructions(claude, "# AGENTS.md\n\nOnly here\n");
    expect(plan).toMatchObject({ layout: "diverged", agents: null, claude: null, onlyInAgents: ["Only here"] });

    // The same lines in another section or order are different instructions.
    const rules = "# P\n\n## Local\n\n## Production\n\n- Ask first\n- Then deploy\n";
    for (const [moved, line] of [
      ["# P\n\n## Local\n\n- Ask first\n\n## Production\n\n- Then deploy\n", "- Ask first"],
      ["# P\n\n## Local\n\n- Ask first\n- Then deploy\n", "- Ask first"],
      ["# P\n\n## Local\n\n## Production\n\n- Then deploy\n- Ask first\n", "- Ask first"],
    ]) {
      const p = planInstructions(rules, moved);
      expect(p.layout).toBe("diverged");
      expect(p.onlyInAgents).toContain(line);
    }
  });

  it("strips old rules from both files when CLAUDE.md already imports", () => {
    const plan = planInstructions(`@AGENTS.md\n\n${LEGACY}\n## Mine\n\nx\n`, "# A\n");
    expect(plan.claude).toBe("@AGENTS.md\n\n## Mine\n\nx\n");
    expect(plan.agents).toContain(PLANNING_RULES_BLOCK);
  });
});

describe("archiveFinishedTodos", () => {
  it("moves finished items with their details, and keeps the rest", () => {
    const active = [
      "# TODO", "", "## Billing", "", "- [x] Done one", "  detail", "", "  more", "- [ ] Open", "  - [x] done child",
      "", "## Old", "", "- [x] Done two (2026-01-02: shipped)", "- [x] Parent", "  - [ ] open child", "", "## Gone", "", "- [x] Last", "",
    ].join("\n");
    const r = archiveFinishedTodos(active, null, "2026-12-22");
    expect(r.moved).toBe(3);
    expect(r.active).toBe(
      ["# TODO", "", "## Billing", "", "- [ ] Open", "  - [x] done child", "", "## Old", "", "- [x] Parent", "  - [ ] open child", ""].join("\n")
    );
    expect(r.archive).toContain("### Billing\n\n- [x] Done one (archived 2026-12-22: checked off earlier, finish date not recorded)\n  detail\n\n  more");
    expect(r.archive).toContain("- [x] Done two (2026-01-02: shipped)");
    expect(parseTodoMd(r.active)!.completed + parseTodoMd(r.archive!)!.completed).toBe(parseTodoMd(active)!.completed);
    expect(archiveFinishedTodos(r.active, r.archive, "2026-12-22").moved).toBe(0);
  });

  it("appends to an existing archive and keeps line endings", () => {
    const r = archiveFinishedTodos("- [x] A\r\n- [ ] B\r\n", "# Mine\r\n\r\n- [x] old\r\n", "2026-12-22");
    expect(r.active).toBe("- [ ] B\r\n");
    expect(r.archive!.startsWith("# Mine\r\n\r\n- [x] old\r\n\r\n## Moved")).toBe(true);
    expect(r.archive!.replace(/\r\n/g, "")).not.toContain("\n");
  });
});

describe("archiveFinishedManualSteps", () => {
  const done = "## 2026-01-01 10:00 | a | Done\n\n- [x] one\n  ```\n  ## not a header\n  ```\n\n---\n";
  const open = "## 2026-01-02 10:00 | b | Open\n\n- [x] one\n- [ ] two\n\n---\n";

  it("moves only entries with no open steps", () => {
    const r = archiveFinishedManualSteps(`# Manual steps\n\n${done}\n${open}`, null, "2026-12-22");
    expect(r.active).toBe(`# Manual steps\n\n${open}`);
    expect(r.titles).toEqual(["2026-01-01 10:00 | a | Done"]);
    expect(r.archive).toContain("## 2026-01-01 10:00 | a | Done\n\n> archived 2026-12-22: ");
    expect(parseManualStepsMd(r.archive!).totalSteps).toBe(1);
  });

  it("keeps entries that have notes but no steps", () => {
    const text = "## 2026-01-01 10:00 | a | Note\n\nJust text\n\n---\n";
    expect(archiveFinishedManualSteps(text, null, "2026-12-22").moved).toBe(0);
  });
});

function hook(input: object): string {
  return execFileSync("node", [path.join(dir, "check.mjs")], { input: JSON.stringify(input), encoding: "utf-8" });
}
const check = (...files: string[]) =>
  spawnSync("node", [path.join(dir, "check.mjs"), "--check", ...files], { cwd: dir, encoding: "utf-8" });

describe("planning-files-check.mjs", () => {
  const steps = () => path.join(dir, "MANUAL_STEPS.md");
  const bad = "## [2026-01-01 10:00] | a | T\n\n- [ ] x\n\n---\n";
  const withRules = () => fs.writeFile(path.join(dir, "AGENTS.md"), PLANNING_RULES_BLOCK);
  const write = (content: string) => hook({ tool_name: "Write", cwd: dir, tool_input: { file_path: steps(), content } });

  it("stays silent in projects without the rules", () => {
    expect(write(bad)).toBe("");
  });

  it("denies a new problem and never approves", async () => {
    await withRules();
    const out = JSON.parse(write(bad));
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(write("## 2026-01-01 10:00 | a | T\n\n- [ ] x\n\n---\n")).toBe("");
    expect(PLANNING_HOOK_SOURCE).not.toMatch(/decision:\s*['"](approve|allow)/i);
  });

  it("allows checking a box in a file with old problems", async () => {
    await withRules();
    await fs.writeFile(steps(), bad.replace(/\n/g, "\r\n"));
    const edit = (old_string: string, new_string: string) =>
      hook({ tool_name: "Edit", cwd: dir, tool_input: { file_path: steps(), old_string, new_string } });
    expect(edit("- [ ] x", "- [x] x")).toBe("");
    expect(edit("- [ ] x\n", "- [ ] x\n- bare\n")).toContain("deny");
    expect(edit("not there", "y")).toBe("");
  });

  it("accepts the example in the rules block, and what the archiver writes", async () => {
    const example = PLANNING_RULES_BLOCK.match(/```\n([\s\S]*?)```/)![1].replace("YYYY-MM-DD HH:MM", "2026-12-22 10:00");
    await fs.writeFile(steps(), example);
    const s = archiveFinishedManualSteps(example.replace("[ ]", "[x]"), null, "2026-12-22");
    await fs.writeFile(path.join(dir, "MANUAL_STEPS.archive.md"), s.archive!);
    const t = archiveFinishedTodos("## A\n\n- [x] one\n  detail\n", null, "2026-12-22");
    await fs.writeFile(path.join(dir, "TODO.archive.md"), t.archive!);
    const r = check();
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it("reports open items in an archive from the command line", async () => {
    await fs.writeFile(path.join(dir, "TODO.archive.md"), "- [ ] open (2026-01-01: x)\n");
    const r = check("TODO.archive.md");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("TODO.archive.md:1");
  });
});

describe("git worktrees", () => {
  it("finds linked worktrees anywhere, and their main checkout", async () => {
    const repo = path.join(dir, "repo");
    const wt = path.join(dir, "elsewhere", "repo");
    // Inside a commit hook git exports GIT_INDEX_FILE and friends, which would
    // point these commands at the repo being committed.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))) as NodeJS.ProcessEnv;
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null", ...args], { cwd: repo, stdio: "pipe", env });
    await fs.mkdir(repo);
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "x");
    git("worktree", "add", "-q", "-b", "feat/x", wt);
    expect(await listLinkedWorktrees(repo)).toEqual([{ worktreePath: wt, branch: "feat/x" }]);
    expect(await mainCheckoutOf(wt)).toBe(repo);
    expect(await mainCheckoutOf(repo)).toBeNull();
    await fs.rm(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    expect(await listLinkedWorktrees(repo)).toEqual([]);
  });

  it("redirects writes from a nested worktree, but not from one scanned as its own project", async () => {
    // Hand-written .git files: a worktree's points into the main checkout's .git/worktrees.
    const link = async (name: string, wt: string) => {
      const meta = path.join(dir, "main", ".git", "worktrees", name);
      await fs.mkdir(meta, { recursive: true });
      await fs.mkdir(wt, { recursive: true });
      await fs.writeFile(path.join(meta, "commondir"), "../..\n");
      await fs.writeFile(path.join(meta, "gitdir"), `${path.join(wt, ".git")}\n`);
      await fs.writeFile(path.join(wt, ".git"), `gitdir: ${meta}\n`);
    };
    const nested = path.join(dir, "main", ".claude", "worktrees", "n");
    const top = path.join(dir, "main-feature");
    await link("n", nested);
    await link("top", top);
    vi.spyOn(config, "readConfig").mockResolvedValue({} as never);
    vi.spyOn(config, "getDevRoots").mockReturnValue([dir]);
    expect(await canonicalProjectDir(nested)).toBe(path.join(dir, "main"));
    expect(await canonicalProjectDir(top)).toBe(top);
    vi.restoreAllMocks();
  });

  it("shows only what the main checkout is missing", () => {
    const todos = parseTodoMd("- [ ] shared\n- [ ] new\n");
    expect(todosOnlyInWorktree(todos, ["shared (2026-01-01: done)"])).toMatchObject({ total: 1, pending: 1 });
    expect(todosOnlyInWorktree(todos, ["shared", "new"])).toBeUndefined();
    expect(todosOnlyInWorktree(todos, ["shared (archived 2026-01-01: x)", "new \u2014 done 2026-01-01"])).toBeUndefined();
    // A longer item is a different item, not an archived copy.
    expect(todosOnlyInWorktree(todos, ["shared docs", "new (beta)"])).toMatchObject({ total: 2 });
    const steps = parseManualStepsMd("## 2026-01-01 10:00 | a | T\n\n- [ ] shared\n- [x] new\n\n---\n");
    const known = (header: string) => parseManualStepsMd(`## ${header}\n\n- [x] shared\n\n---\n`).entries;
    expect(manualStepsOnlyInWorktree(steps, known("2026-01-01 10:00 | a | T"))).toMatchObject({ totalSteps: 1, completedSteps: 1 });
    // The same wording in an unrelated entry doesn't make a step recorded.
    expect(manualStepsOnlyInWorktree(steps, known("2025-12-01 10:00 | b | Other"))).toMatchObject({ totalSteps: 2, pendingSteps: 1 });
  });
});

describe("a planning block that was never closed", () => {
  const broken = "# App\n\n<!-- planning-rules:v3 start -->\n## Planning files\n\n## Deployment\n\nDeploy from main.\n";

  it("keeps the instructions after it, however often the rules are applied", () => {
    const once = withPlanningRules(broken).text;
    expect(once).toContain("Deploy from main.");
    expect(once).toContain(PLANNING_RULES_BLOCK);
    expect(withPlanningRules(once)).toEqual({ text: once, removed: [] });
  });

  it("still replaces a complete older block that follows it", () => {
    const old = "<!-- planning-rules:v2 start -->\nold rule\n<!-- planning-rules:v2 end -->\n";
    const { text } = withPlanningRules(broken + "\n" + old);
    expect(text).toContain("Deploy from main.");
    expect(text).toContain(PLANNING_RULES_BLOCK);
    expect(text).not.toContain("old rule");
  });
});

describe("a section next to the old rules", () => {
  it("is kept even when its heading matches one of the old sub-headings", () => {
    const { text } = withPlanningRules("## TODO\n\nold rule\n\n### Rules\n\nold detail\n\n## Rules\n\nAsk before deploying.\n");
    expect(text).toContain("## Rules");
    expect(text).toContain("Ask before deploying.");
    expect(text).not.toContain("old rule");
    expect(text).not.toContain("old detail");
  });
});
