"use client";

import { useState, useEffect } from "react";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { CodeBlock } from "@/components/ui/code-block";
import {
  HOOKS_SETTINGS_SNIPPET,
  PLANNING_HOOK_FILENAME,
  PLANNING_HOOK_SOURCE,
  PLANNING_RULES_BLOCK,
  TRACKED_FILES,
  TRACKED_FILES_NOTE_PARAGRAPHS,
} from "@/lib/setup-content";
import type { ApplyAction, ApplyResult, ApplyStatus } from "@/lib/setupApply";
import { useProjects } from "@/hooks/useProjects";

const inlineCode = { fontFamily: "var(--font-mono)", fontSize: "0.78rem" };

function SectionHeader({ label }: { label: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "16px" }}>
      <span
        style={{
          fontSize: "0.62rem",
          fontFamily: "var(--font-mono)",
          fontWeight: 600,
          letterSpacing: "0.12em",
          textTransform: "uppercase",
          color: "var(--text-muted)",
          whiteSpace: "nowrap",
        }}
      >
        {label}
      </span>
      <div style={{ flex: 1, height: "1px", background: "var(--border-subtle)" }} />
    </div>
  );
}

function StepLabel({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: "10px", marginBottom: "10px" }}>
      <span
        style={{
          flexShrink: 0,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: "20px",
          height: "20px",
          borderRadius: "50%",
          background: "var(--accent-bg)",
          border: "1px solid var(--accent-border)",
          color: "var(--accent)",
          fontSize: "0.6rem",
          fontFamily: "var(--font-mono)",
          fontWeight: 700,
          marginTop: "1px",
        }}
      >
        {n}
      </span>
      <span
        style={{
          fontSize: "0.8rem",
          color: "var(--text-secondary)",
          lineHeight: 1.5,
        }}
      >
        {children}
      </span>
    </div>
  );
}

export function SetupGuide() {
  return (
    <div style={{ maxWidth: "800px", padding: "32px 0" }}>
      {/* Page header */}
      <div style={{ marginBottom: "32px" }}>
        <h1
          style={{
            fontSize: "1.2rem",
            fontWeight: 600,
            color: "var(--text-primary)",
            fontFamily: "var(--font-body)",
            marginBottom: "6px",
          }}
        >
          Setup Guide
        </h1>
        <p style={{ fontSize: "0.82rem", color: "var(--text-secondary)", lineHeight: 1.6 }}>
          Project Minder reads <code style={{ fontFamily: "var(--font-mono)", fontSize: "0.78rem", color: "var(--accent)" }}>TODO.md</code>,{" "}
          <code style={{ fontFamily: "var(--font-mono)", fontSize: "0.78rem", color: "var(--accent)" }}>MANUAL_STEPS.md</code>, and{" "}
          <code style={{ fontFamily: "var(--font-mono)", fontSize: "0.78rem", color: "var(--accent)" }}>INSIGHTS.md</code>{" "}
          from each project. Use the instructions below to configure your agents to generate and maintain these files.
        </p>
      </div>

      {/* What Project Minder scans for */}
      <div style={{ marginBottom: "36px" }}>
        <SectionHeader label="What Project Minder Scans For" />
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr 1fr",
            gap: "12px",
          }}
        >
          {[
            {
              file: "TODO.md",
              desc: "Open and completed task checklist. Shows counts on project cards and in the detail view.",
            },
            {
              file: "MANUAL_STEPS.md",
              desc: "Steps that truly need you, such as sign-ins, payments and approvals. Tracked cross-project in the Steps dashboard.",
            },
            {
              file: "INSIGHTS.md",
              desc: "Auto-generated from Claude session logs — no setup needed. Captured insight markers are synced to this file automatically.",
            },
          ].map(({ file, desc }) => (
            <div
              key={file}
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                borderRadius: "var(--radius)",
                padding: "14px 16px",
              }}
            >
              <div
                style={{
                  fontSize: "0.72rem",
                  fontFamily: "var(--font-mono)",
                  color: "var(--accent)",
                  fontWeight: 600,
                  marginBottom: "6px",
                  letterSpacing: "0.04em",
                }}
              >
                {file}
              </div>
              <p style={{ fontSize: "0.76rem", color: "var(--text-secondary)", lineHeight: 1.5, margin: 0 }}>
                {desc}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* Step 1: instructions (always required) */}
      <div style={{ marginBottom: "36px" }}>
        <SectionHeader label="Step 1 — Planning Rules (required)" />
        <p style={{ fontSize: "0.82rem", color: "var(--text-secondary)", lineHeight: 1.6, marginBottom: "20px" }}>
          Put this block in your project&rsquo;s <code style={inlineCode}>AGENTS.md</code>, and make <code style={inlineCode}>CLAUDE.md</code> import it with a line that says <code style={inlineCode}>@AGENTS.md</code>. Claude, Codex and cloud sessions then all read one copy. The rules let agents check off, correct and archive items as they work, and ask them to try a step themselves before logging it for you.
        </p>
        <CodeBlock code={PLANNING_RULES_BLOCK} filename="AGENTS.md" />
        <div
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            borderRadius: "var(--radius)",
            padding: "12px 14px",
            fontSize: "0.76rem",
            color: "var(--text-muted)",
            lineHeight: 1.5,
          }}
        >
          <strong style={{ color: "var(--text-secondary)", fontWeight: 600 }}>Replacing older rules?</strong>{" "}
          Remove any earlier TODO and Manual Step Logging sections. The old &ldquo;append only&rdquo; wording stops agents from checking off finished work. Apply, at the bottom of this page, does this for you.
        </div>
      </div>

      {/* Tracking in git */}
      <div style={{ marginBottom: "36px" }}>
        <SectionHeader label="Tracking in Git" />
        <p style={{ fontSize: "0.82rem", color: "var(--text-secondary)", lineHeight: 1.6, marginBottom: "16px" }}>
          Project Minder writes three project-level markdown files that capture work in progress. We recommend{" "}
          <strong style={{ color: "var(--text-primary)", fontWeight: 600 }}>committing all three</strong>:
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginBottom: "16px" }}>
          {TRACKED_FILES.map((file) => (
            <div
              key={file.name}
              style={{
                display: "grid",
                gridTemplateColumns: "auto auto 1fr",
                gap: "12px",
                alignItems: "baseline",
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                borderRadius: "var(--radius)",
                padding: "10px 14px",
              }}
            >
              <code
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: "0.78rem",
                  color: "var(--accent)",
                  whiteSpace: "nowrap",
                }}
              >
                {file.name}
              </code>
              <span
                style={{
                  fontSize: "0.7rem",
                  fontFamily: "var(--font-mono)",
                  letterSpacing: "0.08em",
                  textTransform: "uppercase",
                  color: "var(--success, var(--accent))",
                  background: "var(--success-bg, var(--accent-bg))",
                  border: "1px solid var(--success-border, var(--accent-border))",
                  borderRadius: "3px",
                  padding: "2px 7px",
                  whiteSpace: "nowrap",
                }}
              >
                {file.treatment}
              </span>
              <span style={{ fontSize: "0.78rem", color: "var(--text-secondary)", lineHeight: 1.5 }}>
                {file.reason}
              </span>
            </div>
          ))}
        </div>
        <div
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            borderRadius: "var(--radius)",
            padding: "12px 14px",
            fontSize: "0.76rem",
            color: "var(--text-muted)",
            lineHeight: 1.55,
            whiteSpace: "pre-wrap",
          }}
        >
          {TRACKED_FILES_NOTE_PARAGRAPHS.map((paragraph, i) => (
            <p
              key={i}
              style={{
                margin: 0,
                marginBottom: i < TRACKED_FILES_NOTE_PARAGRAPHS.length - 1 ? "10px" : 0,
              }}
            >
              {paragraph.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((seg, j) => {
                if (seg.startsWith("**") && seg.endsWith("**")) {
                  return (
                    <strong key={j} style={{ color: "var(--text-secondary)", fontWeight: 600 }}>
                      {seg.slice(2, -2)}
                    </strong>
                  );
                }
                if (seg.startsWith("`") && seg.endsWith("`")) {
                  return (
                    <code key={j} style={{ fontFamily: "var(--font-mono)", fontSize: "0.74rem" }}>
                      {seg.slice(1, -1)}
                    </code>
                  );
                }
                return <span key={j}>{seg}</span>;
              })}
            </p>
          ))}
        </div>
      </div>

      {/* Step 2: Hook (optional, additive) */}
      <div style={{ marginBottom: "36px" }}>
        <SectionHeader label="Step 2 — Format Check (optional)" />
        <p style={{ fontSize: "0.82rem", color: "var(--text-secondary)", lineHeight: 1.6, marginBottom: "20px" }}>
          A Claude Code hook that rejects an edit if it adds a malformed item to one of the planning files. Install it once for your user account. It acts only in projects that have the Step 1 rules, ignores problems that were already in the file, and never skips a permission prompt.
        </p>
        <StepLabel n={1}>
          Save the script in your user <code style={inlineCode}>.claude/hooks</code> folder
        </StepLabel>
        <CodeBlock
          code={PLANNING_HOOK_SOURCE}
          filename={`~/.claude/hooks/${PLANNING_HOOK_FILENAME}`}
          language="javascript"
        />
        <StepLabel n={2}>
          Merge this into your user <code style={inlineCode}>~/.claude/settings.json</code>
        </StepLabel>
        <CodeBlock code={HOOKS_SETTINGS_SNIPPET} filename="~/.claude/settings.json" language="json" />
        <div
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            borderRadius: "var(--radius)",
            padding: "12px 14px",
            fontSize: "0.76rem",
            color: "var(--text-muted)",
            lineHeight: 1.5,
          }}
        >
          <strong style={{ color: "var(--text-secondary)", fontWeight: 600 }}>Using Codex, or want a commit check?</strong>{" "}
          The same script checks whole files from the command line: <code style={inlineCode}>node planning-files-check.mjs --check</code>. It exits with an error if it finds a problem.
        </div>
      </div>

      {/* Format reference */}
      <div style={{ marginBottom: "36px" }}>
        <SectionHeader label="Format Reference" />
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
          {/* TODO.md format */}
          <div
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius)",
              padding: "14px 16px",
            }}
          >
            <div
              style={{
                fontSize: "0.65rem",
                fontFamily: "var(--font-mono)",
                color: "var(--text-muted)",
                letterSpacing: "0.1em",
                textTransform: "uppercase",
                marginBottom: "10px",
              }}
            >
              TODO.md
            </div>
            <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
              {[
                ["- [ ] text", "pending task"],
                ["- [x] text", "completed task"],
                ["# Heading", "optional grouping"],
                ["other lines", "ignored by scanner"],
              ].map(([code, desc]) => (
                <li
                  key={code}
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    gap: "8px",
                    marginBottom: "5px",
                    fontSize: "0.74rem",
                  }}
                >
                  <code
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "0.72rem",
                      color: "var(--accent)",
                      flexShrink: 0,
                    }}
                  >
                    {code}
                  </code>
                  <span style={{ color: "var(--text-muted)" }}>{desc}</span>
                </li>
              ))}
            </ul>
          </div>

          {/* MANUAL_STEPS.md format */}
          <div
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius)",
              padding: "14px 16px",
            }}
          >
            <div
              style={{
                fontSize: "0.65rem",
                fontFamily: "var(--font-mono)",
                color: "var(--text-muted)",
                letterSpacing: "0.1em",
                textTransform: "uppercase",
                marginBottom: "10px",
              }}
            >
              MANUAL_STEPS.md
            </div>
            <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
              {[
                ["## YYYY-MM-DD HH:MM | slug | title", "entry header (required)"],
                ["- [ ] step text", "pending step"],
                ["- [x] step text", "completed step"],
                ["  detail line", "indented detail beneath a step"],
                ["---", "entry separator (required at end)"],
              ].map(([code, desc]) => (
                <li
                  key={code}
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    gap: "8px",
                    marginBottom: "5px",
                    fontSize: "0.74rem",
                  }}
                >
                  <code
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "0.68rem",
                      color: "var(--accent)",
                      flexShrink: 0,
                    }}
                  >
                    {code}
                  </code>
                  <span style={{ color: "var(--text-muted)" }}>{desc}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* Apply to a project */}
      <div style={{ marginBottom: "36px" }}>
        <SectionHeader label="Apply to a Project" />
        <ApplyPanel />
      </div>
    </div>
  );
}

// ─── Apply Panel ─────────────────────────────────────────────────────────────

const checkboxStyle = {
  width: "14px",
  height: "14px",
  accentColor: "var(--accent)",
  cursor: "pointer",
  flexShrink: 0 as const,
};
const checkboxLabelStyle = {
  fontSize: "0.78rem",
  color: "var(--text-secondary)",
  cursor: "pointer",
};
const resultRowStyle = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  fontSize: "0.76rem",
} as const;

function StatusRow({ label, status, dryRun }: { label: string; status: ApplyStatus; dryRun: boolean }) {
  return (
    <div style={resultRowStyle}>
      <span style={{ color: "var(--text-secondary)", fontFamily: "var(--font-mono)" }}>{label}</span>
      {status === "applied" ? (
        <span style={{ color: "var(--accent)", fontSize: "0.72rem", fontWeight: 600 }}>
          {dryRun ? "will change" : "✓ updated"}
        </span>
      ) : (
        <span style={{ color: "var(--text-muted)", fontSize: "0.72rem" }}>up to date</span>
      )}
    </div>
  );
}

const noteStyle = { fontSize: "0.74rem", color: "var(--text-muted)", lineHeight: 1.5, margin: "4px 0 0" } as const;
const excerptStyle = {
  maxHeight: "260px",
  overflow: "auto",
  whiteSpace: "pre-wrap",
  fontFamily: "var(--font-mono)",
  fontSize: "0.7rem",
  color: "var(--text-secondary)",
  background: "var(--bg-base)",
  border: "1px solid var(--border-subtle)",
  borderRadius: "var(--radius)",
  padding: "8px 10px",
} as const;

function ApplyOutcome({ result }: { result: ApplyResult }) {
  const { instructions, hooks, dryRun } = result;
  return (
    <div style={{ marginTop: "16px", display: "flex", flexDirection: "column", gap: "6px" }}>
      {instructions?.needsMerge && (
        <>
          <p style={{ ...noteStyle, color: "var(--text-secondary)" }}>
            AGENTS.md and CLAUDE.md say different things, so neither was changed. Merge them first: move
            everything into AGENTS.md and leave <code>@AGENTS.md</code> in CLAUDE.md. These lines are only in AGENTS.md:
          </p>
          <pre style={excerptStyle}>{instructions.onlyInAgents.join("\n")}</pre>
        </>
      )}
      {instructions && !instructions.needsMerge && (
        <>
          <StatusRow label="AGENTS.md" status={instructions.agents} dryRun={dryRun} />
          <StatusRow label="CLAUDE.md" status={instructions.claude} dryRun={dryRun} />
          {(instructions.layout === "claude-only" || instructions.layout === "copy") && (
            <p style={noteStyle}>
              The contents of CLAUDE.md {dryRun ? "will move" : "moved"} to AGENTS.md, and CLAUDE.md {dryRun ? "will import" : "now imports"} it.
            </p>
          )}
          {instructions.removed.length > 0 && (
            <details>
              <summary style={{ ...noteStyle, cursor: "pointer" }}>
                Older rules {dryRun ? "to be removed" : "removed"} ({instructions.removed.length})
              </summary>
              <pre style={excerptStyle}>{instructions.removed.join("\n\n")}</pre>
            </details>
          )}
        </>
      )}
      {hooks && (
        <>
          <StatusRow label={`~/.claude/hooks/${PLANNING_HOOK_FILENAME}`} status={hooks.script} dryRun={dryRun} />
          <StatusRow label="~/.claude/settings.json" status={hooks.settings} dryRun={dryRun} />
          {hooks.retired.length > 0 && (
            <p style={noteStyle}>
              Older project hooks {dryRun ? "to be turned off" : "turned off"}: {hooks.retired.join(", ")}
            </p>
          )}
          {hooks.rulesMissing && (
            <p style={noteStyle}>
              This project doesn&apos;t have the new rules yet, so the check ignores it. Any older hooks stay on until it does.
            </p>
          )}
        </>
      )}
      {!dryRun && !instructions?.needsMerge && (
        <p style={noteStyle}>
          Previous versions are saved beside each file as <code>.minder-bak</code>.
        </p>
      )}
    </div>
  );
}

function ApplyPanel() {
  const { data } = useProjects();
  const projects = data?.projects ?? [];

  const [selectedSlug, setSelectedSlug] = useState(() => data?.projects?.[0]?.slug ?? "");
  const [applyStep1, setApplyStep1] = useState(true);
  const [applyStep2, setApplyStep2] = useState(false);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<ApplyResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Set initial selection once projects load (via effect to avoid render-time state update)
  useEffect(() => {
    if (selectedSlug || projects.length === 0) return;
    setSelectedSlug(projects[0].slug);
  }, [selectedSlug, projects.length]);

  async function handleApply(dryRun: boolean) {
    if (!selectedSlug) return;
    const action: ApplyAction = applyStep1 && applyStep2 ? "both" : applyStep1 ? "instructions" : "hooks";
    setApplying(true);
    setResult(null);
    setError(null);
    try {
      const res = await fetch(`/api/setup/${selectedSlug}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, dryRun }),
      });
      const json = await res.json() as ApplyResult & { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Unknown error");
      } else {
        setResult(json);
      }
    } catch {
      setError("Request failed");
    } finally {
      setApplying(false);
    }
  }

  // Apply is offered only for a preview of the current selection: changing the
  // selection clears the preview, and it can't change while a request is running.
  const previewed = result?.dryRun === true && (!result.instructions?.needsMerge || !!result.hooks);
  const canApply = selectedSlug && (applyStep1 || applyStep2) && !applying;

  return (
    <div
      style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "var(--radius)",
        padding: "18px 20px",
      }}
    >
      <div style={{ marginBottom: "16px" }}>
        <label
          htmlFor="apply-project-select"
          style={{
            display: "block",
            fontSize: "0.72rem",
            fontFamily: "var(--font-mono)",
            color: "var(--text-muted)",
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            marginBottom: "6px",
          }}
        >
          Project
        </label>
        <div style={{ position: "relative", display: "inline-block" }}>
          <select
            id="apply-project-select"
            value={selectedSlug}
            disabled={applying}
            onChange={(e) => { setSelectedSlug(e.target.value); setResult(null); setError(null); }}
            style={{
              appearance: "none",
              background: "var(--bg-base)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius)",
              color: "var(--text-primary)",
              fontSize: "0.8rem",
              fontFamily: "var(--font-body)",
              padding: "6px 32px 6px 10px",
              cursor: "pointer",
              outline: "none",
              minWidth: "220px",
            }}
          >
            {projects.map((p) => (
              <option key={p.slug} value={p.slug}>{p.name}</option>
            ))}
          </select>
          <ChevronDown
            size={12}
            style={{
              position: "absolute",
              right: "10px",
              top: "50%",
              transform: "translateY(-50%)",
              color: "var(--text-muted)",
              pointerEvents: "none",
            }}
          />
        </div>
      </div>

      <div style={{ marginBottom: "16px", display: "flex", flexDirection: "column", gap: "8px" }}>
        <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <input type="checkbox" checked={applyStep1} disabled={applying} onChange={(e) => { setApplyStep1(e.target.checked); setResult(null); }} style={checkboxStyle} />
          <span style={checkboxLabelStyle}>Step 1 — Planning rules</span>
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <input type="checkbox" checked={applyStep2} disabled={applying} onChange={(e) => { setApplyStep2(e.target.checked); setResult(null); }} style={checkboxStyle} />
          <span style={checkboxLabelStyle}>Step 2 — Format check (for your user account; also turns off this project’s older hooks)</span>
        </label>
      </div>

      <button
        onClick={() => void handleApply(!previewed)}
        disabled={!canApply}
        style={{
          padding: "6px 16px",
          background: canApply ? "var(--accent-bg)" : "var(--bg-base)",
          border: "1px solid var(--accent-border)",
          borderRadius: "var(--radius)",
          color: canApply ? "var(--accent)" : "var(--text-muted)",
          fontSize: "0.78rem",
          fontWeight: 600,
          fontFamily: "var(--font-body)",
          cursor: canApply ? "pointer" : "not-allowed",
          display: "inline-flex",
          alignItems: "center",
          gap: "6px",
          transition: "background 0.12s",
        }}
      >
        {applying ? <Loader2 size={12} style={{ animation: "spin 1s linear infinite" }} /> : <Check size={12} />}
        {applying ? "Working…" : previewed ? "Apply" : "Preview changes"}
      </button>

      {result && <ApplyOutcome result={result} />}

      {error && (
        <p style={{ marginTop: "12px", fontSize: "0.76rem", color: "var(--destructive, #f87171)" }}>
          Error: {error}
        </p>
      )}
    </div>
  );
}
