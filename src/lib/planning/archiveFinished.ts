/**
 * Move finished work out of TODO.md / MANUAL_STEPS.md and into the archives.
 * Pure text in, text out; the file handling lives in `planningArchiver.ts`.
 */
import { dropLines, fencedLines, splitText } from "./markdownLines";

export interface ArchiveTextResult {
  active: string;
  /** Unchanged input (possibly null) when nothing moved. */
  archive: string | null;
  /** Items (TODO) or entries (manual steps) moved. */
  moved: number;
  /** First line of each thing moved, for a preview. */
  titles: string[];
}

const DONE = /^- \[x\]\s+(.*)/i;
const OPEN_BOX = /^\s*[-*+]\s+\[ \]/;
const ANY_BOX = /^\s*[-*+]\s+\[[ x]\]/i;
const DATE = /\d{4}-\d{2}-\d{2}/;
const HEADING = /^(#{1,6})\s+(.*)$/;
/** Lines that start a new block, so can't be a lazy continuation of a list item. */
const BLOCK_START = /^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|<|-{3,}\s*$|\*{3,}\s*$|\|)/;

function joinArchive(existing: string | null, title: string, body: string[], activeEol: string): string {
  if (existing === null || !existing.trim()) {
    return [title, "", ...body, ""].join(activeEol);
  }
  const { lines, eol } = splitText(existing);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return [...lines, "", ...body, ""].join(eol);
}

/** Exclusive end of the list item that starts at `start` (an unindented line). */
function itemEnd(lines: string[], fenced: boolean[], start: number): number {
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (/^\s+\S/.test(line)) {
      end++;
    } else if (!line.trim()) {
      // A gap belongs to the item only if indented content follows it.
      let next = end;
      while (next < lines.length && !lines[next].trim()) next++;
      if (next < lines.length && /^\s+\S/.test(lines[next])) end = next;
      else break;
    } else if (fenced[end] && fenced[end - 1]) {
      end++; // unindented code inside an indented fence
    } else if (lines[end - 1].trim() && !fenced[end] && !BLOCK_START.test(line)) {
      end++; // lazy continuation
    } else {
      break;
    }
  }
  return end;
}

/**
 * Move finished top-level items (with everything indented beneath them) to the
 * archive. A finished item that still has an open box beneath it stays, as does
 * a finished sub-item whose parent is open.
 */
export function archiveFinishedTodos(
  active: string,
  archive: string | null,
  today: string
): ArchiveTextResult {
  const { lines, eol } = splitText(active);
  const fenced = fencedLines(lines);
  const drop = new Set<number>();
  const titles: string[] = [];
  const groups: { heading: string; body: string[] }[] = [];
  /** Heading path at the current line, and which headings lost an item. */
  let path: { level: number; text: string; at: number }[] = [];
  const thinned = new Set<number>();

  for (let i = 0; i < lines.length; i++) {
    if (fenced[i]) continue;
    const heading = lines[i].match(HEADING);
    if (heading) {
      const level = heading[1].length;
      path = [...path.filter((h) => h.level < level), { level, text: heading[2].trim(), at: i }];
      continue;
    }
    const done = lines[i].match(DONE);
    if (!done) continue;
    const end = itemEnd(lines, fenced, i);
    const block = lines.slice(i, end);
    const hasOpenChild = block.some((l, k) => !fenced[i + k] && OPEN_BOX.test(l));
    if (!hasOpenChild) {
      for (let k = i; k < end; k++) drop.add(k);
      titles.push(done[1].trim());
      const moved = [...block];
      if (!moved.some((l) => DATE.test(l))) {
        moved[0] = `${moved[0].trimEnd()} (archived ${today}: checked off earlier, finish date not recorded)`;
      }
      const label = path.filter((h) => h.level > 1).map((h) => h.text).join(" > ");
      const last = groups[groups.length - 1];
      if (last && last.heading === label) last.body.push(...moved);
      else groups.push({ heading: label, body: moved });
      for (const h of path) if (h.level > 1) thinned.add(h.at);
    }
    i = end - 1;
  }

  if (titles.length === 0) return { active, archive, moved: 0, titles };

  // A heading that only introduced finished items goes too. Deepest first, so a
  // parent left with nothing but emptied children is also removed.
  for (const at of [...thinned].sort((a, b) => b - a)) {
    const level = lines[at].match(HEADING)![1].length;
    let empty = true;
    for (let k = at + 1; k < lines.length; k++) {
      if (drop.has(k) || !lines[k].trim()) continue;
      const next = !fenced[k] && lines[k].match(HEADING);
      if (!next || next[1].length > level) empty = false;
      break;
    }
    if (empty) drop.add(at);
  }

  const body = [`## Moved from TODO.md on ${today}`, ""];
  for (const g of groups) {
    if (g.heading) body.push(`### ${g.heading}`, "");
    body.push(...g.body, "");
  }
  body.pop();

  return {
    active: dropLines(lines, drop).join(eol),
    archive: joinArchive(archive, "# TODO archive", body, eol),
    moved: titles.length,
    titles,
  };
}

/** Move manual-step entries with no open steps left, each with an archive note. */
export function archiveFinishedManualSteps(
  active: string,
  archive: string | null,
  today: string
): ArchiveTextResult {
  const { lines, eol } = splitText(active);
  const fenced = fencedLines(lines);
  const starts: number[] = [];
  lines.forEach((l, i) => {
    if (!fenced[i] && /^##? /.test(l)) starts.push(i);
  });

  const drop = new Set<number>();
  const titles: string[] = [];
  const body: string[] = [];

  starts.forEach((start, n) => {
    if (!lines[start].startsWith("## ")) return;
    const limit = starts[n + 1] ?? lines.length;
    const isBox = (k: number) => !fenced[k] && ANY_BOX.test(lines[k]);
    // The entry ends at its last "---"; loose text after that stays put, unless
    // steps were added below the line, which makes it all one entry.
    let end = limit;
    for (let k = limit - 1; k > start; k--) {
      if (isBox(k)) break;
      if (!fenced[k] && lines[k].trim() === "---") {
        end = k + 1;
        break;
      }
    }
    let steps = 0;
    for (let k = start + 1; k < limit; k++) {
      if (!isBox(k)) continue;
      if (OPEN_BOX.test(lines[k])) return;
      steps++;
    }
    if (steps === 0) return;

    const entry = lines.slice(start + 1, end);
    while (entry.length && !entry[entry.length - 1].trim()) entry.pop();
    if (entry[entry.length - 1]?.trim() !== "---") entry.push("", "---");
    const noted = entry.some((l) => /^> archived /i.test(l));
    if (body.length) body.push("");
    body.push(lines[start]);
    if (!noted) body.push("", `> archived ${today}: every step was already checked off`);
    if (entry[0]?.trim()) body.push("");
    body.push(...entry);
    titles.push(lines[start].slice(3).trim());
    for (let k = start; k < end; k++) drop.add(k);
  });

  if (titles.length === 0) return { active, archive, moved: 0, titles };
  return {
    active: dropLines(lines, drop).join(eol),
    archive: joinArchive(archive, "# Manual steps archive", body, eol),
    moved: titles.length,
    titles,
  };
}
