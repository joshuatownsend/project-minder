/** Small line-level helpers shared by the planning-file modules. Pure. */

export interface SplitText {
  lines: string[];
  eol: "\n" | "\r\n";
}

export function splitText(text: string): SplitText {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const all = (text.match(/\n/g) ?? []).length;
  return { lines: text.split(/\r?\n/), eol: crlf > all / 2 ? "\r\n" : "\n" };
}

/** For each line, whether it is inside (or delimits) a fenced code block. */
export function fencedLines(lines: string[]): boolean[] {
  const out: boolean[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const mark = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (fence) {
      out.push(true);
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) {
        fence = null;
      }
    } else {
      out.push(mark !== undefined);
      if (mark) fence = mark;
    }
  }
  return out;
}

/** Remove the given line indexes without leaving a double gap where they were. */
export function dropLines(lines: string[], drop: Set<number>): string[] {
  const out: string[] = [];
  let justDropped = false;
  for (let i = 0; i < lines.length; i++) {
    if (drop.has(i)) {
      justDropped = true;
      continue;
    }
    if (justDropped && !lines[i].trim() && (out.length === 0 || !out[out.length - 1].trim())) {
      continue;
    }
    justDropped = false;
    out.push(lines[i]);
  }
  return out;
}
