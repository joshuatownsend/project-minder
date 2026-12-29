import { describe, it, expect } from "vitest";
import { parseAgentSettings, parseNameList } from "@/lib/indexer/agentSettings";
import { agentSettingLabels } from "@/lib/agentSettingLabels";
import { parseFrontmatter } from "@/lib/indexer/parseFrontmatter";

const fromYaml = (yaml: string) => parseAgentSettings(parseFrontmatter(`---\nname: a\n${yaml}\n---\nbody`).fm);

describe("parseAgentSettings", () => {
  it("reads the documented settings", () => {
    expect(
      fromYaml(
        [
          "disallowedTools: Write, Bash(git add, git push)",
          "permissionMode: plan",
          "maxTurns: 12",
          "autoCompactWindow: 150000",
          "skills: [one, two]",
          "omitClaudeMd: true",
          "background: 'false'",
          "effort: high",
          "isolation: worktree",
          "memory: user",
          "experimental:\n  cacheTtl: 1h",
        ].join("\n"),
      ),
    ).toEqual({
      disallowedTools: ["Write", "Bash(git add, git push)"],
      permissionMode: "plan",
      maxTurns: 12,
      autoCompactWindow: 150000,
      skills: ["one", "two"],
      omitClaudeMd: true,
      background: false,
      effort: "high",
      isolation: "worktree",
      memory: "user",
      cacheTtl: "1h",
    });
  });

  it("is undefined when nothing is declared, and drops unreadable values", () => {
    expect(fromYaml("model: opus")).toBeUndefined();
    expect(fromYaml("maxTurns: lots\nomitClaudeMd: perhaps\nskills: []\nexperimental:")).toBeUndefined();
  });

  it("keeps MCP server names but never their configs", () => {
    const s = fromYaml("mcpServers:\n  - slack\n  - db:\n      env:\n        TOKEN: SECRET");
    expect(s).toEqual({ mcpServers: ["slack", "db"] });
  });

  it("still splits a plain tools string", () => {
    expect(parseNameList("Read, Grep ,Bash")).toEqual(["Read", "Grep", "Bash"]);
    expect(parseNameList(undefined)).toBeUndefined();
  });
});

describe("agentSettingLabels", () => {
  it("tells an explicit false apart from an absent setting", () => {
    expect(agentSettingLabels({ source: "user", settings: { omitClaudeMd: false } })).toMatchObject([
      { label: "CLAUDE.md", value: "loaded" },
    ]);
    expect(agentSettingLabels({ source: "user", settings: { effort: "low" } })).toHaveLength(1);
    expect(agentSettingLabels({ source: "user" })).toEqual([]);
  });

  it("says when Claude Code ignores a setting on plugin agents", () => {
    const title = (source: "user" | "plugin") =>
      agentSettingLabels({ source, settings: { permissionMode: "plan" } })[0].title;
    expect(title("plugin")).toContain("ignores");
    expect(title("user")).not.toContain("ignores");
  });
});
