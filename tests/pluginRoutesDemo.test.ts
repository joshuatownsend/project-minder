import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { execFile } from "child_process";

vi.mock("server-only", () => ({}));
vi.mock("child_process", async (original) => ({
  ...(await original<typeof import("child_process")>()),
  execFile: vi.fn(),
}));
vi.mock("@/lib/data/pluginRollup", () => ({
  loadPluginRollup: async () => (await import("@/lib/demo/plugins")).demoUnregisteredPlugins().rows,
}));

import { GET as getAccess } from "@/app/api/plugins/access/route";
import { GET as getCli } from "@/app/api/plugins/cli/route";
import { demoUnregisteredPlugins } from "@/lib/demo/plugins";
import { pluginId } from "@/lib/plugins/shared";
import { preserveEnvVars } from "./_helpers/preserveEnv";

preserveEnvVars(["MINDER_DEMO"]);

const access = (query: string) => getAccess(new NextRequest(`http://localhost:4100/api/plugins/access${query}`));

describe("plugin routes in demo mode", () => {
  beforeEach(() => {
    process.env.MINDER_DEMO = "1";
    vi.mocked(execFile).mockClear();
  });

  it("serves fixtures without running the claude command", async () => {
    expect(await (await getCli()).json()).toMatchObject({ available: true });
    const mod = demoUnregisteredPlugins().rows.find((r) => r.mod)!;
    const res = await access(`?id=${encodeURIComponent(pluginId(mod.plugin))}`);
    expect(await res.json()).toMatchObject({ available: true });
    expect(execFile).not.toHaveBeenCalled();
  });

  it("refuses a missing id and anything that isn't a listed mod", async () => {
    expect((await access("")).status).toBe(400);
    expect((await access("?id=C%3A%5Cevil")).status).toBe(404);
  });
});
