import { NextRequest, NextResponse } from "next/server";
import { invalidateCache } from "@/lib/cache";
import { demoWriteBlock } from "@/lib/demo/demoWriteGuard";
import { archiveFinished } from "@/lib/planningArchiver";
import { findProjectPathBySlug } from "@/lib/projectPath";
import { wslGuardResponse } from "@/lib/wslRouteGuard";

/**
 * POST /api/projects/[slug]/archive-finished
 * `{kind: "todos" | "manual-steps", dryRun?: boolean}`: move finished work into
 * the companion archive file. A dry run only reports what would move.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const demoBlocked = await demoWriteBlock();
  if (demoBlocked) return demoBlocked;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const { kind, dryRun } = (body ?? {}) as { kind?: unknown; dryRun?: unknown };
  if (kind !== "todos" && kind !== "manual-steps") {
    return NextResponse.json({ error: 'kind must be "todos" or "manual-steps"' }, { status: 400 });
  }

  const { slug } = await params;
  const projectPath = await findProjectPathBySlug(slug);
  if (!projectPath) return NextResponse.json({ error: "Project not found" }, { status: 404 });
  const wslResp = await wslGuardResponse(projectPath);
  if (wslResp) return wslResp;

  try {
    const result = await archiveFinished(projectPath, kind, { dryRun: dryRun === true });
    if (result.moved > 0 && dryRun !== true) invalidateCache();
    return NextResponse.json(result);
  } catch {
    return NextResponse.json({ error: "Failed to archive finished items" }, { status: 500 });
  }
}
