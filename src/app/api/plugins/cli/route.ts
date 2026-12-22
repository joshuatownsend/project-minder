import { NextResponse } from "next/server";
import { getPluginCliInfo } from "@/lib/plugins/claudeCli";

/** What only the `claude` command knows. Separate from the list because it takes seconds. */
export async function GET() {
  return NextResponse.json(await getPluginCliInfo());
}
