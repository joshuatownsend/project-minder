import type { UnregisteredPlugins } from "@/lib/plugins/unregistered";
import type { ModAccess, PluginCliInfo } from "@/lib/plugins/shared";

const DEMO_HOME = "C:\\Users\\demo\\.claude";
export const DEMO_MOD_PATH = `${DEMO_HOME}\\skills\\build-status`;

export function demoUnregisteredPlugins(): UnregisteredPlugins {
  return {
    modsDisabled: false,
    rows: [
      {
        plugin: {
          name: "build-status",
          marketplace: "skills-dir",
          enabled: true,
          blocked: false,
          version: "0.3.0",
          installPath: DEMO_MOD_PATH,
        },
        origin: "skills-dir",
        description: "Shows the last build result in the status line.",
        mod: { modules: ["./register.ts"] },
        agentCount: 0,
        skillCount: 0,
        mcpServerCount: 0,
        totalInvocations: 0,
      },
      {
        plugin: {
          name: "meeting-notes",
          marketplace: "synced",
          enabled: true,
          blocked: false,
          version: "1.1.0",
          installPath: `${DEMO_HOME}\\plugins\\synced\\demo\\meeting-notes`,
        },
        origin: "synced",
        sourceLabel: "My Uploads",
        description: "Turns meeting notes into action items.",
        agentCount: 1,
        skillCount: 2,
        mcpServerCount: 0,
        totalInvocations: 0,
      },
    ],
  };
}

export function demoPluginCliInfo(): PluginCliInfo {
  return {
    available: true,
    plugins: [
      {
        id: "cc-plugin-privacy@builtin",
        enabled: true,
        displayName: "Privacy",
        description: "Blocks your email as a client ID",
        notes: [],
      },
    ],
  };
}

export function demoModAccess(): ModAccess {
  return {
    available: true,
    summary: ["Runs programs on this computer", "Reads files", "Sees Claude's tool calls"],
    events: ["session.start", "tool.call"],
    calls: ["process.run", "fs.read", "ui.status"],
    gates: ["tool.call{tool=Bash}"],
    hosts: [],
    env: [],
    commands: ["build"],
    tools: [],
  };
}
