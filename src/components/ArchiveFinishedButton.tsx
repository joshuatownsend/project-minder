"use client";

import { useState } from "react";
import { Archive } from "lucide-react";
import type { ArchiveFinishedResult, PlanningFileKind } from "@/lib/planningArchiver";

const buttonStyle = {
  display: "inline-flex",
  alignItems: "center",
  gap: "5px",
  padding: "4px 10px",
  background: "transparent",
  border: "1px solid var(--border-subtle)",
  borderRadius: "var(--radius)",
  color: "var(--text-secondary)",
  fontSize: "0.72rem",
  fontFamily: "var(--font-body)",
  cursor: "pointer",
} as const;

/**
 * Moves finished work into the archive file: first click shows what would move,
 * second click moves it.
 */
export function ArchiveFinishedButton({
  kind,
  slug,
  onArchived,
}: {
  kind: PlanningFileKind;
  slug: string;
  onArchived: (result: ArchiveFinishedResult) => void;
}) {
  const [preview, setPreview] = useState<ArchiveFinishedResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const noun = (n: number) =>
    kind === "todos" ? `${n} finished item${n === 1 ? "" : "s"}` : `${n} finished entr${n === 1 ? "y" : "ies"}`;

  async function run(dryRun: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/projects/${slug}/archive-finished`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, dryRun }),
      });
      const data = (await res.json()) as ArchiveFinishedResult & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (dryRun && data.moved > 0) {
        setPreview(data);
      } else {
        setPreview(null);
        setMessage(data.moved > 0 ? `Archived ${noun(data.moved)}.` : "Nothing finished to archive.");
        if (data.moved > 0) onArchived(data);
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ marginTop: "14px", fontSize: "0.74rem", color: "var(--text-muted)" }}>
      {preview ? (
        <>
          <p style={{ margin: "0 0 6px", color: "var(--text-secondary)" }}>Move {noun(preview.moved)} to the archive file?</p>
          <ul style={{ margin: "0 0 8px", paddingLeft: "18px", maxHeight: "180px", overflow: "auto" }}>
            {preview.titles.map((title, i) => (
              <li key={i} title={title} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{title}</li>
            ))}
          </ul>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <button type="button" style={buttonStyle} disabled={busy} onClick={() => void run(false)}>
              Archive
            </button>
            <button
              type="button"
              style={buttonStyle}
              disabled={busy}
              onClick={() => {
                setPreview(null);
                setMessage(null);
              }}
            >
              Cancel
            </button>
            {message && <span role="status">{message}</span>}
          </div>
        </>
      ) : (
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <button type="button" style={buttonStyle} disabled={busy} onClick={() => void run(true)}>
            <Archive style={{ width: "11px", height: "11px" }} /> Archive finished
          </button>
          {message && <span role="status">{message}</span>}
        </div>
      )}
    </div>
  );
}
