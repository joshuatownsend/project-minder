# Setup Guide

Configure your projects so your agents maintain the files Project Minder reads.

## What Project Minder Scans

Project Minder looks for three files in each project root:

- **TODO.md** — task checklist (pending/completed counts shown on cards)
- **MANUAL_STEPS.md** — steps that truly need you (tracked cross-project in the Steps dashboard)
- **INSIGHTS.md** — auto-generated from Claude session logs (no setup needed)

## Apply to a Project

The **Apply to a Project** panel at the bottom of the Setup page makes these changes for you. Pick a project and what to apply, click **Preview changes**, then **Apply**.

- **Planning rules** go in the project's `AGENTS.md`, and `CLAUDE.md` imports it. If the project only has a `CLAUDE.md`, its contents move to `AGENTS.md`.
- Older TODO and Manual Step Logging sections are replaced, not added to. The preview lists what will be removed.
- If `AGENTS.md` and `CLAUDE.md` say different things, neither is changed. The preview lists the lines to merge first.
- **Format check** is installed once, in your user Claude settings. It also turns off the older per-project hooks in the project you picked, unless that project is inside WSL or doesn't have the new rules yet (the check ignores projects without them). Claude in WSL reads its own settings, so install the check there by hand (see below).
- Running it again changes nothing if the project is up to date. Changed files are backed up as `.minder-bak`.

To keep a project out of this, add its folder name to `setupExcluded` in `.minder.json`. Apply then refuses to touch it.

## Step 1: Planning Rules (required)

One block covers `TODO.md` and `MANUAL_STEPS.md`. Put it in `AGENTS.md` and add a line that says `@AGENTS.md` to `CLAUDE.md`, so Claude, Codex and cloud sessions all read the same rules.

The rules tell agents to:

- check off, correct and archive items as they work, without asking
- update items that a new approach has made wrong or unnecessary
- try a step themselves before logging it as manual, and say what stopped them
- list anything they can't confirm is done, instead of guessing

Earlier versions of these rules called `MANUAL_STEPS.md` append only, which stopped agents from checking off finished work. Remove that wording if you still have it.

## Step 2: Format Check (optional)

A Claude Code hook that rejects an edit if it adds a malformed item to a planning file or its archive.

- It acts only in projects that have the Step 1 rules.
- It ignores problems that were already in the file, so old mistakes never block a check-off.
- It never approves an edit, so your normal permission prompts still appear. The older hooks skipped them.

To install it by hand, copy `planning-files-check.mjs` from the Setup page to `~/.claude/hooks/`, then merge the settings snippet into `~/.claude/settings.json`.

For Codex, commit hooks or CI, run the same script in the project folder. It exits with an error if it finds a problem:

```
node ~/.claude/hooks/planning-files-check.mjs --check
```

## Format Reference

### TODO.md

```
- [ ] Pending task
- [x] Completed task
# Optional heading for grouping
```

The scanner only reads checkbox lines — headings and prose are ignored.

### MANUAL_STEPS.md

```
## 2026-04-16 14:30 | feature-slug | Description

- [ ] Step one
  Detail or command beneath the step
- [ ] Step two

---
```

Key rules:
- Header must match `## YYYY-MM-DD HH:MM | slug | title`, with no brackets
- All list items must use `- [ ]` or `- [x]` checkbox syntax
- Each entry must end with `---`

`MANUAL_STEPS.md` and `TODO.md` are **living checklists** — completed or obsolete items are moved into companion `MANUAL_STEPS.archive.md` / `TODO.archive.md` files (committed too, but ignored by the scanners) rather than deleted, so the active files show only outstanding work.

To clear out finished work yourself, use **Archive finished** on a project's TODOs or Manual Steps tab.
