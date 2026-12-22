import { promises as fs } from "fs";
import path from "path";

/**
 * Find git worktrees by reading git's own files, so it works wherever a tool
 * puts them (`<project>/.claude/worktrees/x`, `~/.codex/worktrees/id/x`, …) and
 * without spawning git.
 */

/** The main checkout that `dir` is a linked worktree of, or null if it isn't one. */
export async function mainCheckoutOf(dir: string): Promise<string | null> {
  try {
    // In a linked worktree `.git` is a file; in a normal checkout it is a
    // directory, and this read fails.
    const gitFile = await fs.readFile(path.join(dir, ".git"), "utf-8");
    const gitdir = gitFile.match(/^gitdir:\s*(.+?)\s*$/m)?.[1];
    if (!gitdir) return null;
    const absGitdir = path.resolve(dir, gitdir);
    // Submodules also use a `.git` file, but have no `commondir`.
    const common = (await fs.readFile(path.join(absGitdir, "commondir"), "utf-8")).trim();
    const commonDir = path.resolve(absGitdir, common);
    return path.basename(commonDir).toLowerCase() === ".git" ? path.dirname(commonDir) : null;
  } catch {
    return null;
  }
}

export interface LinkedWorktree {
  worktreePath: string;
  branch: string;
}

/** Linked worktrees registered in `projectPath`'s repo whose folder still exists. */
export async function listLinkedWorktrees(projectPath: string): Promise<LinkedWorktree[]> {
  const registry = path.join(projectPath, ".git", "worktrees");
  let names: string[];
  try {
    names = await fs.readdir(registry);
  } catch {
    return [];
  }
  const found = await Promise.all(
    names.map(async (name): Promise<LinkedWorktree | null> => {
      try {
        const [gitdir, head] = await Promise.all([
          fs.readFile(path.join(registry, name, "gitdir"), "utf-8"),
          fs.readFile(path.join(registry, name, "HEAD"), "utf-8"),
        ]);
        // `gitdir` names the worktree's own `.git` file.
        const gitFile = path.resolve(path.join(registry, name), gitdir.trim());
        await fs.access(gitFile);
        const branch = head.trim().match(/^ref:\s*refs\/heads\/(.+)$/)?.[1];
        return { worktreePath: path.dirname(gitFile), branch: branch ?? name };
      } catch {
        return null; // pruned or half-removed
      }
    })
  );
  return found.filter((w): w is LinkedWorktree => w !== null);
}
