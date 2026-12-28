import { promises as fs } from "fs";
import type { SessionEvent } from "@/lib/types/session";
import { SessionEventCollector } from "@/lib/sessions/sessionEvents";
import { resolveSessionJsonl, type ResolveSessionOptions } from "@/lib/usage/sessionPath";

/** Same ceiling as the indexer and the file-parse scanner. */
const MAX_SESSION_FILE_SIZE = 50 * 1024 * 1024;

const MARKERS = ["scheduled_task_fire", "model_refusal_fallback", "continued-in", "frame-link"].map(
  (name) => Buffer.from(`"${name}"`)
);
const NEWLINE = 0x0a;

/**
 * The lines that mention a marker, in file order. Searching the raw bytes means
 * a transcript of tens of MB is never decoded or split just to find a handful
 * of records.
 *
 * A match only means "worth parsing": conversation that quotes one of these
 * strings matches too, and the collector rejects it on the record's own `type`.
 */
function candidateLines(file: Buffer): string[] {
  const spans = new Map<number, number>();
  for (const marker of MARKERS) {
    let hit = file.indexOf(marker);
    while (hit !== -1) {
      const start = file.lastIndexOf(NEWLINE, hit) + 1;
      const newline = file.indexOf(NEWLINE, hit);
      const end = newline === -1 ? file.length : newline;
      spans.set(start, end);
      hit = file.indexOf(marker, end);
    }
  }
  return [...spans].sort((a, b) => a[0] - b[0]).map(([start, end]) => file.toString("utf-8", start, end));
}

/**
 * Read a session's events from its transcript when the session is opened.
 *
 * They are not in the index on purpose. They are rare, only this view shows
 * them, and adding them would make every install re-index every session.
 *
 * Path resolution goes through `resolveSessionJsonl` even when the caller has
 * the indexed path, because that is what keeps us from touching a file inside a
 * stopped WSL distro. Best-effort: any failure means no events, never an error
 * on the session page.
 */
export async function readSessionEvents(
  sessionId: string,
  options: ResolveSessionOptions = {}
): Promise<SessionEvent[]> {
  try {
    const resolved = await resolveSessionJsonl(sessionId, options);
    if (!resolved) return [];
    if ((await fs.stat(resolved.filePath)).size > MAX_SESSION_FILE_SIZE) return [];

    const collector = new SessionEventCollector();
    for (const line of candidateLines(await fs.readFile(resolved.filePath))) {
      try {
        collector.add(JSON.parse(line));
      } catch {
        // A half-written last line in a live session.
      }
    }
    return await Promise.all(collector.result().map((e) => dropMissingTarget(e, options)));
  } catch {
    return [];
  }
}

/** A continuation can be on another machine. Without a transcript here, a link would 404. */
async function dropMissingTarget(
  event: SessionEvent,
  options: ResolveSessionOptions
): Promise<SessionEvent> {
  if (event.kind !== "continued" || !event.sessionId) return event;
  const target = await resolveSessionJsonl(event.sessionId, options).catch(() => null);
  if (target) return event;
  const { sessionId: _missing, ...rest } = event;
  return rest;
}
