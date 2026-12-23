import { NextRequest, NextResponse } from "next/server";
import { loadPluginRollup } from "@/lib/data/pluginRollup";
import { demoMode } from "@/lib/demo/demoMode";
import { getModAccess } from "@/lib/plugins/claudeCli";
import { pluginId } from "@/lib/plugins/shared";

/** What one mod's code uses. `id` is looked up in Minder's list; a path is never accepted. */
export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });

  const row = (await loadPluginRollup()).find((r) => r.mod && pluginId(r.plugin) === id);
  if (!row?.plugin.installPath) {
    return NextResponse.json({ error: "No mod with that id" }, { status: 404 });
  }
  if (await demoMode()) {
    const { demoModAccess } = await import("@/lib/demo/plugins");
    return NextResponse.json(demoModAccess());
  }
  return NextResponse.json(await getModAccess(row.plugin.installPath));
}
