/**
 * Applies Project Minder's planning setup, from the Setup page.
 *
 * - "instructions" puts the current rules in one project's AGENTS.md, imported
 *   by CLAUDE.md, replacing older versions of the rules.
 * - "hooks" installs one format check in the user's Claude settings and retires
 *   the per-project validators this page used to install.
 *
 * Both are safe to repeat, back up what they change, and support a dry run.
 */

import { promises as fs } from "fs";
import path from "path";
import { writeFileAtomic, withFileLock } from "./atomicWrite";
import { getPrimaryClaudeHome } from "./claudeHome";
import { PLANNING_RULES_START_RE } from "./planning/rulesBlock";
import { parseWslUncPath } from "./wsl";
import { planInstructions, type InstructionsLayout } from "./planning/instructions";
import { PLANNING_HOOK_FILENAME, PLANNING_HOOK_SOURCE } from "./planning/hookSource";
import { HOOKS_SETTINGS_SNIPPET } from "./setup-content";

export type ApplyAction = "instructions" | "hooks" | "both";
export type ApplyStatus = "applied" | "already-present";

export interface InstructionsResult {
  layout: InstructionsLayout;
  /** Nothing was changed: AGENTS.md and CLAUDE.md differ and need merging first. */
  needsMerge: boolean;
  agents: ApplyStatus;
  claude: ApplyStatus;
  /** Text of the older sections taken out. */
  removed: string[];
  /** When a merge is needed: lines found only in AGENTS.md. */
  onlyInAgents: string[];
}

export interface HooksResult {
  script: ApplyStatus;
  settings: ApplyStatus;
  /** Older validators no longer run in this project, as "settings file: script". */
  retired: string[];
  /**
   * The project doesn't have the new rules, so the check ignores it. Any older
   * validators were left on.
   */
  rulesMissing: boolean;
}

export interface ApplyResult {
  dryRun: boolean;
  instructions?: InstructionsResult;
  hooks?: HooksResult;
}

export interface ApplyOptions {
  dryRun?: boolean;
  /** Overridden in tests. */
  claudeHome?: string;
}

interface HookCommand {
  type?: string;
  command?: string;
}
interface HookEntry {
  matcher?: string;
  hooks?: HookCommand[];
}
interface SettingsShape {
  hooks?: { PreToolUse?: HookEntry[]; [key: string]: unknown };
  [key: string]: unknown;
}

const RETIRED_SCRIPTS = ["validate-todo-format.mjs", "validate-manual-steps.mjs"];
const HOOK_ENTRY = (JSON.parse(HOOKS_SETTINGS_SNIPPET) as SettingsShape).hooks!.PreToolUse![0];

export async function applySetup(
  projectPath: string,
  action: ApplyAction,
  opts: ApplyOptions = {}
): Promise<ApplyResult> {
  const dryRun = opts.dryRun ?? false;
  const result: ApplyResult = { dryRun };
  if (action !== "hooks") result.instructions = await applyInstructions(projectPath, dryRun);
  if (action !== "instructions") {
    // After a real or previewed Step 1, unless it stopped for a merge.
    const rulesActive =
      (result.instructions !== undefined && !result.instructions.needsMerge) ||
      (await hasPlanningRules(projectPath));
    result.hooks = await applyHooks(projectPath, opts.claudeHome ?? getPrimaryClaudeHome(), dryRun, rulesActive);
  }
  return result;
}

async function readOrNull(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Same test as the installed check: without the marker it does nothing. */
async function hasPlanningRules(projectPath: string): Promise<boolean> {
  const files = await Promise.all(
    ["AGENTS.md", "CLAUDE.md"].map((name) => readOrNull(path.join(projectPath, name)))
  );
  return files.some((text) => text !== null && PLANNING_RULES_START_RE.test(text));
}

/** Write `next` over `current`, keeping a backup of what was there. */
async function replaceFile(filePath: string, current: string | null, next: string): Promise<void> {
  if (current !== null) await writeFileAtomic(`${filePath}.minder-bak`, current);
  await writeFileAtomic(filePath, next);
}

async function applyInstructions(projectPath: string, dryRun: boolean): Promise<InstructionsResult> {
  const agentsPath = path.join(projectPath, "AGENTS.md");
  const claudePath = path.join(projectPath, "CLAUDE.md");
  const [agents, claude] = await Promise.all([readOrNull(agentsPath), readOrNull(claudePath)]);
  const plan = planInstructions(claude, agents);
  const agentsChanged = plan.agents !== null && plan.agents !== agents;
  const claudeChanged = plan.claude !== null && plan.claude !== claude;

  if (!dryRun) {
    // AGENTS.md first: CLAUDE.md must never import a file that isn't there yet.
    if (agentsChanged) await replaceFile(agentsPath, agents, plan.agents!);
    if (claudeChanged) await replaceFile(claudePath, claude, plan.claude!);
  }
  return {
    layout: plan.layout,
    needsMerge: plan.layout === "diverged",
    agents: agentsChanged ? "applied" : "already-present",
    claude: claudeChanged ? "applied" : "already-present",
    removed: plan.removed,
    onlyInAgents: plan.onlyInAgents,
  };
}

function parseSettings(raw: string | null, filePath: string): SettingsShape {
  if (raw === null || !raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as SettingsShape;
  } catch {
    // reported below
  }
  throw new Error(`${filePath} contains invalid JSON. Fix it before retrying.`);
}

const preToolUse = (settings: SettingsShape): HookEntry[] =>
  Array.isArray(settings.hooks?.PreToolUse) ? settings.hooks.PreToolUse : [];

const commandsOf = (entry: HookEntry | null): HookCommand[] =>
  Array.isArray(entry?.hooks) ? entry.hooks : [];

async function applyHooks(
  projectPath: string,
  claudeHome: string,
  dryRun: boolean,
  rulesActive: boolean
): Promise<HooksResult> {
  const scriptPath = path.join(claudeHome, "hooks", PLANNING_HOOK_FILENAME);
  const settingsPath = path.join(claudeHome, "settings.json");

  // Read everything first, so invalid JSON anywhere stops us before any write.
  const currentScript = await readOrNull(scriptPath);
  const scriptChanged = currentScript !== PLANNING_HOOK_SOURCE;
  const projectFiles = ["settings.json", "settings.local.json"].map((name) => ({
    name,
    filePath: path.join(projectPath, ".claude", name),
  }));
  parseSettings(await readOrNull(settingsPath), settingsPath);
  for (const f of projectFiles) parseSettings(await readOrNull(f.filePath), f.filePath);

  if (scriptChanged && !dryRun) {
    await fs.mkdir(path.dirname(scriptPath), { recursive: true });
    await replaceFile(scriptPath, currentScript, PLANNING_HOOK_SOURCE);
  }

  const settingsChanged = await withFileLock(settingsPath, async () => {
    const raw = await readOrNull(settingsPath);
    const settings = parseSettings(raw, settingsPath);
    const entries = preToolUse(settings);
    const wired = entries.some((e) =>
      commandsOf(e).some((h) => h?.command?.includes(PLANNING_HOOK_FILENAME))
    );
    if (wired) return false;
    if (!dryRun) {
      settings.hooks = { ...settings.hooks, PreToolUse: [...entries, HOOK_ENTRY] };
      await replaceFile(settingsPath, raw, JSON.stringify(settings, null, 2) + "\n");
    }
    return true;
  });

  const retired: string[] = [];
  // Claude inside a WSL distro reads that distro's settings, not the ones
  // written above, so there the project's own hooks are still its only check.
  // The same goes for any project the new check would ignore.
  const retireFrom = !rulesActive || parseWslUncPath(projectPath) ? [] : projectFiles;
  for (const { name, filePath } of retireFrom) {
    await withFileLock(filePath, async () => {
      const raw = await readOrNull(filePath);
      if (raw === null) return;
      const settings = parseSettings(raw, filePath);
      const isRetired = (h: HookCommand) =>
        RETIRED_SCRIPTS.some((script) => h?.command?.includes(script));
      const found = preToolUse(settings).flatMap((e) => commandsOf(e).filter(isRetired));
      if (found.length === 0) return;
      for (const h of found) {
        retired.push(`${name}: ${RETIRED_SCRIPTS.find((s) => h.command!.includes(s))}`);
      }
      if (dryRun) return;

      const kept = preToolUse(settings)
        .map((e) => (commandsOf(e).some(isRetired) ? { ...e, hooks: commandsOf(e).filter((h) => !isRetired(h)) } : e))
        .filter((e) => !Array.isArray(e?.hooks) || e.hooks.length > 0);
      const { PreToolUse: _old, ...otherHooks } = settings.hooks!;
      const hooks = kept.length > 0 ? { ...otherHooks, PreToolUse: kept } : otherHooks;
      if (Object.keys(hooks).length > 0) settings.hooks = hooks;
      else delete settings.hooks;
      await replaceFile(filePath, raw, JSON.stringify(settings, null, 2) + "\n");
    });
  }

  return {
    script: scriptChanged ? "applied" : "already-present",
    settings: settingsChanged ? "applied" : "already-present",
    retired,
    rulesMissing: !rulesActive,
  };
}
