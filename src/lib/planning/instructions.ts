/**
 * Work out how a project's CLAUDE.md and AGENTS.md should look once the current
 * planning rules are applied. Pure; `setupApply.ts` does the reading and writing.
 *
 * AGENTS.md holds the shared instructions and CLAUDE.md imports it, so Claude,
 * Codex and cloud sessions all read one copy.
 */
import { dropLines, fencedLines, splitText } from "./markdownLines";
import { PLANNING_RULES_BLOCK } from "./rulesBlock";

export type InstructionsLayout =
  | "none" // neither file exists
  | "claude-only"
  | "agents-only"
  | "imports" // CLAUDE.md already imports AGENTS.md
  | "copy" // AGENTS.md only repeats CLAUDE.md
  | "diverged"; // both have content of their own: needs a person

export interface InstructionsPlan {
  layout: InstructionsLayout;
  /** New contents, or null to leave the file alone. */
  agents: string | null;
  claude: string | null;
  /** Old planning sections taken out, for the preview. */
  removed: string[];
  /** For "diverged": lines that appear only in AGENTS.md. */
  onlyInAgents: string[];
}

const START = /^<!-- planning-rules:v\d+ start -->/;
const END = /<!-- planning-rules:v\d+ end -->/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const NUMBERING = /^\d+(?:\.\d+)*[.)]?\s+/;
const LEGACY_TITLE = /^(?:TODO(?: policy| list| rules)?|manual steps? logging(?: \(add this block to your \w+\.md\))?)$/i;
const LEGACY_SUBTITLE = /^(?:format|rules|example entry|manual steps? logging)$/i;
const IMPORT = /^@(?:\.\/)?AGENTS\.md\s*$/;

const titleOf = (line: string) => line.match(HEADING)?.[2].replace(NUMBERING, "").trim();
const levelOf = (line: string) => line.match(HEADING)?.[1].length ?? 0;

/**
 * Take out the marked block and any older TODO / Manual Step sections, and
 * report where the first of them was. A section ends at the first heading that
 * isn't one of the old template's own sub-headings nested inside it.
 */
export function stripPlanningSections(text: string): {
  lines: string[];
  eol: string;
  removed: string[];
  insertAt: number | null;
} {
  const { lines, eol } = splitText(text);
  const fenced = fencedLines(lines);
  const drop = new Set<number>();
  const removed: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (!fenced[i] && START.test(lines[i])) {
      let end = i + 1;
      while (end < lines.length && (fenced[end] || !(START.test(lines[end]) || END.test(lines[end])))) end++;
      // Unclosed, or another block starts first: don't guess where this one ends.
      if (end === lines.length || !END.test(lines[end])) continue;
      removed.push(lines.slice(i, end + 1).join("\n"));
      for (let k = i; k <= end; k++) drop.add(k);
      i = end;
      continue;
    }
    const title = fenced[i] ? undefined : titleOf(lines[i]);
    if (!title || !LEGACY_TITLE.test(title)) continue;

    let end = i + 1;
    while (end < lines.length) {
      const next = fenced[end] ? undefined : titleOf(lines[end]);
      if (next !== undefined && (levelOf(lines[end]) <= levelOf(lines[i]) || !LEGACY_SUBTITLE.test(next))) break;
      if (!fenced[end] && /^<!-- /.test(lines[end])) break;
      end++;
    }
    // Leave a rule or gap that separates this section from the next one.
    while (end > i + 1 && (!lines[end - 1].trim() || lines[end - 1].trim() === "---")) end--;
    removed.push(lines.slice(i, end).join("\n"));
    for (let k = i; k < end; k++) drop.add(k);
    i = end - 1;
  }

  if (drop.size === 0) return { lines, eol, removed, insertAt: null };
  const first = Math.min(...drop);
  // Mark the spot so it survives the blank-line tidying.
  const MARK = "\u0000planning\u0000";
  const kept = dropLines(
    lines.map((l, i) => (i === first ? MARK : l)),
    new Set([...drop].filter((i) => i !== first))
  );
  const insertAt = kept.indexOf(MARK);
  kept.splice(insertAt, 1);
  // Close the gap the section left behind.
  while (insertAt < kept.length - 1 && !kept[insertAt].trim() && (insertAt === 0 || !kept[insertAt - 1].trim())) {
    kept.splice(insertAt, 1);
  }
  return { lines: kept, eol, removed, insertAt };
}

/** The file with old planning sections replaced by the current block. */
export function withPlanningRules(text: string): { text: string; removed: string[] } {
  const { lines, eol, removed, insertAt } = stripPlanningSections(text);
  if (removed.length === 1 && removed[0] === PLANNING_RULES_BLOCK) return { text, removed: [] };

  const block = PLANNING_RULES_BLOCK.split("\n");
  if (insertAt === null) {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return { text: [...lines, ...(lines.length ? [""] : []), ...block, ""].join(eol), removed };
  }
  const before = lines.slice(0, insertAt);
  const after = lines.slice(insertAt);
  while (before.length && !before[before.length - 1].trim()) before.pop();
  while (after.length && !after[0].trim()) after.shift();
  return {
    text: [
      ...before,
      ...(before.length ? [""] : []),
      ...block,
      "",
      ...after,
    ].join(eol),
    removed,
  };
}

function withoutPlanningRules(text: string): { text: string; removed: string[] } {
  const { lines, eol, removed } = stripPlanningSections(text);
  return removed.length ? { text: lines.join(eol), removed } : { text, removed };
}

/** Codex's importer rewrites "Claude" as "Codex", so compare with both neutralized. */
const neutral = (line: string) =>
  line.trimEnd().replace(/claude code|claude|codex/gi, "x").replace(/agents\.md|x\.md/gi, "x.md");

/** Each line with the headings above it: the same line under another heading is a different rule. */
function linesInContext(text: string): { line: string; key: string }[] {
  const { lines } = stripPlanningSections(text);
  const fenced = fencedLines(lines);
  const headings: string[] = [];
  const out: { line: string; key: string }[] = [];
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const level = fenced[i] ? 0 : (/^(#{1,6})\s/.exec(line)?.[1].length ?? 0);
    if (level) headings.length = Math.min(headings.length, level - 1);
    out.push({ line, key: [...headings, neutral(line)].join("\n") });
    if (level) headings[level - 1] = neutral(line);
  });
  return out;
}

/** Lines of `a` that `b` doesn't have in the same section and order. */
function linesOnlyIn(a: string, b: string): string[] {
  const other = linesInContext(b).map((l) => l.key);
  let from = 0;
  return linesInContext(a)
    .filter(({ key }) => {
      const at = other.indexOf(key, from);
      if (at === -1) return true;
      from = at + 1;
      return false;
    })
    .map((l) => l.line);
}

export function planInstructions(claude: string | null, agents: string | null): InstructionsPlan {
  const base = { removed: [] as string[], onlyInAgents: [] as string[] };
  const hasClaude = claude !== null && claude.trim() !== "";
  const hasAgents = agents !== null && agents.trim() !== "";

  /** CLAUDE.md's content becomes the shared file. */
  const promote = (layout: InstructionsLayout, source: string): InstructionsPlan => {
    const { text, removed } = withPlanningRules(source);
    const eol = splitText(source).eol;
    return {
      ...base,
      layout,
      agents: text.replace(/^(\uFEFF?# )CLAUDE\.md(?=\s*\n)/, "$1AGENTS.md"),
      claude: `@AGENTS.md${eol}`,
      removed,
    };
  };

  if (!hasClaude && !hasAgents) {
    return { ...base, layout: "none", agents: `# AGENTS.md\n\n${PLANNING_RULES_BLOCK}\n`, claude: "@AGENTS.md\n" };
  }
  if (!hasAgents) return promote("claude-only", claude!);

  if (!hasClaude) {
    const next = withPlanningRules(agents!);
    return { ...base, layout: "agents-only", agents: next.text, claude: "@AGENTS.md\n", removed: next.removed };
  }

  const { lines } = splitText(claude!);
  const fenced = fencedLines(lines);
  if (lines.some((l, i) => !fenced[i] && IMPORT.test(l))) {
    const nextAgents = withPlanningRules(agents!);
    const nextClaude = withoutPlanningRules(claude!);
    return {
      ...base,
      layout: "imports",
      agents: nextAgents.text === agents ? null : nextAgents.text,
      claude: nextClaude.text === claude ? null : nextClaude.text,
      removed: [...nextAgents.removed, ...nextClaude.removed],
    };
  }

  const onlyInAgents = linesOnlyIn(agents!, claude!);
  if (onlyInAgents.length === 0) return promote("copy", claude!);
  return { ...base, layout: "diverged", agents: null, claude: null, onlyInAgents };
}
