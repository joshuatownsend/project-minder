import { promises as fs } from "fs";
import path from "path";
import { withFileLock, writeFileAtomic } from "./atomicWrite";
import { canonicalProjectDir } from "./canonicalProjectPath";
import { scanManualStepsMd } from "./scanner/manualStepsMd";
import { scanTodoMd } from "./scanner/todoMd";
import type { ManualStepsInfo, TodoInfo } from "./types";
import { archiveFinishedManualSteps, archiveFinishedTodos } from "./planning/archiveFinished";

export type PlanningFileKind = "todos" | "manual-steps";

export interface ArchiveFinishedResult {
  kind: PlanningFileKind;
  /** TODO items, or whole manual-step entries. */
  moved: number;
  titles: string[];
  /** What is left in the active file, once something moved. */
  todos?: TodoInfo;
  manualSteps?: ManualStepsInfo;
}

async function readOrNull(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Local calendar date, matching the dates people write in these files. */
export function localDate(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Move finished work out of a project's active planning file into its archive.
 * With `dryRun`, reports what would move and writes nothing.
 */
export async function archiveFinished(
  projectPath: string,
  kind: PlanningFileKind,
  opts: { dryRun?: boolean; today?: string } = {}
): Promise<ArchiveFinishedResult> {
  const dir = await canonicalProjectDir(projectPath);
  // Literal filenames in the joins so static analysis sees fixed components.
  const activePath =
    kind === "todos" ? path.join(dir, "TODO.md") : path.join(dir, "MANUAL_STEPS.md");
  const archivePath =
    kind === "todos"
      ? path.join(dir, "TODO.archive.md")
      : path.join(dir, "MANUAL_STEPS.archive.md");
  const transform = kind === "todos" ? archiveFinishedTodos : archiveFinishedManualSteps;

  // Always lock the active file first, so two calls can't wait on each other.
  return withFileLock(activePath, () =>
    withFileLock(archivePath, async () => {
      const active = await readOrNull(activePath);
      if (active === null) return { kind, moved: 0, titles: [] };
      const next = transform(active, await readOrNull(archivePath), opts.today ?? localDate());
      const result: ArchiveFinishedResult = { kind, moved: next.moved, titles: next.titles };
      if (next.moved > 0 && !opts.dryRun) {
        // Archive first: a crash in between leaves a duplicate, never a loss.
        await writeFileAtomic(archivePath, next.archive ?? "");
        await writeFileAtomic(activePath, next.active);
        if (kind === "todos") {
          result.todos = (await scanTodoMd(dir)) ?? { total: 0, completed: 0, pending: 0, items: [] };
        } else {
          result.manualSteps = (await scanManualStepsMd(dir)) ?? {
            entries: [],
            totalSteps: 0,
            completedSteps: 0,
            pendingSteps: 0,
          };
        }
      }
      return result;
    })
  );
}
