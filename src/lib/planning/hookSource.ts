/**
 * Source of the planning-file format check, installed as a standalone script.
 *
 * It is one file with two uses: a Claude Code PreToolUse hook (JSON on stdin)
 * and a command-line check for commit hooks and CI (`--check [files]`). It has
 * no dependencies and no backticks, so it can live in this String.raw template
 * and be shown on the Setup page as is. Client-safe: no Node imports here.
 */
export const PLANNING_HOOK_FILENAME = "planning-files-check.mjs";

export const PLANNING_HOOK_SOURCE = String.raw`#!/usr/bin/env node
/**
 * Format check for TODO.md, MANUAL_STEPS.md and their archives.
 * Installed by Project Minder.
 *
 * As a Claude Code PreToolUse hook (matcher "Write|Edit"):
 *   - Acts only where AGENTS.md or CLAUDE.md beside the file carries the
 *     planning-rules marker, so other projects are left alone.
 *   - Rejects only problems the edit introduces, never old ones.
 *   - Stays silent otherwise. An "approve" answer would skip the user's
 *     permission prompt, so this script never sends one.
 *
 * As a command: node planning-files-check.mjs --check [files...]
 *   Checks whole files (default: all four in the current folder), prints every
 *   problem and exits 1 if there are any.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const FILES = {
  'todo.md': { kind: 'todo', archive: false },
  'todo.archive.md': { kind: 'todo', archive: true },
  'manual_steps.md': { kind: 'manual', archive: false },
  'manual_steps.archive.md': { kind: 'manual', archive: true },
};
const DEFAULT_FILES = ['TODO.md', 'TODO.archive.md', 'MANUAL_STEPS.md', 'MANUAL_STEPS.archive.md'];

const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s/;
const CHECKBOX_ITEM = /^- \[[ xX]\] \S/;
const OPEN_BOX = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]/;
const ANY_BOX = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]/;
const ENTRY_HEADER = /^## \d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})? \| [^|]*[^|\s][^|]* \| \S/;
const DATED = /^## \[?\d/;
const ARCHIVED_NOTE = /^> archived \d{4}-\d{2}-\d{2}(?::| [-\u2013\u2014]) ?\S/i;

function classify(filePath) {
  const name = String(filePath || '').replace(/\\/g, '/').split('/').pop().toLowerCase();
  return FILES[name] || null;
}

/** Problems as { line, key, text }. The key has no line number, so it survives edits elsewhere. */
function findProblems(content, target) {
  const lines = String(content).replace(/^\uFEFF/, '').split(/\r?\n/);
  const problems = [];
  const add = (i, rule, text) =>
    problems.push({ line: i + 1, key: rule + '|' + lines[i].trim(), text: text + ': "' + lines[i].trim().slice(0, 70) + '"' });

  let fence = null;
  let entry = null;
  let lastHeading = null;

  const closeEntry = () => {
    if (!entry) return;
    if (entry.last !== '---') add(entry.at, 'separator', 'Entry must end with a "---" line');
    if (target.archive && !entry.noted) {
      add(entry.at, 'note', 'Archived entry needs "> archived YYYY-MM-DD: why" under its header');
    }
    entry = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const mark = line.match(/^\s*(~~~+|\x60{3,})/);
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && line.trim() === mark[1]) fence = null;
      if (entry && line.trim()) entry.last = line.trim();
      continue;
    }
    if (mark) {
      fence = mark[1];
      if (entry) entry.last = line.trim();
      continue;
    }

    if (LIST_ITEM.test(line) && !CHECKBOX_ITEM.test(line)) {
      add(i, 'checkbox', 'Items must start with "- [ ] " or "- [x] "');
    }
    if (target.archive && OPEN_BOX.test(line)) {
      add(i, 'open', 'Archives hold no open items. Check it off with a note, or keep it in the active file');
    }

    if (target.kind === 'manual') {
      if (/^##? /.test(line)) {
        closeEntry();
        lastHeading = { at: i, dated: DATED.test(line), flagged: false };
        if (lastHeading.dated) {
          entry = { at: i, last: line.trim(), noted: false };
          if (!ENTRY_HEADER.test(line)) {
            add(i, 'header', 'Header must look like "## 2026-03-17 14:32 | slug | Title", with no brackets');
          }
        }
        continue;
      }
      if (!target.archive && ANY_BOX.test(line) && !(lastHeading && lastHeading.dated)) {
        if (!lastHeading) {
          add(i, 'orphan', 'Step has no dated entry header above it');
        } else if (!lastHeading.flagged) {
          lastHeading.flagged = true;
          add(lastHeading.at, 'undated', 'Steps need a dated header like "## 2026-03-17 14:32 | slug | Title"');
        }
      }
      if (entry && line.trim()) {
        // Anything after the closing "---" that is not a step is loose text, not part of the entry.
        if (entry.last !== '---' || ANY_BOX.test(line)) entry.last = line.trim();
        if (ARCHIVED_NOTE.test(line.trim())) entry.noted = true;
      }
    } else if (target.archive && LIST_ITEM.test(line)) {
      let end = i + 1;
      while (end < lines.length && (/^\s+\S/.test(lines[end]) || (!lines[end].trim() && /^\s+\S/.test(lines[end + 1] || '')))) end++;
      if (!lines.slice(i, end).some((l) => /\d{4}-\d{2}-\d{2}/.test(l))) {
        add(i, 'date', 'Archived item needs a date and a reason, like "(2026-03-17: shipped in PR 12)"');
      }
    }
  }
  closeEntry();
  return problems;
}

/** Problems in "after" that were not already in "before". */
function introduced(before, after) {
  const seen = new Map();
  for (const p of before) seen.set(p.key, (seen.get(p.key) || 0) + 1);
  return after.filter((p) => {
    const n = seen.get(p.key) || 0;
    if (n > 0) seen.set(p.key, n - 1);
    return n === 0;
  });
}

function hasPlanningRules(dir) {
  return ['AGENTS.md', 'CLAUDE.md'].some((name) => {
    try {
      return /<!-- planning-rules:v\d+ start -->/.test(readFileSync(path.join(dir, name), 'utf8'));
    } catch {
      return false;
    }
  });
}

function runHook() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const args = input.tool_input || {};
  const target = classify(args.file_path);
  if (!target) return;
  const filePath = path.resolve(input.cwd || '.', args.file_path);
  if (!hasPlanningRules(path.dirname(filePath))) return;

  const lf = (s) => String(s == null ? '' : s).replace(/\r\n/g, '\n');
  const before = existsSync(filePath) ? lf(readFileSync(filePath, 'utf8')) : '';
  let after;
  if (input.tool_name === 'Write') {
    after = lf(args.content);
  } else if (input.tool_name === 'Edit') {
    const from = lf(args.old_string);
    const to = lf(args.new_string);
    // If the edit can't be reconstructed, the tool will report that itself.
    if (from ? !before.includes(from) : before !== '') return;
    if (!from) after = to;
    else after = args.replace_all ? before.split(from).join(to) : before.replace(from, () => to);
  } else {
    return;
  }

  const problems = introduced(findProblems(before, target), findProblems(after, target));
  if (problems.length === 0) return;
  const shown = problems.slice(0, 10).map((p) => 'Line ' + p.line + ': ' + p.text);
  if (problems.length > 10) shown.push('...and ' + (problems.length - 10) + ' more');
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        path.basename(filePath) + ' format problems in this edit (nothing was written):\n' + shown.join('\n'),
    },
  }));
}

function runCheck(files) {
  let count = 0;
  for (const file of files.length ? files : DEFAULT_FILES) {
    const target = classify(file);
    if (!target || !existsSync(file)) continue;
    for (const p of findProblems(readFileSync(file, 'utf8'), target)) {
      count++;
      console.error(file + ':' + p.line + ' ' + p.text);
    }
  }
  if (count > 0) {
    console.error(count + ' planning file problem' + (count === 1 ? '' : 's') + ' found.');
    process.exitCode = 1;
  }
}

if (process.argv[2] === '--check') {
  runCheck(process.argv.slice(3));
} else {
  try {
    runHook();
  } catch {
    // A broken check must never get in the way of an edit.
  }
}
`;
