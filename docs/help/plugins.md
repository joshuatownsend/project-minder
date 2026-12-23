# Plugins

The Plugins page lists every plugin Claude Code can load on this computer, and marks the ones that are **mods**.

## Where plugins come from

| Shown as | What it is | Where Minder reads it |
|---|---|---|
| marketplace name | Installed from a plugin marketplace | `~/.claude/plugins/installed_plugins.json` |
| **skills folder** | A plugin kept in your own skills folder, which is where most personal mods live | `~/.claude/skills/<name>/` |
| **claude.ai** | Turned on for your claude.ai account and downloaded by Claude Code | `~/.claude/plugins/synced/` |
| **built-in** | Ships with Claude Code | the `claude` command |

Built-in plugins aren't stored in any folder, so Minder asks the `claude` command for them. They appear a few seconds after the rest. If the command isn't installed, the page says so and shows everything else.

Not listed: plugins loaded for one session only, and plugins kept inside a single project's `.claude/skills/` folder.

## Mods

A mod is a plugin that runs its own code inside Claude Code. It runs with your permissions and outside the sandbox, so it can read files, start programs and use the network.

Mods carry a **mod** badge. Choose **Mods** at the top to see only those. Expand one to see what its code uses:

- a short summary, such as "Runs programs on this computer" or "Reads the conversation"
- **Can block or change** — the points where it can stop or alter what Claude Code does
- **Contacts** and **Environment variables** — the ones named in its code
- **Adds commands**, **Adds tools**, **Runs on** and **Calls** — the detail behind the summary

This comes from `claude plugin validate`, which reads the code. It describes what the code uses. It is not a limit on what the mod can do: a mod that runs programs can do anything those programs can.

If `disableAllHooks` is on in `~/.claude/settings.json`, your mods don't run, and the page says so.

## Row anatomy

- **Name and description** — from the plugin itself
- **Source** — see the table above
- **Version** — the installed version, if known
- **Counts** — `Na · Ns · Nm` = agents · skills · MCP servers in the plugin
- **Invocations** — Agent and Skill calls attributed to the plugin across all sessions (marketplace plugins only)
- **Status badge** — `enabled`, `disabled`, `blocked`, or `not loaded`

Expand a row for links to its agents, skills and MCP servers, its source repository, and any remark from Claude Code, such as a claude.ai plugin that isn't loaded because a local one has the same name.

## Status meanings

| Status | Meaning |
|---|---|
| **enabled** | Claude Code loads the plugin |
| **disabled** | The plugin is installed but turned off |
| **not loaded** | The plugin is on, but Claude Code skips it: a local plugin has the same name, or `disableAllHooks` stops your mods |
| **blocked** | The plugin appears in `~/.claude/plugins/blocklist.json` |

Marketplace plugins are on only when `enabledPlugins` in `~/.claude/settings.json` says so. The other kinds are on unless a setting, or the plugin itself, turns them off.

## Invocation counts

Counts are computed by joining the catalog (which tracks which plugin contributed which agent/skill) with the session index's `tool_uses` table. Counts reflect only sessions that have been indexed — a freshly installed plugin with no sessions yet will show 0.

## Sorting

| Option | Effect |
|---|---|
| Name | Alphabetical by the name shown |
| Invocations | Most-used first |
