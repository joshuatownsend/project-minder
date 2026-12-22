import { promises as fs } from "fs";
import path from "path";
import { ManualStepEntry, ManualStepsInfo, ProjectData, TodoInfo, WorktreeOverlay } from "../types";
import { listLinkedWorktrees } from "../gitWorktree";
import { scanTodoArchive, scanTodoMd } from "./todoMd";
import { scanManualStepsArchive, scanManualStepsMd } from "./manualStepsMd";
import { scanInsightsMd } from "./insightsMd";

export { WORKTREE_SEP, isWorktreeEncodedDir } from "./worktreeCheck";
import { WORKTREE_SEP } from "./worktreeCheck";

/**
 * Parse the branch name from a worktree's `.git` file.
 *
 * Worktree `.git` files contain a single line like:
 *   gitdir: C:/dev/project-minder/.git/worktrees/feature-gitwc
 *
 * From that gitdir path, we read the `HEAD` file to get the actual branch ref.
 * Falls back to deriving a branch hint from the directory name.
 */
async function readWorktreeBranch(
  worktreePath: string,
  branchHint: string
): Promise<string> {
  try {
    const gitFileContent = await fs.readFile(
      path.join(worktreePath, ".git"),
      "utf-8"
    );
    const gitdirMatch = gitFileContent.trim().match(/^gitdir:\s*(.+)$/m);
    if (!gitdirMatch) return fallbackBranch(branchHint);

    const gitdir = gitdirMatch[1].trim();
    const headContent = await fs.readFile(
      path.join(gitdir, "HEAD"),
      "utf-8"
    );
    const refMatch = headContent.trim().match(/^ref:\s*refs\/heads\/(.+)$/);
    if (refMatch) return refMatch[1];

    // Detached HEAD — use hint
    return fallbackBranch(branchHint);
  } catch {
    return fallbackBranch(branchHint);
  }
}

/**
 * Convert a directory-name branch hint to a plausible branch name.
 * Claude Code encodes `/` as `-` in directory names, but branch names
 * commonly use a single namespace prefix (feature/, fix/, etc.).
 * Replace only the first `-` with `/` if the hint contains one.
 */
function fallbackBranch(hint: string): string {
  return hint.replace("-", "/");
}

/**
 * Discover worktree directories in devRoot and attach their markdown
 * file data to the corresponding parent projects.
 *
 * Mutates the `projects` array in-place, adding `worktrees` arrays.
 */
export async function attachWorktreeOverlays(
  projects: ProjectData[],
  allDirNames: string[],
  devRoot: string
): Promise<void> {
  // Build a lookup: lowercase dir name → project
  const dirNameToProject = new Map<string, ProjectData>();
  for (const p of projects) {
    const dirName = p.path.split(/[/\\]/).filter(Boolean).pop() ?? "";
    dirNameToProject.set(dirName.toLowerCase(), p);
  }

  // Find worktree directories
  const worktreeDirs = allDirNames.filter((d) =>
    d.toLowerCase().includes(WORKTREE_SEP.toLowerCase())
  );

  if (worktreeDirs.length === 0) return;

  // Process worktree directories in parallel
  const tasks = worktreeDirs.map(async (dirName) => {
    const sepIndex = dirName.toLowerCase().indexOf(WORKTREE_SEP.toLowerCase());
    const prefix = dirName.slice(0, sepIndex);
    const branchHint = dirName.slice(sepIndex + WORKTREE_SEP.length);

    // Find parent project
    const parent = dirNameToProject.get(prefix.toLowerCase());
    if (!parent) return;

    const worktreePath = path.join(devRoot, dirName);

    // Read actual branch name and markdown files in parallel
    const [branch, todos, manualSteps, insights] = await Promise.all([
      readWorktreeBranch(worktreePath, branchHint),
      scanTodoMd(worktreePath),
      scanManualStepsMd(worktreePath),
      scanInsightsMd(worktreePath),
    ]);

    // Only attach if at least one file has data
    if (!todos && !manualSteps && !insights) return;

    const overlay: WorktreeOverlay = {
      branch,
      worktreePath,
      todos,
      manualSteps,
      insights,
    };

    if (!parent.worktrees) parent.worktrees = [];
    parent.worktrees.push(overlay);
  });

  await Promise.all(tasks);
}

/** The dated note archiving appends: "(2026-03-01: why)", "(archived 2026-…", "— done 2026-…". */
const ARCHIVE_NOTE =
  /^\s*[(\u2014\u2013-]\s*(?:(?:archived|completed|done|fixed|obsolete|shipped|superseded)\s+)?\d{4}-\d{2}-\d{2}\b/i;

/**
 * True when `text` is already recorded in the main checkout, as is or with an
 * archive note after it. Any other longer text is a different item.
 */
function isRecorded(text: string, known: string[]): boolean {
  return known.some((k) => k === text || (k.startsWith(text) && ARCHIVE_NOTE.test(k.slice(text.length))));
}

/** Only the worktree's TODO items that the main checkout doesn't have. */
export function todosOnlyInWorktree(
  worktree: TodoInfo | undefined,
  known: string[]
): TodoInfo | undefined {
  const items = (worktree?.items ?? []).filter((i) => !isRecorded(i.text, known));
  if (items.length === 0) return undefined;
  const completed = items.filter((i) => i.completed).length;
  return { total: items.length, completed, pending: items.length - completed, items };
}

const entryKey = (e: ManualStepEntry) => JSON.stringify([e.date, e.featureSlug, e.title]);

/**
 * Only the worktree's manual steps that the main checkout doesn't have. Steps
 * are compared within the same entry, since unrelated entries can share wording.
 */
export function manualStepsOnlyInWorktree(
  worktree: ManualStepsInfo | undefined,
  known: ManualStepEntry[]
): ManualStepsInfo | undefined {
  const recorded = new Map<string, string[]>();
  for (const e of known) {
    recorded.set(entryKey(e), [...(recorded.get(entryKey(e)) ?? []), ...e.steps.map((s) => s.text)]);
  }
  const entries = (worktree?.entries ?? [])
    .map((e) => ({ ...e, steps: e.steps.filter((s) => !isRecorded(s.text, recorded.get(entryKey(e)) ?? [])) }))
    .filter((e) => e.steps.length > 0);
  if (entries.length === 0) return undefined;
  const steps = entries.flatMap((e) => e.steps);
  const completedSteps = steps.filter((s) => s.completed).length;
  return {
    entries,
    totalSteps: steps.length,
    completedSteps,
    pendingSteps: steps.length - completedSteps,
  };
}

/**
 * Attach overlays for worktrees registered with git, wherever they live.
 *
 * A worktree is a full checkout, so its planning files are mostly old copies of
 * the main ones. Showing those would count the same work again, so an overlay
 * holds only what the main checkout is missing, and is skipped if that is
 * nothing. Insights are left out for the same reason.
 */
export async function attachLinkedWorktreeOverlays(projects: ProjectData[]): Promise<void> {
  await Promise.all(
    projects.map(async (project) => {
      const attached = new Set((project.worktrees ?? []).map((w) => path.resolve(w.worktreePath)));
      const worktrees = (await listLinkedWorktrees(project.path)).filter(
        (w) => !attached.has(path.resolve(w.worktreePath))
      );
      if (worktrees.length === 0) return;

      const [todoArchive, stepArchive] = await Promise.all([
        scanTodoArchive(project.path),
        scanManualStepsArchive(project.path),
      ]);
      const knownTodos = [...(project.todos?.items ?? []), ...(todoArchive?.items ?? [])].map((i) => i.text);
      const knownEntries = [...(project.manualSteps?.entries ?? []), ...(stepArchive?.entries ?? [])];

      for (const { worktreePath, branch } of worktrees) {
        const [wtTodos, wtSteps] = await Promise.all([
          scanTodoMd(worktreePath),
          scanManualStepsMd(worktreePath),
        ]);
        const todos = todosOnlyInWorktree(wtTodos, knownTodos);
        const manualSteps = manualStepsOnlyInWorktree(wtSteps, knownEntries);
        if (!todos && !manualSteps) continue;
        (project.worktrees ??= []).push({ branch, worktreePath, todos, manualSteps });
      }
    })
  );
}
