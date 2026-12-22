import { promises as fs } from "fs";
import path from "path";

/**
 * Every subagent transcript under one session's `subagents/` directory.
 *
 * Two layouts exist:
 * - `subagents/agent-*.jsonl` — agents started with the Task/Agent tool.
 * - `subagents/workflows/<run-id>/agent-*.jsonl` — agents started by a Workflow.
 *   The run folder also holds a `journal.jsonl`, which is not a transcript.
 *
 * Shared by the SQLite reconciler and the file-parse sweep so the two cannot
 * disagree about which files count.
 *
 * Throws only when `subagentsDir` itself cannot be listed; callers already tell
 * "absent" from "unreadable" there. A failure further down goes to `onError`, so
 * one unreadable workflow folder does not lose the agents beside it.
 */
export async function listSubagentTranscripts(
  subagentsDir: string,
  onError: (dir: string, err: unknown) => void | Promise<void>
): Promise<string[]> {
  const names = await fs.readdir(subagentsDir);
  const files = names
    .filter((f) => f.endsWith(".jsonl"))
    .sort()
    .map((f) => path.join(subagentsDir, f));
  // Only sessions that ran a workflow pay for the extra reads.
  if (!names.includes("workflows")) return files;

  const workflowsDir = path.join(subagentsDir, "workflows");
  let runs: string[];
  try {
    runs = (await fs.readdir(workflowsDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch (err) {
    await onError(workflowsDir, err);
    return files;
  }
  for (const run of runs) {
    const runDir = path.join(workflowsDir, run);
    try {
      const agents = (await fs.readdir(runDir))
        .filter((f) => f.startsWith("agent-") && f.endsWith(".jsonl"))
        .sort();
      for (const f of agents) files.push(path.join(runDir, f));
    } catch (err) {
      await onError(runDir, err);
    }
  }
  return files;
}
