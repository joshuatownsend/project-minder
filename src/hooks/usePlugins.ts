"use client";

import { useEffect, useMemo, useState } from "react";
import type { PluginRollupRow } from "@/lib/data/pluginRollup";
import { mergeCliInfo, type ModAccess, type PluginCliInfo } from "@/lib/plugins/shared";
export type { PluginRollupRow };

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/**
 * Every plugin Minder can see. The files answer first; what only the `claude`
 * command knows (built-in plugins, load remarks) is merged in when it arrives.
 */
export function usePlugins() {
  const [rows, setRows] = useState<PluginRollupRow[]>([]);
  const [cli, setCli] = useState<PluginCliInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getJson<PluginRollupRow[]>("/api/plugins")
      .then((d) => active && setRows(d))
      .catch((err) => active && setError(err instanceof Error ? err.message : "fetch error"))
      .finally(() => active && setLoading(false));
    getJson<PluginCliInfo>("/api/plugins/cli")
      .then((d) => active && setCli(d))
      .catch(() => active && setCli({ available: false, reason: "failed" }));
    return () => {
      active = false;
    };
  }, []);

  // Built-ins alone would look like the whole list if the main request failed.
  const data = useMemo(
    () => (loading || error ? rows : mergeCliInfo(rows, cli)),
    [rows, cli, loading, error],
  );
  return { data, cli, loading, error };
}

/** What one mod's code uses. Runs `claude` on the server, so mount it only when shown. */
export function useModAccess(id: string): { access: ModAccess; pending: boolean } {
  const [access, setAccess] = useState<ModAccess>({ available: false, reason: "failed" });
  const [pending, setPending] = useState(true);
  useEffect(() => {
    let active = true;
    setPending(true);
    getJson<ModAccess>(`/api/plugins/access?id=${encodeURIComponent(id)}`)
      .then((d) => active && setAccess(d))
      .catch(() => active && setAccess({ available: false, reason: "failed" }))
      .finally(() => active && setPending(false));
    return () => {
      active = false;
    };
  }, [id]);
  return { access, pending };
}
