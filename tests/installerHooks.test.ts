import { readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

const tauriDir = path.join(__dirname, "..", "src-tauri");
const conf = JSON.parse(readFileSync(path.join(tauriDir, "tauri.conf.json"), "utf8"));
const hooks = readFileSync(
  path.join(tauriDir, conf.bundle.windows.nsis.installerHooks),
  "utf8",
);
const code = hooks
  .split(/\r?\n/)
  .filter((line) => !line.trimStart().startsWith(";"))
  .join("\n");

describe("Windows installer hooks", () => {
  it("stops the server before files are replaced or removed", () => {
    for (const hook of ["NSIS_HOOK_PREINSTALL", "NSIS_HOOK_PREUNINSTALL"]) {
      expect(code).toMatch(new RegExp(`!macro ${hook}\\s+!insertmacro MINDER_STOP_SERVER`));
    }
  });

  it("closes the tray first, because the tray restarts its server", () => {
    const tray = code.indexOf("!insertmacro CheckIfAppIsRunning");
    const server = code.indexOf("RmShutdown");
    expect(tray).toBeGreaterThan(-1);
    expect(server).toBeGreaterThan(tray);
  });

  it("clears the old build once the server has stopped, and only when installing", () => {
    const pre = code.slice(code.indexOf("!macro NSIS_HOOK_PREINSTALL"), code.indexOf("!macro NSIS_HOOK_PREUNINSTALL"));
    const removals = code.match(/RMDir.*/g);
    expect(removals).toEqual(['RMDir /r "$INSTDIR\\minder-server\\.next"']);
    expect(pre.indexOf("RMDir")).toBeGreaterThan(pre.indexOf("MINDER_STOP_SERVER"));
  });

  it("uses no shell command, which Windows Defender flags as a trojan", () => {
    expect(code).not.toMatch(/powershell|taskkill|nsExec|ExecWait|cmd\.exe/i);
  });
});
