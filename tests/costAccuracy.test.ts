import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import path from "path";
import { promises as fs } from "fs";
import { installIsolatedState } from "./_helpers/isolatedState";
import {
  _resetForTesting,
  applyPricing,
  getModelMaxContextTokens,
  getModelPricing,
  loadPricing,
  priceTurn,
} from "@/lib/usage/costCalculator";
import { extractAdvisorUsage } from "@/lib/usage/advisorUsage";
import { getModelContextWindow } from "@/lib/usage/sessionQuality";
import { parseSubagentParentSessionId } from "@/lib/sessions/subagentTranscriptPath";

let driverAvailable: boolean;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("better-sqlite3");
  driverAvailable = true;
} catch {
  driverAvailable = false;
}

const M = 1_000_000;
const tokens = (over: Partial<Parameters<typeof applyPricing>[1]> = {}) => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheCreateTokens: 0,
  cacheReadTokens: 0,
  ...over,
});
/** [input, 5m write, 1h write, cache read, output] in $/MTok, at the base tier. */
function ratesOf(model: string, speed?: string): number[] {
  const p = getModelPricing(model, speed);
  return [
    p.inputCostPerToken,
    p.cacheWriteCostPerToken,
    p.cacheWrite1hCostPerToken ?? NaN,
    p.cacheReadCostPerToken,
    p.outputCostPerToken,
  ].map((r) => Math.round(r * M * 1e6) / 1e6);
}

const PUBLISHED: Array<[string, number[]]> = [
  ["claude-fable-5", [10, 12.5, 20, 1, 50]],
  ["claude-fable-5-1", [10, 12.5, 20, 0.25, 50]],
  ["claude-fable-5-2", [8, 10, 16, 0.2, 40]],
  ["claude-opus-5", [5, 6.25, 10, 0.5, 25]],
  ["claude-opus-5-5", [4, 5, 8, 0.2, 20]],
  ["claude-opus-5-6", [4, 5, 8, 0.2, 20]],
  ["claude-sonnet-4-6", [3, 3.75, 6, 0.3, 15]],
  ["claude-sonnet-5", [2, 2.5, 4, 0.2, 10]],
  ["claude-sonnet-5-5", [2, 2.5, 4, 0.1, 10]],
  ["claude-sonnet-5-6", [2, 2.5, 4, 0.1, 10]],
  ["claude-haiku-5-5", [0.1, 0.125, 0.2, 0.01, 0.5]],
];

describe.each(["LiteLLM", "offline fallback"])("model prices — %s", (source) => {
  beforeEach(async () => {
    _resetForTesting();
    if (source === "LiteLLM") await loadPricing();
  });
  afterEach(() => _resetForTesting());

  it.each(PUBLISHED)("%s matches the published rates", (model, expected) => {
    expect(ratesOf(model)).toEqual(expected);
  });

  it("does not mistake a dated Fable 5 or Opus 5 id for a point release", () => {
    expect(ratesOf("claude-fable-5-20260801")).toEqual(ratesOf("claude-fable-5"));
    expect(ratesOf("us.anthropic.claude-fable-5-20260801-v1:0")).toEqual(ratesOf("claude-fable-5"));
    expect(ratesOf("us.anthropic.claude-opus-5-5-20261101-v1:0")).toEqual(ratesOf("claude-opus-5-5"));
  });

  it("starts Haiku 5.5's long tier above 100k prompt tokens, cache included", () => {
    const p = getModelPricing("claude-haiku-5-5");
    const at = tokens({ inputTokens: 1_000, cacheReadTokens: 99_000, outputTokens: 1_000 });
    const over = { ...at, inputTokens: 1_001 };
    expect(applyPricing(p, at)).toBeCloseTo((1_000 * 0.1 + 99_000 * 0.01 + 1_000 * 0.5) / M, 12);
    expect(applyPricing(p, over)).toBeCloseTo((1_001 * 0.5 + 99_000 * 0.05 + 1_000 * 2.5) / M, 12);
  });

  it("keeps the 200k boundary for models that have it", () => {
    const p = getModelPricing("claude-sonnet-4-5");
    expect(applyPricing(p, tokens({ inputTokens: 150_000 }))).toBeCloseTo(0.45, 10);
    expect(applyPricing(p, tokens({ inputTokens: 200_001 }))).toBeCloseTo(200_001 * 6 / M, 10);
  });

  it("prices fast mode per model", () => {
    expect(ratesOf("claude-fable-5-2", "fast")).toEqual([16, 20, 32, 0.4, 80]);
    expect(ratesOf("claude-opus-5-5", "fast")).toEqual([8, 10, 16, 0.4, 40]);
    expect(ratesOf("claude-opus-5-6-20261201", "fast")).toEqual([8, 10, 16, 0.4, 40]);
    expect(ratesOf("claude-opus-5", "fast")).toEqual([10, 12.5, 20, 1, 50]);
    // No fast tier on this one: bills standard.
    expect(ratesOf("claude-fable-5-1", "fast")).toEqual(ratesOf("claude-fable-5-1"));
  });
});

describe("context windows", () => {
  it.each([
    ["claude-opus-5", M],
    ["claude-opus-5-6", M],
    ["claude-haiku-5-5", M],
    ["claude-sonnet-5-6", M],
    ["claude-fable-5-2", M],
    ["claude-haiku-4-5-20251001", 200_000],
    ["claude-opus-4-5", 200_000],
  ])("%s", (model, size) => {
    expect(getModelMaxContextTokens(model)).toBe(size);
    expect(getModelContextWindow(model)).toBe(size);
  });
});

// Shape copied from a real transcript: the top-level figures are the sum of the
// two `message` iterations and leave the advisor out.
const ADVISOR_USAGE = {
  input_tokens: 4,
  output_tokens: 1_868,
  cache_read_input_tokens: 625_465,
  cache_creation_input_tokens: 2_693,
  cache_creation: { ephemeral_5m_input_tokens: 1_322, ephemeral_1h_input_tokens: 1_371 },
  iterations: [
    { type: "message", input_tokens: 2, output_tokens: 103, cache_read_input_tokens: 312_047, cache_creation_input_tokens: 1_371 },
    { type: "advisor_message", model: "claude-fable-5-2", input_tokens: 314_270, output_tokens: 13_214, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    { type: "message", input_tokens: 2, output_tokens: 1_765, cache_read_input_tokens: 313_418, cache_creation_input_tokens: 1_322 },
  ],
};
const TURN_COST = (4 * 4 + 1_868 * 20 + 625_465 * 0.2 + 1_322 * 5 + 1_371 * 8) / M;
const ADVISOR_COST = (314_270 * 8 + 13_214 * 40) / M;

describe("advisor calls", () => {
  it("reads only advisor iterations", () => {
    expect(extractAdvisorUsage(ADVISOR_USAGE)).toHaveLength(1);
    expect(extractAdvisorUsage({ iterations: [ADVISOR_USAGE.iterations[0]] })).toBeUndefined();
    expect(
      extractAdvisorUsage({ iterations: [{ type: "fallback_message", model: "claude-opus-4-8", output_tokens: 5 }] })
    ).toBeUndefined();
    expect(extractAdvisorUsage({ input_tokens: 1 })).toBeUndefined();
    expect(extractAdvisorUsage(null)).toBeUndefined();
  });

  it("does not charge the advisor at the turn's fast rate", () => {
    const advisorUsage = extractAdvisorUsage(ADVISOR_USAGE);
    const turn = { model: "claude-opus-5-6", ...tokens({ inputTokens: 100 }) };
    expect(priceTurn({ ...turn, speed: "fast", advisorUsage }) - priceTurn({ ...turn, speed: "fast" }))
      .toBeCloseTo(ADVISOR_COST, 10);
  });
});

const PARENT = "11111111-2222-4333-8444-555555555555";
const NESTED = path.join(PARENT, "subagents", "workflows", "wf_1", "agent-abc123def4567890a.jsonl");

describe("workflow agent paths", () => {
  it("resolves the parent session through the workflow folder", () => {
    const base = `C:\\p\\${PARENT}\\subagents`;
    expect(parseSubagentParentSessionId(`${base}\\workflows\\wf_1\\agent-a.jsonl`)).toBe(PARENT);
    expect(parseSubagentParentSessionId(`${base}\\agent-a.jsonl`)).toBe(PARENT);
    expect(parseSubagentParentSessionId(`C:\\p\\${PARENT}\\workflows\\wf_1\\agent-a.jsonl`)).toBeUndefined();
  });
});

describe.skipIf(!driverAvailable)("both backends agree", () => {
  const state = installIsolatedState({ prefix: "pm-cost-accuracy-" });
  let project: string;

  async function write(rel: string, entries: object[]): Promise<void> {
    const file = path.join(project, rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  }
  const user = (extra: object = {}) => ({
    type: "user", timestamp: "2026-12-01T10:00:00Z", message: { content: [{ type: "text", text: "go" }] }, ...extra,
  });
  const line = (id: string, text: string, model: string, usage: object, extra: object = {}) => ({
    type: "assistant", timestamp: "2026-12-01T10:00:01Z",
    message: { id, model, usage, content: [{ type: "text", text }] }, ...extra,
  });

  beforeEach(async () => {
    project = path.join(state.tmpHome(), ".claude", "projects", "C--dev-myapp");
    // One message over three transcript lines, each repeating the same usage.
    await write(`${PARENT}.jsonl`, [
      user(),
      line("msg_1", "a", "claude-opus-5-6", ADVISOR_USAGE),
      line("msg_1", "b", "claude-opus-5-6", ADVISOR_USAGE),
      line("msg_1", "c", "claude-opus-5-6", ADVISOR_USAGE),
    ]);
    const side = { isSidechain: true, sessionId: PARENT };
    await write(NESTED, [
      user(side),
      line("msg_2", "d", "claude-haiku-5-5", { input_tokens: 150_000, output_tokens: 1_000 }, side),
    ]);
    await write(path.join(path.dirname(NESTED), "journal.jsonl"), [{ type: "journal" }]);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const WORKFLOW_COST = (150_000 * 0.5 + 1_000 * 2.5) / M;

  it("stores advisor and workflow spend in the index, and keeps it on the next sweep", async () => {
    await state.reload();
    const conn = await import("@/lib/db/connection");
    const mig = await import("@/lib/db/migrations");
    const ingest = await import("@/lib/db/ingest");
    expect((await mig.initDb()).available).toBe(true);
    const db = (await conn.getDb())!;
    const projectsDir = path.dirname(project);

    for (let sweep = 0; sweep < 2; sweep++) {
      await ingest.reconcileAllSessions(db, { projectsDir });
      const rows = db.prepare("SELECT session_id, cost_usd, turn_count FROM sessions ORDER BY session_id")
        .all() as Array<{ session_id: string; cost_usd: number; turn_count: number }>;
      expect(rows.map((r) => r.session_id)).toEqual([PARENT, path.basename(NESTED, ".jsonl")]);
      expect(rows[0].cost_usd).toBeCloseTo(TURN_COST + ADVISOR_COST, 8);
      expect(rows[0].turn_count).toBe(2);
      // Delegated work stays out of the primary-only turn count.
      expect(rows[1].turn_count).toBe(0);
      const wf = db.prepare("SELECT SUM(cost_usd) c, MIN(is_sidechain) s FROM turns WHERE role='assistant' AND session_id = ?")
        .get(rows[1].session_id) as { c: number; s: number };
      expect(wf.c).toBeCloseTo(WORKFLOW_COST, 10);
      expect(wf.s).toBe(1);
      // Advisor tokens must not leak into the turn's own counts.
      const t = db.prepare("SELECT input_tokens i, context_fill f FROM turns WHERE role='assistant' AND session_id = ?")
        .get(PARENT) as { i: number; f: number };
      expect(t.i).toBe(4);
      expect(t.f).toBeLessThan(1);
    }
  });

  it("gets the same figures from the file parser", async () => {
    await state.reload();
    const { parseAllSessions } = await import("@/lib/usage/parser");
    const cost = await import("@/lib/usage/costCalculator");
    await cost.loadPricing();
    const sessions = await parseAllSessions({ includeSidechains: true });
    const total = (id: string) =>
      (sessions.get(id) ?? []).filter((t) => t.role === "assistant")
        .reduce((sum, t) => sum + cost.priceTurn(t), 0);
    expect([...sessions.keys()].sort()).toEqual([PARENT, path.basename(NESTED, ".jsonl")]);
    expect(total(PARENT)).toBeCloseTo(TURN_COST + ADVISOR_COST, 8);
    expect(total(path.basename(NESTED, ".jsonl"))).toBeCloseTo(WORKFLOW_COST, 10);
  });

  it("counts a multi-line message once in the session scanner", async () => {
    await state.reload();
    const { scanAllClaudeConversations } = await import("@/lib/scanner/claudeConversations");
    const stats = await scanAllClaudeConversations();
    expect(stats.outputTokens).toBe(1_868);
    expect(stats.costEstimate).toBeCloseTo(TURN_COST + ADVISOR_COST, 8);
  });

  it("finds a workflow agent's transcript by session id", async () => {
    await state.reload();
    const { resolveSessionJsonl } = await import("@/lib/usage/sessionPath");
    const found = await resolveSessionJsonl(path.basename(NESTED, ".jsonl"));
    expect(found?.filePath).toBe(path.join(project, NESTED));
    expect(found?.projectDirName).toBe("C--dev-myapp");
  });
});
