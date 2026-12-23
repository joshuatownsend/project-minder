/**
 * Copy-paste content blocks for the Setup Guide page.
 * Extracted to keep SetupGuide.tsx focused on layout.
 */

/**
 * Recommended git treatment for the three project-level markdown files
 * Project Minder writes. Surfaced on the Setup page so users have a
 * single canonical answer to "should I commit these?"
 */
export const TRACKED_FILES = [
  {
    name: "TODO.md",
    treatment: "Commit",
    reason:
      "Durable, living backlog of intent — survives sessions, reviewed in PRs, syncs across machines. Keep it lean: completed or obsolete items move to `TODO.archive.md` (also committed), not deleted.",
  },
  {
    name: "INSIGHTS.md",
    treatment: "Commit",
    reason:
      "Codebase knowledge captured by Claude across sessions. Travels with the repo so every contributor benefits.",
  },
  {
    name: "MANUAL_STEPS.md",
    treatment: "Commit",
    reason:
      "Living checklist of manual steps the developer still needs to perform (Clerk setup, DNS changes, etc.). Keep it current — check off or prune done work; fully-completed entries move to `MANUAL_STEPS.archive.md` (also committed) so the active list shows only what's outstanding. On solo projects it's how you preserve setup state across machines; on teams it's how the next person sees what's pending.",
  },
] as const;

export const TRACKED_FILES_NOTE = `These are plain markdown — diffable, mergeable, and reviewable in pull requests. The biggest risk is **stashing** them mid-work: \`git stash pop\` can silently leave the stash in place on conflict, and a later \`git stash drop\` will permanently delete the changes. Commit them rather than stashing — and prefer committing them *with* the feature work they came from, since \`INSIGHTS.md\` in particular records how that change came to look the way it does, which is worth having in the same PR a reviewer is reading. A small \`chore:\` commit is the fallback when there's no related PR to attach them to. Completed work moves into companion \`*.archive.md\` files (e.g. \`TODO.archive.md\`, \`MANUAL_STEPS.archive.md\`) rather than being deleted — commit those too; Project Minder ignores them, so your active counts stay clean.

For team projects, MANUAL_STEPS.md can occasionally surface machine-specific paths that one developer wrote but another shouldn't follow. The instructions above guard against that, but it's worth a brief skim during PR review.`;

export const TRACKED_FILES_NOTE_PARAGRAPHS = TRACKED_FILES_NOTE.split("\n\n");

export { PLANNING_RULES_BLOCK } from "./planning/rulesBlock";
export { PLANNING_HOOK_FILENAME, PLANNING_HOOK_SOURCE } from "./planning/hookSource";

/** Goes in ~/.claude/settings.json. `$HOME` works in both shells Claude Code uses for hooks. */
export const HOOKS_SETTINGS_SNIPPET = `{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          {
            "type": "command",
            "command": "node \\"$HOME/.claude/hooks/planning-files-check.mjs\\""
          }
        ]
      }
    ]
  }
}`;
