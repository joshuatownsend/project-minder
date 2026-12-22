"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Search, Box, ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useModAccess, usePlugins } from "@/hooks/usePlugins";
import { filterPluginRows, pluginId, webUrl, type PluginFilter, type PluginOrigin } from "@/lib/plugins/shared";
import { ApplyUnitButton } from "./ApplyUnitButton";
import type { PluginRollupRow } from "@/hooks/usePlugins";
import type { LintFinding } from "@/lib/types";
import { LintCountChip } from "@/components/ui/LintCountChip";
import { useLintFindings } from "@/hooks/useLintFindings";

const SORT_OPTIONS = [
  { value: "name", label: "Name" },
  { value: "invocations", label: "Invocations" },
] as const;
type SortBy = (typeof SORT_OPTIONS)[number]["value"];

const FILTER_OPTIONS: Array<{ value: PluginFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "mods", label: "Mods" },
  { value: "builtin", label: "Built-in" },
];

/** Claude Code's own id suffixes mean little to a reader. */
const ORIGIN_LABELS: Record<Exclude<PluginOrigin, "marketplace">, string> = {
  "skills-dir": "skills folder",
  synced: "claude.ai",
  builtin: "built-in",
  inline: "this session only",
};

function pluginRowKey(row: PluginRollupRow): string {
  return pluginId(row.plugin);
}

export function PluginsBrowser() {
  const [rawQuery, setRawQuery] = useState("");
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("name");
  const [filter, setFilter] = useState<PluginFilter>("all");
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const parentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setQuery(rawQuery), 300);
    return () => clearTimeout(t);
  }, [rawQuery]);

  const { data: plugins, cli, loading, error } = usePlugins();
  const { findingsByFile } = useLintFindings();

  const sorted = useMemo(
    () =>
      filterPluginRows(plugins, filter, query).sort((a, b) => {
        if (sortBy === "invocations") return b.totalInvocations - a.totalInvocations;
        return displayNameOf(a).localeCompare(displayNameOf(b));
      }),
    [plugins, filter, query, sortBy],
  );
  const modCount = sorted.filter((r) => r.mod).length;
  const modsStopped = plugins.some((r) => r.mod?.stopped);

  const virtualizer = useVirtualizer({
    count: sorted.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 56,
    overscan: 6,
    getItemKey: (i) => pluginRowKey(sorted[i]),
  });

  function toggleExpand(key: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <header style={{ display: "flex", alignItems: "center", gap: "10px" }}>
        <Box style={{ width: "14px", height: "14px", color: "var(--text-muted)" }} />
        <h1
          style={{
            fontSize: "0.72rem",
            fontWeight: 600,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            color: "var(--text-secondary)",
            fontFamily: "var(--font-body)",
            margin: 0,
          }}
        >
          Plugins
        </h1>
      </header>

      {/* Filters */}
      <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
        <div style={{ position: "relative", flex: 1, maxWidth: "340px" }}>
          <Search
            style={{
              position: "absolute",
              left: "8px",
              top: "50%",
              transform: "translateY(-50%)",
              width: "12px",
              height: "12px",
              color: "var(--text-muted)",
              pointerEvents: "none",
            }}
          />
          <input
            value={rawQuery}
            onChange={(e) => setRawQuery(e.target.value)}
            placeholder="Search plugins…"
            style={{
              width: "100%",
              padding: "6px 8px 6px 26px",
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius)",
              fontSize: "0.78rem",
              fontFamily: "var(--font-body)",
              color: "var(--text-primary)",
              outline: "none",
            }}
          />
        </div>

        <div role="group" aria-label="Filter plugins" style={{ display: "flex", gap: "4px" }}>
          {FILTER_OPTIONS.map((o) => {
            const active = filter === o.value;
            return (
              <button
                key={o.value}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(o.value)}
                style={{
                  padding: "5px 10px",
                  background: active ? "var(--surface-3, var(--surface-2))" : "transparent",
                  border: `1px solid ${active ? "var(--text-muted)" : "var(--border)"}`,
                  borderRadius: "var(--radius)",
                  fontSize: "0.75rem",
                  fontFamily: "var(--font-body)",
                  color: active ? "var(--text-primary)" : "var(--text-secondary)",
                  cursor: "pointer",
                }}
              >
                {o.label}
              </button>
            );
          })}
        </div>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as SortBy)}
          style={{
            padding: "5px 8px",
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            borderRadius: "var(--radius)",
            fontSize: "0.75rem",
            fontFamily: "var(--font-body)",
            color: "var(--text-secondary)",
            cursor: "pointer",
          }}
        >
          {SORT_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              Sort: {o.label}
            </option>
          ))}
        </select>

        <span
          style={{
            marginLeft: "auto",
            fontSize: "0.72rem",
            color: "var(--text-muted)",
            fontFamily: "var(--font-mono)",
          }}
        >
          {!loading && !error && plural(sorted.length, "plugin")}
          {filter === "all" && modCount > 0 && ` · ${plural(modCount, "mod")}`}
        </span>
      </div>

      {error && (
        <div
          style={{
            padding: "8px 12px",
            background: "var(--error-bg, #2a0000)",
            borderRadius: "var(--radius)",
            fontSize: "0.78rem",
            color: "var(--error, #f87171)",
          }}
        >
          {error}
        </div>
      )}

      {!loading && !error && cli && !cli.available && (
        <p style={{ ...detailText, color: "var(--text-muted)", margin: 0 }}>
          {cli.reason === "not-found"
            ? "The claude command wasn't found, so some built-in plugins and what mods use can't be shown."
            : "The claude command didn't answer, so some built-in plugins may be missing. Reload the page in a minute to try again."}
        </p>
      )}
      {modsStopped && (
        <p style={{ ...detailText, color: "var(--text-muted)", margin: 0 }}>
          Your mods aren&apos;t running, because <code>disableAllHooks</code> is on in ~/.claude/settings.json.
        </p>
      )}

      {loading ? (
        <LoadingSkeleton />
      ) : error ? null : sorted.length === 0 ? (
        <Empty query={query} filter={filter} />
      ) : (
        <div ref={parentRef} style={{ overflowY: "auto", maxHeight: "70vh" }}>
          <div style={{ height: `${virtualizer.getTotalSize()}px`, position: "relative" }}>
            {virtualizer.getVirtualItems().map((vItem) => {
              const row = sorted[vItem.index];
              const rowKey = pluginRowKey(row);
              const expanded = expandedIds.has(rowKey);
              return (
                <div
                  key={vItem.key}
                  data-index={vItem.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vItem.start}px)`,
                    borderBottom: "1px solid var(--border-subtle)",
                  }}
                >
                  <PluginRow
                    row={row}
                    expanded={expanded}
                    onToggle={() => toggleExpand(rowKey)}
                    lintFindings={findingsByFile.get(
                      row.plugin.installPath ?? `plugin:${row.plugin.name}@${row.plugin.marketplace}`
                    ) ?? []}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

const detailText = { fontSize: "0.72rem", color: "var(--text-secondary)", lineHeight: 1.5 } as const;

function displayNameOf(row: PluginRollupRow): string {
  return row.displayName ?? row.plugin.name;
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n !== 1 ? "s" : ""}`;
}

/** What the mod's code uses, as `claude plugin validate` reports it. */
function ModAccessPanel({ id }: { id: string }) {
  const { access, pending } = useModAccess(id);
  if (pending) {
    return (
      <span data-loading="true" style={{ ...detailText, color: "var(--text-muted)" }}>
        Checking what this mod uses…
      </span>
    );
  }
  if (!access.available) {
    return (
      <span style={{ ...detailText, color: "var(--text-muted)" }}>
        {access.reason === "not-found"
          ? "Install the claude command to see what this mod uses."
          : "Claude Code couldn't report what this mod uses."}
      </span>
    );
  }
  const lines: Array<[string, string[]]> = [
    ["Can block or change", access.gates],
    ["Contacts", access.hosts],
    ["Environment variables", access.env],
    ["Adds commands", access.commands.map((c) => `/${c}`)],
    ["Adds tools", access.tools],
    ["Runs on", access.events],
    ["Calls", access.calls],
  ];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
      {access.summary.length > 0 && (
        <ul style={{ ...detailText, margin: 0, paddingLeft: "16px", listStyle: "disc" }}>
          {access.summary.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      )}
      {lines
        .filter(([, values]) => values.length > 0)
        .map(([label, values]) => (
          <div key={label} style={detailText}>
            <span style={{ color: "var(--text-muted)" }}>{label}: </span>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.68rem", overflowWrap: "anywhere" }}>
              {values.join(", ")}
            </span>
          </div>
        ))}
    </div>
  );
}

function PluginRow({
  row,
  expanded,
  onToggle,
  lintFindings = [],
}: {
  row: PluginRollupRow;
  expanded: boolean;
  onToggle: () => void;
  lintFindings?: LintFinding[];
}) {
  const { plugin, origin, agentCount, skillCount, mcpServerCount, totalInvocations } = row;
  const repoUrl = webUrl(plugin.pluginRepoUrl);
  // Only marketplace plugins are in the catalog, so only their counts can link to it.
  const inCatalog = origin === "marketplace";
  const ownParts = [
    agentCount > 0 && plural(agentCount, "agent"),
    skillCount > 0 && plural(skillCount, "skill"),
    mcpServerCount > 0 && plural(mcpServerCount, "MCP server"),
  ].filter(Boolean);
  const status: PluginStatus = plugin.blocked
    ? "blocked"
    : row.shadowed || (plugin.enabled && row.mod?.stopped)
    ? "not loaded"
    : plugin.enabled
    ? "enabled"
    : "disabled";

  return (
    <div style={{ padding: "10px 0" }}>
      <div
        style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer" }}
        onClick={onToggle}
      >
        <span style={{ color: "var(--text-muted)", flexShrink: 0 }}>
          {expanded ? (
            <ChevronDown style={{ width: "12px", height: "12px" }} />
          ) : (
            <ChevronRight style={{ width: "12px", height: "12px" }} />
          )}
        </span>

        <span
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: "0.82rem",
            fontWeight: 600,
            color: "var(--text-primary)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {displayNameOf(row)}
          {row.description && (
            <span style={{ marginLeft: "8px", fontSize: "0.72rem", fontWeight: 400, color: "var(--text-muted)" }}>
              {row.description}
            </span>
          )}
        </span>

        {row.mod && (
          <span
            title="Runs its own code inside Claude Code"
            style={{
              fontSize: "0.6rem",
              fontFamily: "var(--font-mono)",
              padding: "1px 5px",
              color: "var(--accent)",
              border: "1px solid var(--accent)",
              borderRadius: "3px",
              flexShrink: 0,
            }}
          >
            mod
          </span>
        )}

        {plugin.marketplace && (
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "0.62rem",
              color: "var(--text-muted)",
              flexShrink: 0,
            }}
          >
            {origin === "marketplace" ? plugin.marketplace : ORIGIN_LABELS[origin]}
          </span>
        )}

        {plugin.version && (
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "0.62rem",
              color: "var(--text-muted)",
              flexShrink: 0,
            }}
          >
            v{plugin.version}
          </span>
        )}

        {(agentCount > 0 || skillCount > 0 || mcpServerCount > 0) && (
          <span
            style={{
              fontSize: "0.68rem",
              fontFamily: "var(--font-mono)",
              color: "var(--text-muted)",
              flexShrink: 0,
            }}
          >
            {[
              agentCount > 0 && `${agentCount}a`,
              skillCount > 0 && `${skillCount}s`,
              mcpServerCount > 0 && `${mcpServerCount}m`,
            ].filter(Boolean).join(" · ")}
          </span>
        )}

        {totalInvocations > 0 && (
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "0.65rem",
              fontWeight: 600,
              padding: "1px 6px",
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              borderRadius: "3px",
              color: "var(--text-secondary)",
              flexShrink: 0,
            }}
          >
            {totalInvocations.toLocaleString()}×
          </span>
        )}

        <StatusPill status={status} />

        <LintCountChip findings={lintFindings} />

        {/* The others exist only on this machine or account; a project can't enable them for anyone else. */}
        {plugin.enabled && origin === "marketplace" && (
          <ApplyUnitButton
            unit={{
              kind: "plugin",
              key: plugin.marketplace
                ? `${plugin.name}@${plugin.marketplace}`
                : plugin.name,
            }}
            source={{ kind: "user" }}
            compact
          />
        )}
      </div>

      {expanded && (
        <div
          style={{
            paddingLeft: "20px",
            paddingTop: "8px",
            paddingBottom: "8px",
            display: "flex",
            flexDirection: "column",
            gap: "6px",
          }}
        >
          {row.description && <div style={detailText}>{row.description}</div>}
          {row.notes?.map((note) => (
            <div key={note} style={detailText}>
              {note}
            </div>
          ))}
          {row.mod && (
            <>
              <div style={detailText}>
                This mod runs with your permissions and outside the sandbox. The list below shows what its code uses,
                not a limit on what it can do.
              </div>
              <ModAccessPanel id={pluginId(plugin)} />
            </>
          )}
          {row.sourceLabel && <div style={detailText}>From {row.sourceLabel} on claude.ai</div>}
          {!inCatalog && ownParts.length > 0 && <div style={detailText}>Includes {ownParts.join(", ")}</div>}
          {!inCatalog && plugin.installPath && (
            <div style={{ ...detailText, fontFamily: "var(--font-mono)", fontSize: "0.66rem", color: "var(--text-muted)", overflowWrap: "anywhere" }}>
              {plugin.installPath}
            </div>
          )}
          {inCatalog && agentCount > 0 && (
            <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)" }}>
              <Link
                href={`/agents?source=plugin&q=${encodeURIComponent(plugin.name)}`}
                style={{ color: "var(--info)", textDecoration: "none" }}
              >
                {agentCount} agent{agentCount !== 1 ? "s" : ""}
              </Link>
            </div>
          )}
          {inCatalog && skillCount > 0 && (
            <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)" }}>
              <Link
                href={`/skills?source=plugin&q=${encodeURIComponent(plugin.name)}`}
                style={{ color: "var(--info)", textDecoration: "none" }}
              >
                {skillCount} skill{skillCount !== 1 ? "s" : ""}
              </Link>
            </div>
          )}
          {inCatalog && mcpServerCount > 0 && (
            <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)" }}>
              <Link
                href={`/config?type=mcp`}
                style={{ color: "var(--info)", textDecoration: "none" }}
              >
                {mcpServerCount} MCP server{mcpServerCount !== 1 ? "s" : ""}
              </Link>
            </div>
          )}
          {repoUrl && (
            <a
              href={repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                fontSize: "0.68rem",
                color: "var(--text-muted)",
                textDecoration: "none",
              }}
            >
              <ExternalLink style={{ width: "10px", height: "10px" }} />
              Source
            </a>
          )}
          {inCatalog && !row.mod && agentCount === 0 && skillCount === 0 && mcpServerCount === 0 && (
            <span style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>
              No indexed catalog entries
            </span>
          )}
          {origin === "builtin" && (
            <span style={{ ...detailText, color: "var(--text-muted)" }}>Ships with Claude Code</span>
          )}
        </div>
      )}
    </div>
  );
}

type PluginStatus = "enabled" | "disabled" | "blocked" | "not loaded";

function StatusPill({ status }: { status: PluginStatus }) {
  const colors = {
    enabled: { bg: "var(--success-bg, #002a00)", text: "var(--success, #4ade80)" },
    disabled: { bg: "var(--surface-2)", text: "var(--text-muted)" },
    "not loaded": { bg: "var(--surface-2)", text: "var(--accent)" },
    blocked: { bg: "var(--error-bg, #2a0000)", text: "var(--error, #f87171)" },
  }[status];
  return (
    <span
      style={{
        fontSize: "0.6rem",
        fontFamily: "var(--font-mono)",
        padding: "1px 5px",
        background: colors.bg,
        color: colors.text,
        border: "1px solid var(--border)",
        borderRadius: "3px",
        flexShrink: 0,
      }}
    >
      {status}
    </span>
  );
}

// Marked HERE, on its own root, rather than by the caller. A local
// component that takes no props silently DROPS a `data-loading` passed
// to it, so the source reads correctly and the DOM does not — the same
// trap `Note` in HarnessConfigView fell into (Codex, PR #517). A
// component that IS a loading state should carry the marker itself.
function LoadingSkeleton() {
  return (
    <div data-loading="true" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
      {Array.from({ length: 6 }).map((_, i) => (
        <div
          key={i}
          style={{
            height: "48px",
            borderRadius: "var(--radius)",
            background: "var(--surface-2)",
            opacity: 1 - i * 0.12,
          }}
        />
      ))}
    </div>
  );
}

function Empty({ query, filter }: { query: string; filter: PluginFilter }) {
  return (
    <div
      style={{
        padding: "40px 0",
        textAlign: "center",
        color: "var(--text-muted)",
        fontSize: "0.8rem",
        fontFamily: "var(--font-body)",
      }}
    >
      {query ? `No plugins match "${query}"` : { all: "No plugins installed.", mods: "No mods installed.", builtin: "No built-in plugins to show." }[filter]}
    </div>
  );
}
