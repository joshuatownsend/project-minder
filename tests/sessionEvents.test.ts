import { describe, expect, it } from "vitest";
import { SessionEventCollector, mergeSessionEvents } from "@/lib/sessions/sessionEvents";
import { detectRetrySpans } from "@/lib/usage/retryDetector";
import type { SessionEvent, TimelineEvent } from "@/lib/types";

const at = (s: number) => new Date(Date.UTC(2026, 9, 1, 12, 0, s)).toISOString();

function collect(...entries: unknown[]): SessionEvent[] {
  const c = new SessionEventCollector();
  for (const e of entries) c.add(e);
  return c.result();
}

const frame = (s: number, url: string | undefined, title = "Report") => ({
  type: "frame-link", timestamp: at(s), artifactCount: 1, ...(url ? { frameUrl: url, title } : {}),
});

describe("SessionEventCollector", () => {
  it("reads a scheduled task with its prompt, and the older shape without one", () => {
    const base = { type: "system", subtype: "scheduled_task_fire", content: "Running scheduled task (Oct 1 12:00pm)" };
    expect(collect({ ...base, timestamp: at(1), prompt: "check the queue" }, { ...base, timestamp: at(2) })).toEqual([
      { kind: "scheduled_task", timestamp: at(1), label: base.content, detail: "check the queue" },
      { kind: "scheduled_task", timestamp: at(2), label: base.content, detail: undefined },
    ]);
  });

  it("clips a long scheduled prompt", () => {
    const [e] = collect({ type: "system", subtype: "scheduled_task_fire", timestamp: at(1), prompt: "x".repeat(5000) });
    expect(e.detail!.length).toBeLessThan(700);
    expect(e.detail!.endsWith("…")).toBe(true);
  });

  it("names both models after a refusal", () => {
    const [e] = collect({
      type: "system", subtype: "model_refusal_fallback", timestamp: at(1),
      originalModel: "claude-opus-5-5", fallbackModel: "claude-opus-4-8", apiRefusalCategory: "cyber",
    });
    expect(e.label).toBe("Switched from claude-opus-5-5 to claude-opus-4-8");
    expect(e.detail).toContain("cyber");
  });

  it("keeps a continuation only when its session id is valid", () => {
    const id = "239f8c6a-be87-4d5a-b502-ed6cd7220132";
    const out = collect(
      { type: "continued-in", timestamp: at(1), continuedInSessionId: id },
      { type: "continued-in", timestamp: at(2), continuedInSessionId: "../../etc/passwd" },
    );
    expect(out.map((e) => e.sessionId)).toEqual([id]);
  });

  it("calls the first artifact record Published and later ones Updated", () => {
    const a = "https://claude.ai/artifact/aaa";
    const out = collect(frame(1, a), frame(2, undefined), frame(3, "https://claude.ai/artifact/bbb", "Other"), frame(4, a));
    expect(out.map((e) => e.label)).toEqual(["Published Report", "Published Other", "Updated Report"]);
  });

  it("refuses links that aren't https claude.ai pages", () => {
    expect(collect(
      frame(1, "javascript:alert(1)"),
      frame(2, "http://claude.ai/artifact/a"),
      frame(3, "https://claude.ai.evil.example/a"),
      frame(4, "not a url"),
    )).toEqual([]);
  });

  it("drops an exact repeat, and records with no usable time", () => {
    const e = frame(1, "https://claude.ai/artifact/a");
    expect(collect(e, e, { ...e, timestamp: undefined }, { ...e, timestamp: "nope" })).toHaveLength(1);
  });

  it("ignores conversation text that quotes an event record", () => {
    expect(collect(
      { type: "user", timestamp: at(1), message: { content: '{"type":"frame-link"}' }, subtype: "scheduled_task_fire" },
      null, "frame-link", [],
    )).toEqual([]);
  });

  it("returns events in time order", () => {
    const out = collect(frame(9, "https://claude.ai/artifact/b"), frame(2, "https://claude.ai/artifact/a"));
    expect(out.map((e) => e.timestamp)).toEqual([at(2), at(9)]);
  });
});

describe("mergeSessionEvents", () => {
  const turn = (s: number | undefined, content: string): TimelineEvent => ({
    type: "user", timestamp: s === undefined ? undefined : at(s), content,
  });
  const ev = (s: number, label: string): SessionEvent => ({ kind: "scheduled_task", timestamp: at(s), label });
  const show = (rows: ReturnType<typeof mergeSessionEvents>) =>
    rows.map((r) => (r.type === "turn" ? `${r.index}:${r.event.content}` : `*${r.event.label}`));

  it("places events by time and keeps each turn's original index", () => {
    const rows = mergeSessionEvents([turn(1, "a"), turn(5, "b"), turn(9, "c")], [ev(0, "first"), ev(5, "tie"), ev(20, "last")]);
    expect(show(rows)).toEqual(["*first", "0:a", "1:b", "*tie", "2:c", "*last"]);
  });

  it("never reorders turns that have no timestamp", () => {
    const rows = mergeSessionEvents([turn(1, "a"), turn(undefined, "b"), turn(9, "c")], [ev(4, "x")]);
    expect(show(rows)).toEqual(["0:a", "1:b", "*x", "2:c"]);
  });

  it("hides events after the replay position", () => {
    const timeline = [turn(1, "a"), turn(5, "b"), turn(9, "c")];
    const events = [ev(3, "x"), ev(7, "y"), ev(20, "z")];
    expect(show(mergeSessionEvents(timeline, events, 1))).toEqual(["0:a", "*x", "1:b"]);
    expect(show(mergeSessionEvents(timeline, events, 2))).toEqual(["0:a", "*x", "1:b", "*y", "2:c", "*z"]);
  });

  it("shows events for a session with no turns, and turns with no events", () => {
    expect(show(mergeSessionEvents([], [ev(1, "x")]))).toEqual(["*x"]);
    expect(show(mergeSessionEvents([turn(1, "a")]))).toEqual(["0:a"]);
  });

  it("keeps retry highlights on the same turns when an event lands inside the cycle", () => {
    const tool = (s: number, toolName: string, toolInput: Record<string, unknown>): TimelineEvent => ({
      type: "tool_use", timestamp: at(s), content: toolName, toolName, toolInput,
    });
    const timeline = [
      tool(1, "Edit", { file_path: "/a.ts" }),
      tool(3, "Bash", { command: "npm test" }),
      tool(5, "Edit", { file_path: "/a.ts" }),
    ];
    const [span] = detectRetrySpans(timeline);
    expect(span).toMatchObject({ startIdx: 0 });
    const inside = mergeSessionEvents(timeline, [ev(0, "before"), ev(2, "during")])
      .filter((r) => r.type === "turn" && r.index >= span.startIdx && r.index <= span.endIdx);
    expect(inside.map((r) => r.event)).toEqual(timeline.slice(span.startIdx, span.endIdx + 1));
  });
});
