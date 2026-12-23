# Project Minder Tray App

Run Project Minder as a native desktop tray application that manages the dashboard server, displays notifications, and provides one-click access to your projects.

The tray app is the recommended way to run Project Minder on desktop machines. It packages the dashboard server with an embedded Node runtime, runs the server as a managed child process, and provides a system tray menu for control.

## Quick Start

### Installation

Download the installer for your platform from [GitHub Releases](https://github.com/joshuatownsend/project-minder/releases) — look for version tags starting with `v` (e.g., `v1.3.0`).

**Available installers:**
- **Windows:** `Project Minder*.exe` (NSIS installer, unsigned — expect a SmartScreen warning on first run)
- **macOS (Apple Silicon):** `Project Minder*_aarch64.dmg` — open and drag to Applications
- **macOS (Intel):** `Project Minder*_x64.app.tar.gz` — extract, then drag the `.app` to Applications (no DMG for Intel: creating one fails deterministically on the Intel build runners). The app is unsigned, so on first launch right-click the app → Open → Open.
- **Linux:** `minder*.AppImage` or `minder*.deb` (built on ubuntu-22.04 for broad glibc compatibility)

**First-run steps:**
1. Download and run the installer for your OS.
2. On Windows with SmartScreen warning: click "More info" → "Run anyway" (unsigned installers trigger this).

**Installing over a running copy (Windows).** The installer closes the tray app and waits for its server to stop, which can take up to 40 seconds. Installers up to 1.16.22 don't wait, so they can fail with "Error opening file for writing" on `better_sqlite3.node`. If that happens, quit the tray app, end the `node.exe` that runs from the `Project Minder Tray` folder in Task Manager, and click **Retry**.
3. Launch the tray app from your applications menu or system tray.
4. A tray icon appears immediately; click "Open Dashboard" to access the web UI.

### Autostart on Login

By default the tray app starts manually each session. To enable automatic startup:
1. Click the tray icon and select **Start at login**.
2. The checkbox is retained across restarts.

(The setting is stored in the OS autostart mechanism — Windows registry Run key, macOS LaunchAgent, or Linux XDG autostart .desktop entry — Project Minder does not persist this itself.)

**Only installed release builds can enable it.** The autostart entry records the path of whichever executable registers it, so turning this on from a `pnpm tray:dev` build would write `target\debug\minder-tray.exe` (or `target/debug/minder-tray` on macOS/Linux) into your logon entries and keep launching that throwaway binary at every boot — outliving the branch it was built from, and quietly taking precedence over a release you install later, since the OS entry has no notion of which build "should" own it. Development builds therefore refuse to enable the checkbox (they log why, and can still *disable* an existing entry so you can clean one up).

If you suspect a stale entry, check what it actually points at — it should be your installed app, not a path inside a source checkout:

```powershell
# Windows
Get-ItemProperty 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run' -Name 'Project Minder Tray'
```

```bash
# macOS
cat ~/Library/LaunchAgents/*minder*.plist 2>/dev/null | grep -A2 ProgramArguments
# Linux
cat ~/.config/autostart/*minder*.desktop 2>/dev/null | grep Exec
```

The quickest repair is to toggle **Start at login** off and back on from the installed build, which rewrites the entry with the correct path.

### Local Development

To run the tray app from source during development:

1. **One-time setup:** Fetch the bundled Node runtime (SHA-256 verified from nodejs.org):
   ```bash
   node scripts/fetch-node-runtime.mjs
   ```
   This downloads Node 22.23.2 and places it at `dist/node/` — the tray uses this bundled runtime instead of your PATH node.

2. **Build the server payload:**
   **Important:** The payload's `better-sqlite3` native binary is ABI-tied to your Node version. Ensure you're using Node 22.x (matching the bundled 22.23.2 runtime) by running `node --version` first. If your active Node differs, either switch to Node 22 before building, or set `MINDER_NODE_PATH` to point `pnpm tray:dev` to the same Node major you used for the build.
   ```bash
   pnpm build && pnpm package:standalone
   ```
   This creates `dist/minder-server/` — the compiled Next.js app with dependencies bundled.

3. **Start the tray app:**
   ```bash
   pnpm tray:dev
   ```
   The app launches immediately and manages the server.

Both `dist/node` and `dist/minder-server` must exist for `pnpm tray:dev` to start — the resource paths are built into the tray binary.

> **Why `tray:dev` and `tray:build` pass `--config`.** `../dist/minder-server` is declared in `src-tauri/tauri.bundle.conf.json`, not in the base `src-tauri/tauri.conf.json`. `tauri-build` emits a `cargo:rerun-if-changed` line for every file in every declared resource, and the payload is ~29,000 files — enough to make a no-op `cargo build` or `cargo clippy` take over a minute (measured: 1m6s before, 4s after). Keeping it out of the base config means plain cargo commands never walk it, and both `tray:` scripts merge it back in.
>
> If you are iterating on the Rust side and don't need the tray to manage a server, drop the flag and set `MINDER_SERVER_DIST` to your `dist/minder-server` instead — that path wins over the bundled resource and skips the staging copy entirely.
>
> **Don't run `pnpm package:standalone` while a cargo build is in flight.** The build script enumerates the payload; rebuilding it underneath can hang or produce a stale dependency record. Let one finish first.

## Tray Menu Reference

Click the tray icon to open the menu. The menu resets its status display every 15 seconds by polling `/api/health`.

| Menu Item | Behavior | Notes |
|-----------|----------|-------|
| **Open Dashboard** | Opens your default browser to `http://localhost:4100` | Launches the web UI. Click this to navigate to any page (the first suggested destination). |
| **Status** | Display-only line showing current server state | Re-checks about every 15s — the interval starts after each probe finishes, so updates can be up to ~25s apart while the server is slow to answer: "Status: starting…" initially, then "Status: running (:4100)", "Status: degraded (:4100)", "Status: slow to respond (:4100)" (the port accepts connections but `/api/health` did not answer within 10 s — typically a busy server just after boot), or "Status: not responding (:4100)"; suffix notes added when attached to an existing server. |
| **Start at login** | Checkbox that registers/unregisters OS autostart | Checked state syncs with the OS (Windows registry Run key, macOS LaunchAgent, Linux XDG autostart .desktop entry). Reboot is not required. (This is distinct from Phase A service mode, which uses Windows Task Scheduler / macOS LaunchAgent / Linux systemd.) **Development builds cannot turn this on** — see below. |
| **Mute notifications** | Checkbox that suppresses new-manual-steps toasts | When checked, `MANUAL_STEPS.md` changes no longer trigger OS notifications. The mute flag persists to disk. |
| **Restart server** | Graceful server restart | **Disabled when in attach mode** (see [Modes](#modes) below). Blocks ~6s on graceful shutdown. Useful when the server becomes unresponsive. |
| **View logs** | Opens `~/.minder/logs/` directory in your file manager | Reveals the rotating `minder.log` file for troubleshooting. |
| **Version x.y.z** | Display-only line showing the running build | Read from the binary's own build metadata, not a configured value — so it is the version actually executing, which is what you want to check after an update. Sits directly above **Check for updates…** so the two read together. The Settings page shows the same version under its section nav, sourced independently from the server; see the note below. |
| **Check for updates…** | Checks for, downloads, and installs a newer release | See [Updating](#updating) below. Stops the server cleanly and relaunches. |
| **Quit** | Cleanly stops the tray app | Gracefully shuts down the spawned server (or leaves an attached server untouched), then exits. No orphan processes. |

> **If the tray and Settings disagree on the version**, that is meaningful rather than a display bug: the tray reports the desktop binary, Settings reports the server it is talking to. They differ when the tray is *attached* to a server you started separately (see [Modes](#modes)), or after an update where one half did not restart. Restarting the tray reconciles them in the spawn case.

## Notifications

When new entries are added to `MANUAL_STEPS.md` anywhere in your projects, the tray app sends an OS notification (Windows toast, macOS banner, Linux libnotify alert).

**Polling:** Every ~30 seconds, the tray checks the API endpoint `GET /api/manual-steps/changes` (server-side watcher batches its own filesystem scan up to 60s, so combined worst-case is well under 90s).

**Cursor & persistence:** The tray remembers how far it has read via a small state file at `~/.minder/tray-notify.json` — when the app restarts, it resumes from where it left off instead of replaying or re-toasting old entries.

**Mute flag:** The "Mute notifications" checkbox toggles whether toasts appear. The flag is also persisted to the same state file.

**Click-to-open:** Notification clicks are **not** wired up (the tray has no window or webview to handle them). Use the "Open Dashboard" menu item to navigate to your projects instead.

## Modes: Spawn vs. Attach

The tray app decides at startup how to manage the server:

### Spawn Mode
- The tray **owns** the server process and keeps it alive.
- When the server crashes, the tray auto-restarts it with exponential backoff (base 500ms, capped at 30s).
- **Restart server** menu item is enabled.
- Quit gracefully stops the server, then exits.

**When:** The default. Used when port 4100 is available.

### Attach Mode
- Something else already owns the server (e.g., a Phase A service is running, or `MINDER_TRAY_ATTACH=1` is set).
- The tray **observes** only — it probes `/api/health` and displays status, but never spawns or kills the process.
- **Restart server** menu item is disabled with a note "(attached — n/a)".
- Quit exits cleanly without touching the server.

**When:** Automatically triggered if port 4100 is already bound at startup, or if `MINDER_TRAY_ATTACH=1` is set.

**Recommendation:** If you previously installed the Phase A scheduled-task/service:
1. **On Windows:** If the service is currently running, run `pnpm service:stop` first (uninstall only removes the registration without stopping the running process).
2. Run `pnpm service:uninstall` to remove the service registration.
3. Launch the tray app.

If the tray was already running and attached to that service, relaunch it afterward — otherwise it stays observing the now-stopped server. See [Service Mode](service-mode.md) for details.

## Environment Variables

The tray app respects these optional environment variables (most have sensible defaults):

| Variable | Default | Effect |
|----------|---------|--------|
| `MINDER_TRAY_PORT` | `4100` | Port the tray spawns the server on and probes for health. Change this to run the tray app alongside your live service without conflicts (development only). |
| `MINDER_TRAY_ATTACH` | unset | Set to `1` to force attach mode at startup (observe an existing server, never spawn). Used for dev iteration. |
| `MINDER_NODE_PATH` | bundled or `node` | Explicit path to the `node` binary. If unset, the tray uses the bundled Node runtime (preferred in packaged installs) or falls back to `node` on PATH (dev). An explicit override takes precedence over the bundled runtime. |
| `MINDER_SERVER_DIST` | bundled `minder-server/` | Path to the `dist/minder-server/` directory (dev override). Takes precedence over the bundled payload. Used when you rebuild the server during development. |
| `MINDER_STATE_DIR` | `~/.minder/` | Forwarded to the spawned sidecar (server) to relocate its config (.minder.json) and cache state away from the read-only bundled payload. **Database files `index.db` and `tasks.db` always stay in `~/.minder`** regardless of this variable (they hard-code `~/.minder` from `os.homedir()`). The tray's own notification state (cursor, mute flag) also stays in `~/.minder/tray-notify.json`, independent of this variable. |
| `MINDER_TRAY_MAX_RSS_MB` | `8192` | Memory guard. Every 15-second health poll carries the server's resident set (`memory.rssMb`); when it exceeds this many megabytes the tray requests the same graceful restart as the "Restart server" menu item, at most once every ten minutes. Set to `0` to disable. Never fires in attach mode. |

**Windows:** On Windows, set these in your user environment variables (System Properties → Environment Variables) or in a `.cmd` batch file that launches the app.

**macOS/Linux:** Set these in your shell's `~/.bash_profile`, `~/.zshrc`, or equivalent before launching the tray.

## Troubleshooting

### Tray icon doesn't appear

1. **Check the app is running:** Look for a `minder` or `Project Minder` process in your task manager / Activity Monitor / `ps`.
2. **Check for early startup errors:** Launch the tray app from a terminal (Windows Command Prompt, macOS Terminal, or Linux shell) to see `[minder-tray]` stdout/stderr output directly. Early failures (missing bundled payload, bad Node path, server.js crash before bootstrap) don't reach `~/.minder/logs/minder.log` — they only appear in the tray's console output.
3. **Check the server log:** If the tray appears but the server isn't running, open `~/.minder/logs/minder.log` for errors (the log file is created after the server bootstrap starts).
4. **Restart the tray:** Kill the process and relaunch the installer or the app from your applications menu.
5. **Port conflict:** If port 4100 is held by another process, the server may fail to start. See [Port Held by Another App](#port-held-by-another-app).

### Status says "slow to respond" after a reboot or restart

Something is accepting connections on the port but did not answer `/api/health` within the tray's 10-second probe. Right after a boot or restart the most likely explanation is that Project Minder's own server is busy indexing your Claude Code sessions, which is normal for the first several minutes on a large history. The tray cannot confirm that, though: a different process that holds the port and has stopped answering would show the same label. On a machine with ~6 GB of session transcripts the initial index pass measured about 11 minutes before the native file watcher (#595); with it, a lab run of the reconcile itself took about 25 seconds. Opening a large index can add a minute or two after a crash, a power loss, or a force-kill. On Windows a normal restart no longer causes this, because the tray stops the server cleanly first. The status line changes to "running" by itself once the server answers; there is nothing to do, and restarting only starts the indexing over.

If it stays on "slow to respond" for much longer than that, check `~/.minder/logs/minder.log` — an `ingest-watcher` line (`watcher armed after N ms`, or `chokidar reported ready` on the fallback watcher) and a `memory sample` line show the server is making progress.

### Status says "degraded" or "not responding" (or stays on "starting…" for too long)

"not responding" means the port is not accepting connections at all, or something other than Project Minder answered on it. (A port that accepts connections but stays silent reads "slow to respond" instead — usually a busy Minder server, though the tray cannot rule out another process.)

1. **Check the server log:** `~/.minder/logs/minder.log` will show any startup errors or crashes.
2. **Check for port conflicts:** Run `netstat -ano | findstr :4100` (Windows), `lsof -i :4100` (macOS/Linux).
3. **Try restarting:** Click the tray menu and select "Restart server" (if not in attach mode).

### The server restarted on its own

The tray restarts a server it spawned when the server's resident memory exceeds `MINDER_TRAY_MAX_RSS_MB` (8 GB by default). The tray's console output records `memory guard: server rss N MB exceeds M MB — requesting graceful restart`, and the server log's hourly `memory` lines show the climb that led there. A healthy server sits well under 2 GB, so a guard restart is a signal worth reading, not noise: file an issue with the `memory` lines from `~/.minder/logs/minder.log`. Raise the ceiling or set it to `0` only if you have a reason to expect a larger working set.

### Stopping the server safely

Use the tray's **Quit** or **Restart server**, or `pnpm service:stop` for the service wrapper. On Windows the tray also stops the server this way when you sign out, restart, or shut down, including restarts Windows Update starts by itself, so the next start skips the index check. Its log says `session end (sign-out|shutdown): stopping the server` when that happens. These stops run the server's graceful shutdown, which checkpoints the SQLite index before the process exits. Ending the `node.exe` process from Task Manager or with `taskkill /F` can leave the index mid-write; the next start then quarantines it and spends tens of minutes rebuilding. See [Database corruption after hard stop](service-mode#database-corruption-after-hard-stop).

### Notifications don't appear

1. **Check if muted:** Is "Mute notifications" checked in the tray menu? Uncheck it.
2. **Check permissions:** Ensure the OS allows notifications from the tray app (system settings vary by OS).
3. **Check the API:** Verify the server is running by clicking "Open Dashboard" — if the dashboard loads, the API is working.
4. **Check for errors:** Look in `~/.minder/logs/minder.log` for notification-poller errors.

### Port held by another app

If port 4100 is already in use:

- **With `pnpm dev` running:** Stop the dev server first (`pkill -f "next dev"` on macOS/Linux).
- **With a Phase A service running:** Run `pnpm service:stop`, then relaunch the tray app. Or set `MINDER_TRAY_PORT=4200` and access the tray dashboard at `http://localhost:4200`.
- **With an old tray instance:** Kill the old tray process, then relaunch.

When the port is already bound **and answering Minder's health check**, the tray **automatically enters attach mode**. The menu shows "Restart server (attached — n/a)" and the tray observes instead of spawning.

If you see `port 4100 bound by a non-Minder process`, something **answered** an HTTP request on the port with a response that isn't Minder's health body — a genuinely different local app, or (occasionally, on Windows) a virtualization networking component acting as a relay. This message requires an actual listener to connect to; it is not what a bind-blocked port looks like (see next paragraph).

That verdict is not permanent either. The tray keeps re-checking a port it has called foreign — about once a minute, since it already has an answer and is only watching for it to stop being true. So if the other app exits and Minder takes the port, the tray notices and attaches on its own; you do not need to restart it. (Once it is attached to a Minder, it stops polling: that is the steady state, and it costs nothing to sit in.)

If instead you see `port 4100 is bound but did not answer /api/health in time`, and a Status line reading `slow to respond — port bound, no answer yet — observing`, then **nothing** answered — and the most likely cause is Minder's own server still starting up. The tray keeps re-probing on a backoff and updates the status line by itself the moment the server answers; there is nothing to do but wait, and **no need to restart the tray**.

The usual reason for a long startup is the SQLite index: the integrity check that runs when the DB is opened scales with the file's size, and on a multi-gigabyte `~/.minder/index.db` read cold after a reboot it can take minutes, during which the server accepts connections but cannot answer them. Minder now skips that check when the previous shutdown was clean, so this should only affect the first boot after an unclean stop (a reboot, a force-kill, or a power loss). To see how long it actually took, check `~/.minder/logs/minder.log` for the `db: probed` line and its `ms` field.

> Earlier versions labelled this case `port in use (foreign) — observing` and never re-checked, so a slow-but-healthy startup was permanently reported as a foreign process until the tray was restarted. If you are seeing that wording, you are running an older build.

If instead nothing about "attach mode" appears at all, and you instead see the tray or server fail to start repeatedly — a crash/retry loop with no server ever coming up, and a permission-denied error visible in the tray's console output (launch it from a terminal to see `[minder-server]` lines; see [Tray icon doesn't appear](#tray-icon-doesnt-appear)) — that is the shape of the Windows-specific cause below: the OS refuses the *bind* itself, so there is no listener for a TCP connect to even reach.

#### Windows: port reserved by Hyper-V/WSL2/Docker (WinNAT)

Windows can reserve blocks of TCP ports for its own virtualization networking (Hyper-V, WSL2, Docker Desktop), independent of any app actually running. These reservations are created by the `winnat` service and can silently include port 4100, especially after a reboot — the exact range shifts depending on which virtualization services start and in what order.

**To check if this is happening to you:**

```powershell
netsh interface ipv4 show excludedportrange protocol=tcp
```

If you see a row like `4100  4199  *` (the `*` marks an **administered** exclusion, not a per-boot dynamic one), Windows itself is blocking *new* binds to that port — including Minder's — at the OS level. This is not a conflicting app; nothing needs to be "killed." An instance that was already bound to the port *before* the exclusion appeared keeps running undisturbed (Windows doesn't evict existing listeners); it's the next fresh start that fails.

**Workarounds:**

- **Move Minder off the reserved range:** set `MINDER_TRAY_PORT` to a port outside the excluded ranges shown above (see [Environment Variables](#environment-variables)). For `pnpm dev`/`pnpm start`, pass `-p <port>` directly (e.g. `pnpm dev -- -p <port>`) or edit the `-p 4100` in `package.json` — the scripts hardcode `-p`, so setting `PORT` alone has no effect here.
- **Reshuffle the reservation:** restart the WinNAT service, which recomputes its dynamic ranges and may free 4100 (requires an elevated prompt):
  ```powershell
  net stop winnat
  net start winnat
  ```
  This is a systemwide networking service — restarting it briefly interrupts Hyper-V/WSL2/Docker networking, so avoid doing this while those are in active use.
- **Preemptively claim the port for yourself:** reserve it as your own exclusion before Hyper-V/WSL does, so future boots skip over it:
  ```powershell
  netsh int ipv4 add excludedportrange protocol=tcp startport=4100 numberofports=1
  ```
  This only prevents *other* Windows components from claiming the port; it doesn't unbind an existing reservation, so combine it with a `winnat` restart the first time.

### SmartScreen warning on Windows

Unsigned installers trigger this warning. This is expected and normal.

- Click **More info** at the bottom of the warning.
- Click **Run anyway**.
- The installer will proceed.

This applies to the **initial download** only. Once installed, the app updates itself and verifies every update against the project's signing key — see [Updates](#updates). Signed installers, which would remove this warning, are still planned.

### Tray app won't quit cleanly

If Quit hangs, the server may be unresponsive to the graceful-shutdown signal. Force-kill the process via task manager and relaunch. The SQLite database is resilient to unclean stops (WAL recovery on next startup).

## Updates

The tray app updates itself from GitHub Releases.

- **Automatic check** — every ~6 hours (piggybacked on the existing health-poll timer, so there's no extra background thread). If a new version exists you get a desktop notification. The check **never installs on its own**: this app is supervising a dashboard server you may be actively using, and an unannounced restart would drop in-flight scans and any dev servers it's managing.
- **Installing** — choose **Check for updates…** in the tray menu. That downloads and installs the update, stops the server cleanly, and relaunches.

Each update is a full ~100 MB download; Tauri does not do differential updates.

### What's verified, and what isn't

Update payloads are signed with the project's minisign key, and your installed app will refuse any update it can't verify against that key. This is what protects you from a tampered update.

That is **separate** from OS code signing, which Project Minder does not yet have. The first time you download an installer, Windows SmartScreen or macOS Gatekeeper will still warn you — see [SmartScreen warning on Windows](#smartscreen-warning-on-windows). Signing the installers is planned but not done; the two mechanisms are unrelated, and neither substitutes for the other.

### Linux: `.deb` cannot self-update

If you installed the `.deb`, the updater will report `Currently only an AppImage can be updated`. This is by design, not a bug — a system package manager owns those files, so an app that rewrote them would fight it. Update by downloading the next `.deb` from the Releases page, or switch to the **AppImage**, which self-updates normally.

## Building Installers Locally

Installers are normally built by CI: pushing a `v*` tag runs `.github/workflows/release-installers.yml`, which builds all four platform targets and attaches them to the GitHub Release.

To reproduce that build on your own machine — to test a change to the packaging chain, or to produce an installer from an untagged commit — use:

```bash
pnpm release:local
```

This runs the same five steps CI does, in the same order:

1. `pnpm build` — the Next app (its `prebuild` hook builds the worker)
2. `pnpm package:standalone` — the Node sidecar payload into `dist/minder-server`
3. `node scripts/verify-payload-hygiene.mjs` — the gate that fails the build if `.git`, `.env*`, or `.claude/` leaked into the payload
4. `node scripts/fetch-node-runtime.mjs` — the pinned, SHA-256-verified Node runtime into `dist/node`
5. `pnpm tauri build --config src-tauri/tauri.bundle.conf.json --bundles <targets>` — the installers

   The `--config` overlay is what puts `dist/minder-server` into the bundle; the base config leaves it out so plain cargo commands stay fast (see *Local Development* above). A build that omits the flag succeeds and produces an installer with no server inside, so CI checks the finished artifacts against a 50 MB floor — real installers run 148-193 MB, a payload-less one is single-digit MB.

Finished installers are listed with their paths and sizes at the end, under `src-tauri/target/release/bundle/`.

### Options

| Flag | Effect |
|------|--------|
| `--bundles <list>` | Comma-separated Tauri targets (e.g. `nsis`, `deb,appimage`). Defaults to the host OS's natural set. |
| `--skip-build` | Reuse the existing `.next` and `dist/minder-server` instead of rebuilding. |
| `--skip-node` | Reuse the existing `dist/node` instead of re-downloading (~80 MB). |
| `--dry-run` | Print the plan and exit without running anything. |

`--skip-build` and `--skip-node` are for iterating on the Tauri layer, where re-running the slow earlier steps buys nothing. The hygiene gate always runs — it is the backstop that keeps secrets out of a shipped installer, so it is deliberately not skippable.

### Version stamping

`src-tauri/tauri.conf.json` sets `version` to `"../package.json"`. Tauri accepts a path there as well as a semver literal, resolving it relative to `src-tauri/`, so the tray reports the product version by construction — including under `pnpm tray:dev`, which runs no stamping step at all.

That field used to be a hardcoded `0.1.0` placeholder, which made the stamp load-bearing: an installer built without it reported version `0.1.0` forever, and under the auto-updater such a build would consider itself permanently out of date and re-download every release in a loop. Release builds still rewrite the field to a literal — CI's "Stamp app version" step and `pnpm release:local` both do — but that is now redundancy rather than the mechanism. `pnpm release:local` restores the file afterwards, so it leaves no diff in your working tree, and it reuses the same rewrite to switch `createUpdaterArtifacts` off when no signing key is present.

If `HEAD` carries a `v*` tag, the script requires it to agree with `package.json` and fails loudly otherwise — the same mistagged-release guard CI applies. On an untagged commit it says so and proceeds, since building a release candidate before tagging is the normal local workflow.

### Signing

`pnpm release:local` produces **unsigned** installers, exactly as CI does today. Windows will show a SmartScreen warning and macOS a Gatekeeper warning for any build produced this way.

Separately, if `TAURI_SIGNING_PRIVATE_KEY` is not set in your environment, the script builds **without updater artifacts** and says so. The installer works normally; it just can't self-update, which is what an unsigned local build already implied. Set the variable to produce a releasable build:

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw "$env:USERPROFILE\.tauri\minder.key"
```

Tauri does not read `.env` files for this — it must be a real environment variable.

## Comparison with Service Mode

Project Minder offers two ways to run continuously:

| Aspect | Tray App | Service Mode |
|--------|----------|--------------|
| **Platform** | Desktop (Windows / macOS / Linux) | Any (server / shared machine / desktop) |
| **Autostart** | Click "Start at login" checkbox in tray menu | Run `pnpm service:install` (scheduled task / LaunchAgent / systemd) |
| **Status visibility** | Tray icon with menu showing status and controls | No UI (runs headless) — check via `service:status` command |
| **Restart** | Click "Restart server" in tray menu | `pnpm service:stop && pnpm service:start` |
| **Notification support** | Yes (new manual steps) | No built-in notifications |
| **Resource overhead** | Minimal (tray icon + small polling loop) | Minimal (no UI) |
| **Recommended for** | Desktop users who want visual feedback and easy control | Servers / headless machines / shared systems |

If you're on a desktop, the tray app's checkbox and menu are simpler than service-mode commands. If you're on a server or shared machine, service mode requires no UI and can be managed entirely via commands.

## Performance & System Impact

The tray app is lightweight:
- **Polling overhead:** 15-second health checks and ~30-second notification polls. Network-only, no subprocess spawning.
- **CPU:** Idle when not polling. No background re-scanning (the server's internal watcher handles that).
- **Memory guard:** The same health poll reports the server's resident set, and the tray restarts the server if it crosses `MINDER_TRAY_MAX_RSS_MB` (8 GB by default). The server also writes an hourly `memory` line to its log. See [Environment Variables](#environment-variables).

The bundled Node runtime (~80 MB uncompressed) and standalone server payload dominate the ~100+ MB installer size. This is expected for a "no dependencies required" desktop app.
