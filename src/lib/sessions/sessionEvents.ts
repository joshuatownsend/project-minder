import type { SessionEvent, TimelineEvent } from "@/lib/types/session";
import { isValidSessionId } from "@/lib/sessionId";

/**
 * Session events: things that happened TO a session rather than in it. Claude
 * Code records them as their own transcript lines, beside the turns.
 *
 * They are a separate list, not extra `TimelineEvent`s, because the timeline is
 * read by position (retry spans, the replay scrubber) and as conversation text
 * (titles, distillation). `mergeSessionEvents` interleaves them for display.
 *
 * Pure and client-safe. The file reader is `scanner/sessionEventReader.ts`.
 */

/** A scheduled prompt can be pages long; the timeline needs the gist. */
const MAX_DETAIL_CHARS = 600;

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

function clip(text: string | undefined): string | undefined {
  if (!text || text.length <= MAX_DETAIL_CHARS) return text;
  return text.slice(0, MAX_DETAIL_CHARS).trimEnd() + "…";
}

/** The URL becomes a link, and a transcript is not a trusted source of links. */
function artifactUrl(v: unknown): string | undefined {
  const raw = str(v);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.hostname === "claude.ai" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Collects events from transcript records, fed in file order. */
export class SessionEventCollector {
  private readonly events: SessionEvent[] = [];
  private readonly seen = new Set<string>();
  private readonly artifacts = new Set<string>();

  add(entry: unknown): void {
    if (!entry || typeof entry !== "object") return;
    const e = entry as Record<string, unknown>;
    const timestamp = str(e.timestamp);
    if (!timestamp || Number.isNaN(Date.parse(timestamp))) return;

    const event = this.classify(e, timestamp);
    if (!event) return;
    // A resumed transcript can carry the same record twice. The label is not part
    // of the key: a repeated artifact record would come back as "Updated".
    const key = [event.kind, event.timestamp, event.url, event.sessionId].join("\0");
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (event.url) this.artifacts.add(event.url);
    this.events.push(event);
  }

  /** Events in time order. File order breaks ties. */
  result(): SessionEvent[] {
    return [...this.events].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  }

  private classify(e: Record<string, unknown>, timestamp: string): SessionEvent | null {
    if (e.type === "system" && e.subtype === "scheduled_task_fire") {
      return {
        kind: "scheduled_task",
        timestamp,
        label: str(e.content) ?? "Scheduled task ran",
        // The prompt reaches the model as a meta turn, which the timeline
        // leaves out, so this is the only place it is visible.
        detail: clip(str(e.prompt)),
      };
    }
    if (e.type === "system" && e.subtype === "model_refusal_fallback") {
      const from = str(e.originalModel);
      const to = str(e.fallbackModel);
      if (!to) return null;
      const category = str(e.apiRefusalCategory);
      return {
        kind: "model_switch",
        timestamp,
        label: from ? `Switched from ${from} to ${to}` : `Switched to ${to}`,
        detail: category
          ? `The first model refused the request (category: ${category}).`
          : "The first model refused the request.",
      };
    }
    if (e.type === "continued-in") {
      const sessionId = str(e.continuedInSessionId);
      if (!sessionId || !isValidSessionId(sessionId)) return null;
      return { kind: "continued", timestamp, label: "Continued in another session", sessionId };
    }
    if (e.type === "frame-link") {
      // Most of these records are a bare artifact count with no URL.
      const url = artifactUrl(e.frameUrl);
      if (!url) return null;
      const verb = this.artifacts.has(url) ? "Updated" : "Published";
      return { kind: "artifact", timestamp, label: `${verb} ${str(e.title) ?? "an artifact"}`, url };
    }
    return null;
  }
}

export type TimelineRow =
  | { type: "turn"; index: number; event: TimelineEvent }
  | { type: "session"; event: SessionEvent };

/**
 * Interleave session events with the timeline by time.
 *
 * Timeline entries keep their order and their original `index`, which is what
 * retry spans refer to. Some have no timestamp, so sorting them is not an
 * option: an event goes before the first entry known to be later than it.
 *
 * `cutoffIndex` is the replay scrubber: rows after that entry are dropped,
 * events included.
 */
export function mergeSessionEvents(
  timeline: TimelineEvent[],
  events: SessionEvent[] = [],
  cutoffIndex?: number
): TimelineRow[] {
  const rows: TimelineRow[] = [];
  let next = 0;
  const end = cutoffIndex === undefined ? timeline.length : Math.min(cutoffIndex + 1, timeline.length);
  for (let index = 0; index < end; index++) {
    const event = timeline[index];
    const at = event.timestamp ? Date.parse(event.timestamp) : NaN;
    while (next < events.length && Date.parse(events[next].timestamp) < at) {
      rows.push({ type: "session", event: events[next++] });
    }
    rows.push({ type: "turn", index, event });
  }
  if (end === timeline.length) {
    while (next < events.length) rows.push({ type: "session", event: events[next++] });
  }
  return rows;
}
