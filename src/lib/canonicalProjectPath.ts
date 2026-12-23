import path from "path";
import { WORKTREE_SEP } from "./scanner/worktreeCheck";
import { isInside } from "./template/pathSafety";
import { getDevRoots, readConfig } from "./config";
import { checkWslRoot, parseWslUncPath, WslUnavailableError } from "./wsl";
import { mainCheckoutOf } from "./gitWorktree";

export interface CanonicalResolution {
  /** Canonical main-tree project directory. */
  canonicalPath: string;
  /**
   * Reserved for Phase 2 (MCP write-bridge provenance) — no consumer yet.
   * True if the input was a worktree checkout that was redirected to its parent.
   */
  wasWorktree: boolean;
  /** Reserved for Phase 2 provenance — branch hint from the worktree dir name. */
  branchHint?: string;
}

/**
 * Resolve any project-ish path to its canonical main-tree project directory.
 *
 * Handles worktree dirs named `{parent}--claude-worktrees-{branchHint}` that sit
 * beside the parent inside a dev root (`canonicalProjectDir` covers the rest). Planning files
 * (TODO/MANUAL_STEPS/INSIGHTS/BOARD) are project-scoped, so every writer must
 * target the parent, never the worktree checkout — otherwise planning fragments
 * into N divergent copies that are invisible until merge.
 *
 * `devRoots` is a safety boundary, not the resolution mechanism: the parent is
 * always the worktree's sibling, but we only redirect a write if that sibling
 * sits inside a known dev root. If it doesn't (misconfiguration, or an input we
 * don't own), we refuse to redirect and treat the input as already canonical —
 * the safe choice, since redirecting to an unverified path could write planning
 * into the wrong place.
 */
export function resolveCanonicalProjectPath(
  cwd: string,
  devRoots: string[],
): CanonicalResolution {
  const dirName = path.basename(cwd);

  // WORKTREE_SEP is lowercase; match case-insensitively (Windows dir casing).
  const sepIndex = dirName.toLowerCase().indexOf(WORKTREE_SEP);
  if (sepIndex === -1) {
    // Not a worktree — return the input verbatim so non-worktree callers see
    // byte-identical behaviour (no surprise absolute-ization of relative paths).
    return { canonicalPath: cwd, wasWorktree: false };
  }

  const parentName = dirName.slice(0, sepIndex);
  const branchHint = dirName.slice(sepIndex + WORKTREE_SEP.length) || undefined;

  // Worktree and its parent project are siblings.
  const sibling = path.join(path.dirname(cwd), parentName);
  const resolvedSibling = path.resolve(sibling);

  const contained = devRoots.some((root) => isInside(resolvedSibling, path.resolve(root)));
  if (!contained) {
    // Refuse to redirect outside a known dev root — treat as canonical.
    return { canonicalPath: cwd, wasWorktree: false };
  }

  // Return the resolved (normalized) sibling — the same value we validated for
  // containment — so the canonical path is stable for path-based file locking.
  return { canonicalPath: resolvedSibling, wasWorktree: true, branchHint };
}

/**
 * Resolve a project-ish cwd to its canonical main-tree project *directory*,
 * reading dev roots from config. Thin impure wrapper over the pure
 * `resolveCanonicalProjectPath` so planning writers have a single choke point
 * instead of repeating the config-read + resolve at every call-site. (The pure
 * function stays config-free for testability.)
 */
export async function canonicalProjectDir(cwd: string): Promise<string> {
  const devRoots = getDevRoots(await readConfig());
  const byName = resolveCanonicalProjectPath(cwd, devRoots);
  const canonical = byName.canonicalPath;
  // Never-wake preflight for every planning writer (board / manual-steps /
  // todo / board-delegation funnel through here before any fs call): writing
  // to a stopped WSL distro's \\wsl.localhost path would auto-start its VM.
  // Throw a typed error the routes map to 503 instead.
  if (parseWslUncPath(canonical)) {
    const check = await checkWslRoot(canonical);
    if (check && !check.ok) throw new WslUnavailableError(check);
  }
  if (byName.wasWorktree) return canonical;

  // A worktree sitting directly in a dev root is scanned and shown as a project
  // of its own. Checkbox clicks send line numbers from its file, so they must
  // land in that file, not at the same line of the main checkout's copy.
  const parentDir = path.resolve(path.dirname(canonical)).toLowerCase();
  if (devRoots.some((root) => path.resolve(root).toLowerCase() === parentDir)) return canonical;

  // Most worktrees don't carry the `--claude-worktrees-` name: Claude Code uses
  // `<project>/.claude/worktrees/`, Codex `~/.codex/worktrees/`. Ask git's own
  // files, with the same dev-root boundary as above.
  const main = await mainCheckoutOf(canonical);
  if (main && devRoots.some((root) => isInside(path.resolve(main), path.resolve(root)))) {
    return path.resolve(main);
  }
  return canonical;
}
