/**
 * The planning-file rules that Project Minder recommends for every project.
 *
 * One block replaces the older separate TODO and Manual Step sections. The
 * markers let Apply find and upgrade it later, and the format hook only acts in
 * projects that carry them. Client-safe: no Node imports.
 */
export const PLANNING_RULES_VERSION = 3;

export const PLANNING_RULES_START_RE = /<!-- planning-rules:v\d+ start -->/;

/** Any version of the marked block, markers included. */
export const PLANNING_RULES_BLOCK_RE =
  /<!-- planning-rules:v\d+ start -->[\s\S]*?<!-- planning-rules:v\d+ end -->/;

export const PLANNING_RULES_BLOCK = `<!-- planning-rules:v${PLANNING_RULES_VERSION} start -->
## Planning files: TODO.md and MANUAL_STEPS.md

TODO.md is outstanding work. MANUAL_STEPS.md is only for steps that truly need me.

These are working checklists that you maintain. They are not logs. You have
standing permission to add, check off, reword, merge and archive items without
asking. Git and the archive files keep the history.

### Is it really a manual step?
Before you log a step for me, try to do it yourself with a script, a CLI, an API
or MCP tool, or browser control. "I didn't try" is not a reason to log it.

- Log it only when it needs my sign-in, a secret, a payment, a physical action,
  a decision that is mine, or access you don't have.
- If all you need is my approval, ask me in the session. Log it only if I am not
  there to answer.
- Add a \`Why manual:\` line under the step saying what you tried or what stopped you.
- Apply the same test to older steps you come across, and do the ones you can.
- This does not widen what you may do. Production changes, spending, deleting
  data and messaging people still need my go-ahead. Never work around a
  permission prompt or a security control.

### While you work
1. When work finishes an item, check it off and archive it in the same session.
   Never leave a box for me to tick for work you did or can verify.
2. When you change an approach, a setting or a dependency, search both files for
   items it affects. Correct the ones that changed. Archive the ones no longer
   needed.
3. Before planning, read the open items. Suggest any that fit the current work.
4. If I give you a TODO, or you find follow-up work worth doing later, add it.
   Update an existing item rather than adding a near duplicate.

### What counts as done
- You did it, I told you it is done, or you can see it in the code, a merged PR,
  command output or a read-only check of the service.
- If you can't verify it, leave it open and list it in your summary so I can
  answer once. Do not guess, and do not skip it silently.

### Archiving
- TODO: move the item to TODO.archive.md as soon as it is done or obsolete, as
  \`- [x] item (YYYY-MM-DD: what finished it, or why it is obsolete)\`.
- Manual steps: when an entry has no open steps left, move the whole entry to
  MANUAL_STEPS.archive.md with \`> archived YYYY-MM-DD: why\` under its header.
  If only some steps are obsolete, check them off with a short note.
- Archives never contain an open \`- [ ]\` box. Never delete an item outright.

### Format
- Every item is \`- [ ]\` or \`- [x]\`. Details go on indented lines beneath it.
- TODO.md may group items under headings.
- Each manual steps entry looks like this and ends with \`---\`:

\`\`\`
## YYYY-MM-DD HH:MM | feature-slug | Plain title

- [ ] Step, with exact commands, environment names and links
  Why manual: what you tried, or what stopped you

---
\`\`\`

### Worktrees
In a git worktree on my machine, edit these files (and INSIGHTS.md) in the main
checkout. It is the parent of the folder printed by
\`git rev-parse --path-format=absolute --git-common-dir\`. In a cloud session or a
separate clone, edit the copy you have and commit it with your work.

After changing these files, tell me in one or two sentences what you added,
checked off, corrected or archived.
<!-- planning-rules:v${PLANNING_RULES_VERSION} end -->`;
