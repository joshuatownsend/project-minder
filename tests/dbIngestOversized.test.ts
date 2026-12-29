import { describe, it, expect, beforeEach, vi } from "vitest";
import path from "path";
import os from "os";
import { promises as fs } from "fs";
import { installIsolatedState } from "./_helpers/isolatedState";

// A session indexed under the 50 MB cap can outgrow it. A `DERIVED_VERSION` bump then has to
// re-derive its row from the part already indexed: skipping it left the row stale for good, and one
// stale row reads as "rebuild in progress", which sent every aggregate back to parsing the corpus.

let driverAvailable: boolean;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("better-sqlite3");
  driverAvailable = true;
} catch {
  driverAvailable = false;
}

const state = installIsolatedState({ prefix: "pm-ingest-oversized-test-", preserveEnv: ["MINDER_USE_DB"] });
let tmpHome: string;

beforeEach(() => {
  tmpHome = state.tmpHome();
});

async function setup() {
  await state.reload();
  vi.spyOn(os, "homedir").mockReturnValue(tmpHome);
  const conn = await import("@/lib/db/connection");
  const mig = await import("@/lib/db/migrations");
  const ingest = await import("@/lib/db/ingest");
  const runs = await import("@/lib/db/indexerRuns");
  expect((await mig.initDb()).error).toBeNull();
  const db = (await conn.getDb())!;
  return { conn, ingest, runs, db, projectsDir: path.join(tmpHome, ".claude", "projects") };
}

/** One minimal session file: a prompt and a reply. */
async function writeSession(projectsDir: string, project: string, id: string): Promise<void> {
  const file = path.join(projectsDir, project, `${id}.jsonl`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const lines = [
    { type: "user", timestamp: "2026-10-12T10:00:00Z", message: { content: [{ type: "text", text: `prompt ${id}` }] } },
    {
      type: "assistant",
      timestamp: "2026-10-12T10:00:01Z",
      message: { model: "claude-sonnet-4-5", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 10, output_tokens: 5 } },
    },
  ];
  await fs.writeFile(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

const OVER_CAP = 51 * 1024 * 1024;

/** Grow the file past the cap, ending in a valid turn, so reading beyond the indexed part shows. */
async function growPastCap(file: string): Promise<void> {
  await fs.truncate(file, OVER_CAP); // sparse: no 51 MB write
  const late = { type: "user", timestamp: "2026-10-13T10:00:00Z", message: { content: [{ type: "text", text: "late" }] } };
  await fs.appendFile(file, "\n" + JSON.stringify(late) + "\n");
}

async function indexedThenOutgrown() {
  const ctx = await setup();
  const { DERIVED_VERSION: current } = await import("@/lib/db/derivationVersion");
  await writeSession(ctx.projectsDir, "C--dev-a", "big");
  await writeSession(ctx.projectsDir, "C--dev-a", "small");
  await ctx.ingest.reconcileAllSessions(ctx.db, { projectsDir: ctx.projectsDir });
  const file = path.join(ctx.projectsDir, "C--dev-a", "big.jsonl");
  await growPastCap(file);
  const row = () =>
    ctx.db.prepare("SELECT derived_version, file_size, byte_offset, end_ts FROM sessions WHERE session_id = 'big'").get() as {
      derived_version: number; file_size: number; byte_offset: number; end_ts: string;
    };
  const turns = () =>
    (ctx.db.prepare("SELECT COUNT(*) AS n FROM turns WHERE session_id = 'big'").get() as { n: number }).n;
  const stamp = (v: number) => ctx.db.prepare("UPDATE sessions SET derived_version = ?").run(v);
  return { ...ctx, current, file, row, turns, stamp };
}

describe.skipIf(!driverAvailable)("sessions that outgrew the size cap", () => {
  it("are re-derived from their indexed part, so a version bump finishes", async () => {
    const { conn, ingest, runs, db, projectsDir, current, row, turns, stamp } = await indexedThenOutgrown();
    try {
      const before = row();
      stamp(current - 1);
      db.prepare("DELETE FROM turns WHERE session_id = 'big'").run();
      expect(runs.isRebuildInProgress(db)).toBe(true);

      await ingest.reconcileAllSessions(db, { projectsDir });

      expect(runs.isRebuildInProgress(db)).toBe(false);
      // Same content as before the growth: the late turn past the cap was not read.
      expect(row()).toEqual(before);
      expect(turns()).toBe(2);
    } finally {
      conn.closeDb();
    }
  });

  it("are left alone once current, and when a newer build wrote them", async () => {
    const { conn, ingest, db, projectsDir, current, file, row, stamp } = await indexedThenOutgrown();
    try {
      expect((await ingest.reconcileSessionFile(db, file, "C--dev-a")).rowsWritten).toBe(0);
      stamp(current + 1);
      const stats = await ingest.reconcileAllSessions(db, { projectsDir });
      expect(stats.newerDerivationSkips).toBe(2);
      expect(row().derived_version).toBe(current + 1);
    } finally {
      conn.closeDb();
    }
  });

  it("are still not indexed at all when they were never under the cap", async () => {
    const { conn, ingest, db, projectsDir } = await setup();
    try {
      await writeSession(projectsDir, "C--dev-a", "huge");
      const file = path.join(projectsDir, "C--dev-a", "huge.jsonl");
      await growPastCap(file);
      await ingest.reconcileAllSessions(db, { projectsDir });
      expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    } finally {
      conn.closeDb();
    }
  });
});
