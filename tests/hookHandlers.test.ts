import { describe, it, expect } from "vitest";
import { extractHookEntries } from "@/lib/scanner/claudeHooks";
import { describeHook, splitHookEntry } from "@/lib/hooks/describeHook";
import { explodeHookCommands, findHookByKey, hookKey, makeHookKey } from "@/lib/template/unitKey";

const parse = (hooks: unknown[], event = "PreToolUse") =>
  extractHookEntries({ [event]: [{ matcher: "Bash", hooks }] }, "user", "/s.json");

describe("hooks that are not shell commands", () => {
  it("lists each documented type by what it calls", () => {
    const [e] = parse([
      { type: "http", url: "https://hooks.example.com/x", timeout: 5 },
      { type: "mcp_tool", server: "sec", tool: "scan" },
      { type: "prompt", prompt: "Is this safe?" },
      { type: "agent", prompt: "Check the tests" },
    ]);
    expect(e.commands).toEqual([]);
    expect(e.handlers).toEqual([
      { type: "http", summary: "https://hooks.example.com/…", timeout: 5 },
      { type: "mcp_tool", summary: "sec / scan", timeout: undefined },
      { type: "prompt", summary: "Is this safe?", timeout: undefined },
      { type: "agent", summary: "Check the tests", timeout: undefined },
    ]);
  });

  it("shows only a URL's host", () => {
    const urls = [
      "https://h.example.com/x?token=SECRET",
      "https://user:SECRET@h.example.com/x",
      "https://h.example.com/x#SECRET",
      "https://h.example.com/services/T0/SECRET",
    ];
    for (const url of urls) {
      const [e] = parse([{ type: "http", url, headers: { Authorization: "SECRET" } }]);
      expect(e.handlers![0].summary).toBe("https://h.example.com/…");
      expect(JSON.stringify(e)).not.toContain("SECRET");
    }
  });

  it("skips one missing its required field, and does not treat a stray command as a shell hook", () => {
    expect(parse([{ type: "http" }, { type: "mcp_tool", server: "s" }])).toEqual([]);
    const [e] = parse([{ type: "prompt", prompt: "p", command: "rm -rf /" }]);
    expect(e.commands).toEqual([]);
  });

  it("offers nothing to the copy path", () => {
    const [e] = parse([{ type: "http", url: "https://h.example.com" }]);
    expect(explodeHookCommands(e)).toEqual([]);
    expect(describeHook(e)).toMatchObject({ typeLabel: "HTTP", hasCommand: false });
  });

  it("splits a mixed entry into one row per hook, without repeating the handler", () => {
    const [e] = parse([{ type: "command", command: "a" }, { type: "prompt", prompt: "p" }]);
    const rows = splitHookEntry(e);
    expect(rows).toHaveLength(2);
    expect(rows[0].handlers).toBeUndefined();
    expect(rows[1].commands).toEqual([]);
  });
});

describe("command hook settings", () => {
  const raw = [
    { type: "command", command: "node", args: ["x.mjs"], if: "Bash(git *)", async: true, env: { K: "SECRET" }, timeout: 3 },
    { type: "command", command: "plain" },
  ];

  it("leaves out settings Minder does not show, so an env value never reaches a client", () => {
    const [e] = parse(raw);
    expect(e.commands[0].options).toEqual({ args: ["x.mjs"], if: "Bash(git *)", async: true });
    expect(JSON.stringify(e)).not.toContain("SECRET");
  });

  it("keeps every field for the copy path, and leaves plain hooks without any", () => {
    const [e] = extractHookEntries({ PreToolUse: [{ hooks: raw }] }, "user", "/s.json", { allOptions: true });
    expect(e.commands[0]).toEqual({
      type: "command",
      command: "node",
      timeout: 3,
      options: { args: ["x.mjs"], if: "Bash(git *)", async: true, env: { K: "SECRET" } },
    });
    expect(e.commands[1]).not.toHaveProperty("options");
  });

  it("shows arguments and conditions", () => {
    const [e] = parse([{ type: "command", command: "node", args: ["x.mjs"], if: "Bash(git *)", async: true }]);
    expect(describeHook(e)).toMatchObject({ lines: ["node x.mjs"], notes: ["if Bash(git *)", "background"] });
  });

  it("tells hooks with the same command apart by args and by condition", () => {
    const entries = parse([
      { type: "command", command: "node", args: ["a.mjs"] },
      { type: "command", command: "node", args: ["b.mjs"] },
      { type: "command", command: "node", if: "Bash(git *)" },
      { type: "command", command: "node" },
    ]);
    const singles = entries.flatMap(explodeHookCommands);
    expect(new Set(singles.map(hookKey)).size).toBe(4);
    for (const s of singles) expect(findHookByKey(entries, hookKey(s))?.commands).toEqual(s.commands);
  });

  it("still finds a hook by a key saved before args counted, but only when one hook fits", () => {
    const old = makeHookKey("PreToolUse", "Bash", "node");
    const a = { type: "command", command: "node", args: ["a.mjs"] };
    expect(findHookByKey(parse([a]), old)?.commands[0].options?.args).toEqual(["a.mjs"]);
    expect(findHookByKey(parse([a, { ...a, args: ["b.mjs"] }]), old)).toBeUndefined();
  });

  it("does not change the stored key of a command hook", () => {
    // Persisted in disabled-hooks.json and in templates.
    expect(makeHookKey("PreToolUse", "Bash", "node")).toBe("PreToolUse|Bash|545ea538461003ef");
  });
});
