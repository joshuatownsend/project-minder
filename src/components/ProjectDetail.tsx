"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ManualStepsInfo, ProjectStatus, TodoInfo, ProjectResponse } from "@/lib/types";
import { StatusSelector } from "./StatusBadge";
import { TodoList, AddTodoForm } from "./TodoList";
import { DevServerControl } from "./DevServerControl";
import { WorktreePanel } from "./WorktreePanel";
import { PortEditor } from "./PortEditor";
import { ManualStepsList } from "./ManualStepsList";
import { InsightsTab } from "./InsightsTab";
import { CostsTab } from "./CostsTab";
import { EngagementDashboard } from "./EngagementDashboard";
import { useEngagementReportEnabled } from "./ConfigProvider";
import { BoardTab } from "./BoardTab";
import { OpsPanel } from "./OpsPanel";
import { deriveOpsSummary, hasOps } from "@/lib/ops/summary";
import { ArchivedDisclosure } from "./ArchivedDisclosure";
import { ArchiveFinishedButton } from "./ArchiveFinishedButton";
import { ProjectSessions } from "./ProjectSessions";
import type { ProjectGroupRef } from "@/lib/groups/types";
import { GitStatusCompact } from "./GitStatus";
import { MarkdownContent } from "./MarkdownContent";
import { MemoryTab } from "./MemoryTab";
import { ProjectAgentsTab } from "./ProjectAgentsTab";
import { ProjectSkillsTab } from "./ProjectSkillsTab";
import { ConfigHistoryTab } from "./ConfigHistoryTab";
import { ProjectConfigTab } from "./ProjectConfigTab";
import { GsdPlanningTab } from "./GsdPlanningTab";
import { ClaudeMdAuditPanel } from "./ClaudeMdAuditPanel";
import { ConfigLintPanel } from "./ConfigLintPanel";
import { ContextBudgetPanel } from "./ContextBudgetPanel";
import { EfficiencyTab } from "./EfficiencyTab";
import { HotFilesPanel } from "./HotFilesPanel";
import { GitActivityPanel } from "./projects/GitActivityPanel";
import { GithubActivityStrip } from "./GithubActivityStrip";
import { LauncherChips } from "./LauncherChips";
import { useWorkflowLauncherEnabled } from "./ConfigProvider";
import { useGithubActivity } from "@/hooks/useGithubActivity";
import type { SessionSummary } from "@/lib/types";
import { isProjectSession } from "@/lib/sessions/projectSessionMatch";
import { canonicalizeDirName } from "@/lib/sessions/projectIdentity";
import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/skeleton";

const ErrorPropagationMap = dynamic(
  () => import("./viz/ErrorPropagationMap").then((m) => m.ErrorPropagationMap),
  { ssr: false, loading: () => <Skeleton className="h-64" /> }
);
import { PatternsPanel } from "./PatternsPanel";
import {
  ArrowLeft,
  ExternalLink,
  Terminal,
  Github,
  GitBranch,
  Clock,
  AlertCircle,
  Globe,
  Database,
  Network,
  Layers,
} from "lucide-react";
import Link from "next/link";
import { formatDistanceToNow } from "date-fns";

// ── Types ──────────────────────────────────────────────────────────────────

type TabKey = "overview" | "context" | "todos" | "sessions" | "costs" | "timecard" | "manual-steps" | "insights" | "board" | "ops" | "memory" | "planning" | "agents" | "skills" | "efficiency" | "hot-files" | "errors" | "patterns" | "config" | "config-history" | "config-lint";

interface ProjectDetailProps {
  /** `ProjectData` plus the optional `group` the single-project route attaches. */
  project: ProjectResponse;
  onStatusChange: (status: ProjectStatus) => void;
}

// ── Section label + rule ───────────────────────────────────────────────────

function SectionHeader({ label }: { label: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "12px" }}>
      <span style={{
        fontSize: "0.6rem", fontWeight: 700, letterSpacing: "0.1em",
        textTransform: "uppercase", color: "var(--text-muted)",
        fontFamily: "var(--font-body)", whiteSpace: "nowrap",
      }}>
        {label}
      </span>
      <div style={{ flex: 1, height: "1px", background: "var(--border-subtle)" }} />
    </div>
  );
}

// ── Overview sub-components ────────────────────────────────────────────────

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px" }}>
      <span style={{
        fontSize: "0.72rem", color: "var(--text-muted)",
        fontFamily: "var(--font-body)", flexShrink: 0,
      }}>
        {label}
      </span>
      <span style={{
        fontFamily: "var(--font-mono)", fontSize: "0.72rem",
        color: "var(--text-secondary)", textAlign: "right",
      }}>
        {children}
      </span>
    </div>
  );
}

// ── Main Component ─────────────────────────────────────────────────────────

const VALID_TABS = new Set<TabKey>([
  "overview", "context", "todos", "sessions", "costs", "timecard", "manual-steps", "insights",
  "board", "ops", "memory", "planning", "agents", "skills", "efficiency", "hot-files",
  "errors", "patterns", "config", "config-history", "config-lint",
]);

// Session-derived analysis tabs. Hidden for projects without sessions and for
// demo projects (their fixtures don't back the underlying JSONL). Used both to
// build the tab bar and to redirect a deep link that targets a hidden one.
const SESSION_ANALYSIS_TABS: ReadonlySet<TabKey> = new Set<TabKey>([
  "hot-files", "errors", "patterns",
]);

export function ProjectDetail({ project, onStatusChange }: ProjectDetailProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [devPort, setDevPort] = useState(project.devPort);
  const [todos, setTodos] = useState<TodoInfo | undefined>(project.todos);
  // Set after archiving, until the next scan replaces it. The count remounts the
  // lists, which read their data once.
  const [archivedSteps, setArchivedSteps] = useState<ManualStepsInfo | null>(null);
  const [archiveRuns, setArchiveRuns] = useState(0);
  const [hasConfigHistory, setHasConfigHistory] = useState(false);

  // GitHub activity (Phase 4): poll the shared cache and pick this project's
  // entry; build a best-effort `${repo}#${number}` → sessionId map so each
  // open PR can link to the session that created it (reuses session prLinks).
  const { statuses: githubStatuses } = useGithubActivity();
  const githubActivity = githubStatuses[project.slug];
  const [prSessionLinks, setPrSessionLinks] = useState<Record<string, string>>({});

  const initialTab = (searchParams.get("tab") ?? "overview") as TabKey;
  const [activeTab, setActiveTab] = useState<TabKey>(
    VALID_TABS.has(initialTab) ? initialTab : "overview"
  );

  const handleTabChange = useCallback((tab: TabKey) => {
    setActiveTab(tab);
    router.replace(`/project/${project.slug}?tab=${tab}`, { scroll: false });
  }, [router, project.slug]);

  useEffect(() => {
    setTodos(project.todos);
    setArchivedSteps(null);
  }, [project.slug, project.todos, project.manualSteps]);

  // Show the Config History tab only when entries exist for this project.
  // Fetched lazily on mount so the dashboard's heavy ProjectDetail render
  // isn't blocked on the manifest read.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/config-history?project=${encodeURIComponent(project.slug)}`)
      .then((r) => (r.ok ? r.json() : { entries: [] }))
      .then((data: { entries?: unknown[] }) => {
        if (!cancelled) setHasConfigHistory((data.entries?.length ?? 0) > 0);
      })
      .catch(() => {
        // Silent — tab simply doesn't appear when the API errors. Restore
        // is the user-action that exposes failures via toast.
      });
    return () => {
      cancelled = true;
    };
  }, [project.slug]);

  // Cross-link open PRs ↔ the sessions that created them (best-effort, additive
  // — the strip works without it). /api/sessions returns a SessionSummary[].
  useEffect(() => {
    if (!(project.claude && project.claude.sessionCount > 0)) return;
    let cancelled = false;
    // usageSlug narrows the payload (it matches `s.projectSlug` exactly and covers
    // every drive-letter case variant of the dir); the dir filter below then makes
    // it exact, since same-named projects on different drives or roots share the
    // slug (#639). A disambiguated route slug only ever matched through the API's
    // substring fallback.
    const { usageSlug, usageDirName, usageHomeKey } = project;
    const home = usageHomeKey ? `&home=${encodeURIComponent(usageHomeKey)}` : "";
    fetch(`/api/sessions?project=${encodeURIComponent(usageSlug || project.slug)}${home}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: SessionSummary[] | null) => {
        if (cancelled || !Array.isArray(data)) return;
        const map: Record<string, string> = {};
        for (const s of data) {
          // Canonicalized: a PR opened from a Claude worktree belongs to the parent
          // project, and the slug lookup above already includes those sessions.
          const session = { ...s, projectName: canonicalizeDirName(s.projectName) };
          if (!isProjectSession(session, usageDirName, usageHomeKey)) continue;
          for (const pr of s.prs ?? []) {
            if (pr?.repo && typeof pr.number === "number") {
              map[`${pr.repo}#${pr.number}`] = s.sessionId;
            }
          }
        }
        if (!cancelled) setPrSessionLinks(map);
      })
      .catch(() => {
        // Silent — the cross-link is additive; the strip renders without it.
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.slug]);

  const openInVSCode = () => {
    window.open(`vscode://file/${project.path.replace(/\\/g, "/")}`, "_blank");
  };

  const openInTerminal = () => {
    window.open(`wt.exe -d "${project.path}"`, "_blank");
  };

  const hasInsights = !!(
    (project.insights?.total ?? 0) > 0 ||
    project.worktrees?.some((wt) => (wt.insights?.total ?? 0) > 0)
  );
  const hasSessions = !!(project.claude && project.claude.sessionCount > 0);
  // Turning the feature off in Settings must remove the tab, not just 503 its
  // API — otherwise the tab renders an error panel the user cannot act on.
  const engagementEnabled = useEngagementReportEnabled();
  const hasBoard = !!(project.board && project.board.total > 0);
  const hasOps_ = hasOps(deriveOpsSummary(project));
  const hasConfig = !!(project.hooks || project.mcpServers || project.cicd);
  const hasGsdPlanning = !!(project.gsdPlanning && project.gsdPlanning.totalPhases > 0);
  const hasConfigLint = !!project.configLint;
  const launcherEnabled = useWorkflowLauncherEnabled();

  // Hot Files / Errors / Patterns read real ~/.claude JSONL keyed on the fake
  // C:\dev\<slug> path, so they render empty for a demo project. Hide them —
  // mirroring SessionDetailView's demo-tab suppression. Efficiency stays: its
  // route carries a demo guard and renders a structured report.
  const isDemoProject = project.demo === true;
  const showSessionAnalysisTabs = hasSessions && !isDemoProject;

  // Deep-link guard: a bookmarked/shared `?tab=hot-files|errors|patterns` (or a
  // stale query string after enabling demo mode) still initializes activeTab to
  // that value even when the tab button is hidden — and the content branch would
  // otherwise render the empty panel this suppression is meant to hide. Fall
  // back to Overview whenever the active session-analysis tab isn't shown.
  useEffect(() => {
    if (!showSessionAnalysisTabs && SESSION_ANALYSIS_TABS.has(activeTab)) {
      handleTabChange("overview");
    }
  }, [showSessionAnalysisTabs, activeTab, handleTabChange]);

  const tabs: { key: TabKey; label: string }[] = [
    { key: "overview",    label: "Overview" },
    { key: "context",     label: "Context" },
    { key: "todos",       label: `TODOs${todos ? ` (${todos.pending})` : ""}` },
    ...(hasSessions     ? [{ key: "sessions"     as TabKey, label: "Sessions"     }] : []),
    ...(hasSessions     ? [{ key: "costs"        as TabKey, label: "Costs"        }] : []),
    ...(hasSessions && engagementEnabled
      ? [{ key: "timecard" as TabKey, label: "Timecard" }] : []),
    // Always show Manual Steps (like TODOs) so the Archived disclosure stays
    // reachable even after every active entry has been moved to the archive.
    { key: "manual-steps", label: "Manual Steps" },
    ...(hasInsights     ? [{ key: "insights"     as TabKey, label: "Insights"     }] : []),
    ...(hasBoard        ? [{ key: "board"        as TabKey, label: `Board${project.board ? ` (${project.board.total})` : ""}` }] : []),
    ...(hasOps_         ? [{ key: "ops"          as TabKey, label: "Ops" }] : []),
    { key: "memory",      label: "Memory" },
    ...(hasGsdPlanning   ? [{ key: "planning"     as TabKey, label: "Planning"    }] : []),
    { key: "agents",      label: "Agents" },
    { key: "skills",      label: "Skills" },
    ...(hasSessions ? [{ key: "efficiency"   as TabKey, label: "Efficiency"   }] : []),
    ...(showSessionAnalysisTabs ? [{ key: "hot-files"   as TabKey, label: "Hot Files"    }] : []),
    ...(showSessionAnalysisTabs ? [{ key: "errors"      as TabKey, label: "Errors"       }] : []),
    ...(showSessionAnalysisTabs ? [{ key: "patterns"    as TabKey, label: "Patterns"     }] : []),
    ...(hasConfig       ? [{ key: "config"       as TabKey, label: "Config"       }] : []),
    ...(hasConfigHistory ? [{ key: "config-history" as TabKey, label: "Config History" }] : []),
    ...(hasConfigLint   ? [{ key: "config-lint"  as TabKey, label: "Config Lint"  }] : []),
  ];

  const actionBtn = (label: string, icon: React.ReactNode, onClick: () => void, href?: string) => {
    const style: React.CSSProperties = {
      display: "inline-flex", alignItems: "center", gap: "5px",
      padding: "5px 10px",
      fontSize: "0.71rem", fontFamily: "var(--font-body)",
      color: "var(--text-secondary)",
      background: "var(--bg-surface)",
      border: "1px solid var(--border-subtle)",
      borderRadius: "var(--radius)",
      cursor: "pointer", lineHeight: 1,
      textDecoration: "none",
      transition: "color 0.1s, border-color 0.1s",
    };
    const hoverIn = (e: React.MouseEvent) => {
      (e.currentTarget as HTMLElement).style.color = "var(--text-primary)";
      (e.currentTarget as HTMLElement).style.borderColor = "var(--border-default)";
    };
    const hoverOut = (e: React.MouseEvent) => {
      (e.currentTarget as HTMLElement).style.color = "var(--text-secondary)";
      (e.currentTarget as HTMLElement).style.borderColor = "var(--border-subtle)";
    };
    if (href) {
      return (
        <a key={label} href={href} target="_blank" rel="noopener noreferrer"
          style={style} onMouseEnter={hoverIn} onMouseLeave={hoverOut}
        >
          {icon} {label}
        </a>
      );
    }
    return (
      <button key={label} onClick={onClick}
        style={style} onMouseEnter={hoverIn} onMouseLeave={hoverOut}
      >
        {icon} {label}
      </button>
    );
  };

  const techChips: string[] = [
    project.framework ? `${project.framework}${project.frameworkVersion ? ` ${project.frameworkVersion}` : ""}` : null,
    project.orm ?? null,
    project.styling ?? null,
    project.monorepoType ?? null,
    project.database?.type ?? null,
    (project.dockerPorts?.length ?? 0) > 0 ? "Docker" : null,
  ].filter((t): t is string => t !== null);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0" }}>

      {/* ── Nav row ─────────────────────────────────────────────────────── */}
      <div style={{ display: "flex", alignItems: "center", gap: "8px", paddingBottom: "20px" }}>
        <Link
          href="/projects"
          style={{
            display: "inline-flex", alignItems: "center", gap: "4px",
            fontSize: "0.72rem", color: "var(--text-secondary)", textDecoration: "none",
          }}
        >
          <ArrowLeft style={{ width: "12px", height: "12px" }} />
          Projects
        </Link>
        <span style={{ fontSize: "0.72rem", color: "var(--border-default)" }}>/</span>
        <span style={{ fontSize: "0.72rem", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
          {project.name}
        </span>
      </div>

      {/* ── Header block ────────────────────────────────────────────────── */}
      <div style={{
        padding: "18px 24px",
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "var(--radius) var(--radius) 0 0",
        borderBottom: "none",
        display: "flex", flexDirection: "column", gap: "10px",
      }}>
        {/* Row 1: name + status + actions */}
        <div style={{ display: "flex", alignItems: "flex-start", gap: "12px", flexWrap: "wrap" }}>
          <h1 style={{
            fontSize: "1.15rem", fontWeight: 700,
            color: "var(--text-primary)", fontFamily: "var(--font-body)",
            letterSpacing: "-0.01em", margin: 0, flex: 1,
          }}>
            {project.name}
          </h1>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0, flexWrap: "wrap" }}>
            {project.group && <GroupLink group={project.group} />}
            <StatusSelector status={project.status} onSelect={onStatusChange} />
            <div style={{ display: "flex", gap: "4px" }}>
              {actionBtn("VS Code", <ExternalLink style={{ width: "10px", height: "10px" }} />, openInVSCode)}
              {actionBtn("Terminal", <Terminal style={{ width: "10px", height: "10px" }} />, openInTerminal)}
              {project.git?.remoteUrl && actionBtn(
                "GitHub",
                <Github style={{ width: "10px", height: "10px" }} />,
                () => {},
                project.git.remoteUrl
              )}
            </div>
          </div>
        </div>

        {/* Row 2: path */}
        <span style={{
          fontFamily: "var(--font-mono)", fontSize: "0.68rem",
          color: "var(--text-muted)",
        }}>
          {project.path}
        </span>

        {/* Row 3: tech chips */}
        {techChips.length > 0 && (
          <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
            {techChips.map((chip) => (
              <span key={chip} style={{
                fontFamily: "var(--font-mono)", fontSize: "0.65rem",
                color: "var(--text-muted)",
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                borderRadius: "3px", padding: "2px 6px",
              }}>
                {chip}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* ── Quick-launch strip ──────────────────────────────────────────── */}
      {launcherEnabled && (
        <div style={{
          padding: "10px 24px",
          background: "var(--bg-surface)",
          borderLeft: "1px solid var(--border-subtle)",
          borderRight: "1px solid var(--border-subtle)",
          borderTop: "1px solid var(--border-subtle)",
        }}>
          <LauncherChips
            projectPath={project.path}
            projectName={project.name}
            label="Quick Launch"
          />
        </div>
      )}

      {/* ── Tab section ─────────────────────────────────────────────────── */}
      <div style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        borderTop: "1px solid var(--border-default)",
        borderRadius: "0 0 var(--radius) var(--radius)",
        overflow: "hidden",
      }}>
        {/* Tab bar */}
        <div style={{
          display: "flex", alignItems: "center",
          padding: "0 4px",
          borderBottom: "1px solid var(--border-subtle)",
        }}>
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => handleTabChange(tab.key)}
              style={{
                padding: "10px 14px",
                fontSize: "0.72rem", fontFamily: "var(--font-body)",
                letterSpacing: "0.03em",
                fontWeight: activeTab === tab.key ? 600 : 400,
                color: activeTab === tab.key ? "var(--text-primary)" : "var(--text-secondary)",
                background: "transparent", border: "none",
                borderBottom: activeTab === tab.key
                  ? "2px solid var(--accent)"
                  : "2px solid transparent",
                cursor: "pointer", lineHeight: 1,
                transition: "color 0.1s",
                marginBottom: "-1px",
                whiteSpace: "nowrap",
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div style={{ padding: "20px 24px" }}>

          {/* ── OVERVIEW ──────────────────────────────────────────────── */}
          {activeTab === "overview" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
              <DevServerControl
                slug={project.slug}
                projectPath={project.path}
                devPort={devPort}
              />

              {project.worktrees && project.worktrees.length > 0 && (
                <WorktreePanel
                  slug={project.slug}
                  devPort={devPort}
                  worktrees={project.worktrees}
                />
              )}

              {/* Git */}
              {project.git && (
                <div>
                  <SectionHeader label="Git" />
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <GitBranch style={{ width: "13px", height: "13px", color: "var(--text-muted)", flexShrink: 0 }} />
                      <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.85rem", color: "var(--text-primary)", fontWeight: 600 }}>
                        {project.git.branch}
                      </span>
                      {project.git.isDirty && (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", color: "var(--accent)", fontSize: "0.72rem", fontFamily: "var(--font-mono)" }}>
                          <AlertCircle style={{ width: "11px", height: "11px" }} />
                          {project.git.uncommittedCount} uncommitted
                        </span>
                      )}
                      {project.git.remoteUrl && (
                        <a href={project.git.remoteUrl} target="_blank" rel="noopener noreferrer"
                          style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "0.68rem", color: "var(--text-muted)", textDecoration: "none" }}
                          onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.color = "var(--text-secondary)")}
                          onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.color = "var(--text-muted)")}
                        >
                          <Github style={{ width: "11px", height: "11px" }} />
                          GitHub
                        </a>
                      )}
                    </div>
                    {project.git.lastCommitMessage && (
                      <div style={{ display: "flex", alignItems: "center", gap: "10px", paddingLeft: "23px" }}>
                        <span style={{ fontSize: "0.78rem", color: "var(--text-secondary)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {project.git.lastCommitMessage}
                        </span>
                        {project.git.lastCommitDate && (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "0.68rem", color: "var(--text-muted)", flexShrink: 0 }}>
                            <Clock style={{ width: "10px", height: "10px" }} />
                            {formatDistanceToNow(new Date(project.git.lastCommitDate), { addSuffix: true })}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* GitHub activity — open PRs / CI / last push (Phase 4). Quiet
                  when gh is unavailable or the remote isn't GitHub. */}
              {githubActivity?.available && (
                <div>
                  <SectionHeader label="GitHub" />
                  <GithubActivityStrip activity={githubActivity} prSessionLinks={prSessionLinks} />
                </div>
              )}

              {/* Git Activity (Claude-driven commits/pushes per branch) */}
              <GitActivityPanel slug={project.slug} />

              {/* Infrastructure: ports + database + services */}
              {(devPort || project.dbPort || project.dockerPorts.length > 0 || project.database || project.externalServices.length > 0) && (
                <div>
                  <SectionHeader label="Infrastructure" />
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "20px" }}>

                    {/* Ports */}
                    {(devPort || project.dbPort || project.dockerPorts.length > 0) && (
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "8px" }}>
                          <Network style={{ width: "12px", height: "12px", color: "var(--text-muted)" }} />
                          <span style={{ fontSize: "0.68rem", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-body)" }}>
                            Ports
                          </span>
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                          <InfoRow label="Dev">
                            <PortEditor
                              slug={project.slug}
                              currentPort={devPort}
                              onPortChange={(p) => setDevPort(p ?? undefined)}
                            />
                          </InfoRow>
                          {project.dbPort && (
                            <InfoRow label="Database">:{project.dbPort}</InfoRow>
                          )}
                          {project.dockerPorts.map((dp, i) => (
                            <InfoRow key={i} label={`Docker ${dp.service}`}>
                              :{dp.host}
                            </InfoRow>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Database */}
                    {project.database && (
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "8px" }}>
                          <Database style={{ width: "12px", height: "12px", color: "var(--text-muted)" }} />
                          <span style={{ fontSize: "0.68rem", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-body)" }}>
                            Database
                          </span>
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                          <InfoRow label="Type">{project.database.type}</InfoRow>
                          <InfoRow label="Host">{project.database.host}</InfoRow>
                          <InfoRow label="Port">{project.database.port}</InfoRow>
                          <InfoRow label="Name">{project.database.name}</InfoRow>
                        </div>
                      </div>
                    )}

                    {/* External services */}
                    {project.externalServices.length > 0 && (
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "8px" }}>
                          <Globe style={{ width: "12px", height: "12px", color: "var(--text-muted)" }} />
                          <span style={{ fontSize: "0.68rem", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-body)" }}>
                            Services
                          </span>
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                          {project.externalServices.map((svc) => (
                            <span key={svc} style={{
                              fontFamily: "var(--font-mono)", fontSize: "0.68rem",
                              color: "var(--text-secondary)",
                              background: "var(--bg-elevated)",
                              border: "1px solid var(--border-subtle)",
                              borderRadius: "3px", padding: "2px 6px",
                            }}>
                              {svc}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ── CONTEXT ───────────────────────────────────────────────── */}
          {activeTab === "context" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
              {/* Optional chain guards against the HMR/cache-transition
                  window where a pre-Phase-7 cached scan still in memory
                  may not have populated this field. The TypeScript "required"
                  contract holds for fresh scans; runtime defensive guard
                  costs nothing and avoids a hard crash on hot-reload. */}
              {project.claudeMdAudit && (
                <ClaudeMdAuditPanel audit={project.claudeMdAudit} />
              )}
              <ContextBudgetPanel slug={project.slug} />
              {project.claude?.claudeMdSummary ? (
                <div>
                  <SectionHeader label="CLAUDE.md preview" />
                  <MarkdownContent content={project.claude.claudeMdSummary} />
                </div>
              ) : (
                !project.claudeMdAudit?.hasClaudeMd && (
                  <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", textAlign: "center", padding: "48px 0", margin: 0 }}>
                    No CLAUDE.md found for this project.
                  </p>
                )
              )}
            </div>
          )}

          {/* ── TODOS ─────────────────────────────────────────────────── */}
          {activeTab === "todos" && (
            <div>
              {todos ? (
                <TodoList todos={todos} slug={project.slug} onChange={setTodos} worktrees={project.worktrees} />
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                  <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", margin: 0 }}>
                    No TODO items found. Add one below to create <code style={{ fontFamily: "var(--font-mono)", fontSize: "0.85em", color: "var(--accent)", background: "var(--accent-bg)", padding: "1px 4px", borderRadius: "3px" }}>TODO.md</code>.
                  </p>
                  <AddTodoForm slug={project.slug} onAddedAction={setTodos} />
                  {project.worktrees?.some((wt) => wt.todos) && (
                    <TodoList
                      todos={{ total: 0, completed: 0, pending: 0, items: [] }}
                      worktrees={project.worktrees}
                    />
                  )}
                </div>
              )}
              {todos && (
                <ArchiveFinishedButton
                  kind="todos"
                  slug={project.slug}
                  onArchived={(r) => { setTodos(r.todos); setArchiveRuns((n) => n + 1); }}
                />
              )}
              <ArchivedDisclosure key={archiveRuns} kind="todos" slug={project.slug} />
            </div>
          )}

          {/* ── SESSIONS ──────────────────────────────────────────────── */}
          {activeTab === "sessions" && (
            <ProjectSessions usageDirName={project.usageDirName} usageHomeKey={project.usageHomeKey} />
          )}

          {/* ── MANUAL STEPS ──────────────────────────────────────────── */}
          {activeTab === "manual-steps" && (
            <div>
              {project.manualSteps || project.worktrees?.some((wt) => wt.manualSteps) ? (
                <ManualStepsList
                  key={archiveRuns}
                  slug={project.slug}
                  initialData={archivedSteps ?? project.manualSteps ?? { entries: [], totalSteps: 0, completedSteps: 0, pendingSteps: 0 }}
                  worktrees={project.worktrees}
                />
              ) : (
                <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", textAlign: "center", padding: "48px 0", margin: 0 }}>
                  No MANUAL_STEPS.md found for this project.
                </p>
              )}
              {project.manualSteps && (
                <ArchiveFinishedButton
                  kind="manual-steps"
                  slug={project.slug}
                  onArchived={(r) => { setArchivedSteps(r.manualSteps ?? null); setArchiveRuns((n) => n + 1); }}
                />
              )}
              <ArchivedDisclosure key={archiveRuns} kind="manual-steps" slug={project.slug} />
            </div>
          )}

          {/* ── INSIGHTS ──────────────────────────────────────────────── */}
          {activeTab === "insights" && (
            <InsightsTab slug={project.slug} worktrees={project.worktrees} />
          )}

          {/* ── COSTS ─────────────────────────────────────────────────── */}
          {activeTab === "costs" && (
            <CostsTab usageSlug={project.usageSlug} usageDirName={project.usageDirName} usageHomeKey={project.usageHomeKey} />
          )}

          {/* ── TIMECARD ──────────────────────────────────────────────── */}
          {/* Scoped by usageSlug, not the route slug: the engagement query
              keys turns on the encoded conversation dir the way the usage
              module does, so passing `project.slug` would silently match
              nothing on any project whose route slug differs. */}
          {activeTab === "timecard" && (
            <EngagementDashboard project={project.usageDirName} home={project.usageHomeKey} />
          )}

          {/* ── BOARD ─────────────────────────────────────────────────── */}
          {activeTab === "board" && (
            <BoardTab slug={project.slug} board={project.board} />
          )}

          {/* ── OPS ───────────────────────────────────────────────────── */}
          {activeTab === "ops" && <OpsPanel project={project} />}

          {/* ── MEMORY ────────────────────────────────────────────────── */}
          {activeTab === "memory" && (
            <MemoryTab slug={project.slug} />
          )}

          {/* ── PLANNING ─────────────────────────────────────────────── */}
          {activeTab === "planning" && (
            <GsdPlanningTab slug={project.slug} />
          )}

          {/* ── AGENTS ───────────────────────────────────────────────── */}
          {activeTab === "agents" && (
            <ProjectAgentsTab slug={project.slug} />
          )}

          {/* ── SKILLS ───────────────────────────────────────────────── */}
          {activeTab === "skills" && (
            <ProjectSkillsTab slug={project.slug} />
          )}

          {/* ── EFFICIENCY ───────────────────────────────────────────── */}
          {activeTab === "efficiency" && (
            <EfficiencyTab slug={project.slug} />
          )}

          {/* ── HOT FILES ────────────────────────────────────────────── */}
          {activeTab === "hot-files" && showSessionAnalysisTabs && (
            <HotFilesPanel slug={project.slug} />
          )}

          {/* ── ERRORS ───────────────────────────────────────────────── */}
          {activeTab === "errors" && showSessionAnalysisTabs && (
            <ErrorPropagationMap slug={project.slug} />
          )}

          {/* ── PATTERNS ─────────────────────────────────────────────── */}
          {activeTab === "patterns" && showSessionAnalysisTabs && (
            <PatternsPanel slug={project.slug} />
          )}

          {/* ── CONFIG ───────────────────────────────────────────────── */}
          {activeTab === "config" && (
            <ProjectConfigTab project={project} />
          )}

          {/* ── CONFIG HISTORY ───────────────────────────────────────── */}
          {activeTab === "config-history" && (
            <ConfigHistoryTab projectSlug={project.slug} projectPath={project.path} />
          )}

          {/* ── CONFIG LINT ──────────────────────────────────────────── */}
          {activeTab === "config-lint" && project.configLint && (
            <ConfigLintPanel report={project.configLint} projectSlug={project.slug} />
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The way back from a member page to its group. The dashboard card's `N loc`
 * chip was the only route to `/group/<slug>` before this; a member page
 * reached by URL or from a session had no sign it belonged to a group.
 * A real `<Link>`, unlike the card chip: the header is not inside an anchor.
 */
function GroupLink({ group }: { group: ProjectGroupRef }) {
  return (
    <Link
      href={`/group/${group.slug}`}
      title={`${group.name} is checked out in ${group.memberCount} locations — open the group view`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "4px",
        fontSize: "0.68rem",
        fontFamily: "var(--font-mono)",
        color: "var(--info)",
        background: "var(--info-bg)",
        padding: "2px 7px",
        borderRadius: "3px",
        textDecoration: "none",
        whiteSpace: "nowrap",
      }}
    >
      <Layers style={{ width: "10px", height: "10px" }} />
      {group.memberCount} loc · {group.name}
    </Link>
  );
}
