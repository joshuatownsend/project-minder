import { promises as fs } from "fs";
import path from "path";
import os from "os";
import { withFileLock, writeFileAtomic } from "@/lib/atomicWrite";
import { recordPreWrite } from "@/lib/configHistory";
import {
  buildCurlCommand,
  buildApprovalCurlCommand,
  deriveApprovalUrl,
  isManagedCommand,
  isApprovalCommand,
  SENTINEL_UA,
} from "./curlCommand";
import { DEFAULT_APPROVAL_TIMEOUT_MS } from "@/lib/approvals/store";
import { tryParseJsonc } from "@/lib/scanner/util/jsonc";
import type { HookEventName } from "@/lib/types";

const USER_SETTINGS_PATH = path.join(os.homedir(), ".claude", "settings.json");

/**
 * Events we register by default when the user installs Project Minder hooks.
 * Leave newer events (`Interrupt` needs Claude Code 2.1.335) out: an older
 * version meets an unknown event name with a warning dialog at every start.
 */
export const DEFAULT_HOOK_EVENTS: HookEventName[] = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Notification",
  "Stop",
];

interface HookEntry {
  hooks: Array<{ type: string; command: string; timeout?: number }>;
}

/**
 * Claude Code kills a hook process at its own `timeout` (seconds). For the
 * blocking approval hook that ceiling has to sit ABOVE the server's decide
 * deadline, or Claude would reap curl mid-wait and the gate would silently
 * only ever give you `timeout / 1000` seconds to answer no matter what the
 * server was told. Ordered deliberately: server deadline < curl --max-time
 * < this. Each outer layer is a backstop for the one inside it.
 */
const APPROVAL_HOOK_TIMEOUT_SEC = Math.ceil(DEFAULT_APPROVAL_TIMEOUT_MS / 1000) + 10;

async function readUserSettings(targetPath: string): Promise<Record<string, unknown>> {
  try {
    const raw = await fs.readFile(targetPath, "utf-8");
    const parsed = tryParseJsonc<Record<string, unknown>>(raw);
    if (parsed === null) throw new Error(`${targetPath} is malformed JSON — fix the file before retrying`);
    return parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

/**
 * Inspect ~/.claude/settings.json to see which Project Minder-managed hook
 * events are currently registered.
 */
export async function getLiveActivityHookStatus(): Promise<{
  installed: boolean;
  eventsRegistered: HookEventName[];
  /** True once the blocking approval command is present on `PreToolUse`.
   *  Reported separately from `installed` so an older install — which has
   *  managed hooks but not this one — is distinguishable from a current one:
   *  the `blockingApprovals` flag does nothing until this is true. */
  approvalHookRegistered: boolean;
}> {
  const doc = await readUserSettings(USER_SETTINGS_PATH);
  const hooksObj = (doc.hooks ?? {}) as Record<string, HookEntry[]>;
  const registered: HookEventName[] = [];
  for (const event of DEFAULT_HOOK_EVENTS) {
    const groups = hooksObj[event] ?? [];
    const hasManagedEntry = groups.some((g) => g.hooks?.some((h) => isManagedCommand(h.command ?? "")));
    if (hasManagedEntry) registered.push(event);
  }
  const approvalHookRegistered = (hooksObj["PreToolUse"] ?? []).some((g) =>
    g.hooks?.some((h) => isApprovalCommand(h.command ?? "")),
  );
  return { installed: registered.length > 0, eventsRegistered: registered, approvalHookRegistered };
}

/**
 * Remove hooks whose command carries BOTH sentinels. Minder never builds one (each command has exactly
 * one), so it can only have been planted through a URL that smuggled the other sentinel in, to be
 * mistaken for the other kind and left alone (#631). True if anything was removed.
 */
function stripAmbiguous(groups: HookEntry[]): boolean {
  let removed = false;
  for (let i = groups.length - 1; i >= 0; i--) {
    const hooks = groups[i].hooks ?? [];
    const kept = hooks.filter((h) => {
      const c = h.command ?? "";
      return !(c.includes(SENTINEL_UA) && isApprovalCommand(c));
    });
    if (kept.length === hooks.length) continue;
    removed = true;
    if (kept.length === 0) groups.splice(i, 1);
    else groups[i].hooks = kept;
  }
  return removed;
}

/** Replace the command of every hook matching `isMine` that differs from `command`; true if any changed. */
function rewriteManaged(groups: HookEntry[], isMine: (c: string) => boolean, command: string): boolean {
  let changed = false;
  for (const g of groups) {
    for (const h of g.hooks ?? []) {
      if (isMine(h.command ?? "") && h.command !== command) {
        h.command = command;
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Write Project Minder lifecycle hook entries into ~/.claude/settings.json.
 * Idempotent: an event that already has the current managed command is left alone; a managed entry
 * with a different command (an old URL, or one planted before URLs were validated) is rewritten. Atomic write
 * with COW snapshot via configHistory.
 */
export async function installLiveActivityHooks(
  hookUrl: string,
  events: HookEventName[] = DEFAULT_HOOK_EVENTS,
): Promise<void> {
  const command = buildCurlCommand(hookUrl);
  const approvalCommand = buildApprovalCurlCommand(
    deriveApprovalUrl(hookUrl),
    DEFAULT_APPROVAL_TIMEOUT_MS,
  );
  await withFileLock(USER_SETTINGS_PATH, async () => {
    const doc = await readUserSettings(USER_SETTINGS_PATH);
    if (!doc.hooks || typeof doc.hooks !== "object") doc.hooks = {};
    const hooksObj = doc.hooks as Record<string, HookEntry[]>;
    let changed = false;
    for (const event of events) {
      hooksObj[event] ??= [];
      const groups = hooksObj[event] as HookEntry[];
      if (stripAmbiguous(groups)) changed = true;
      // Each command kind is checked against its own predicate. Asking the
      // broad `isManagedCommand` here would let the approval entry — which now
      // also matches it — stand in for the lifecycle entry and suppress it.
      const hasLifecycle = groups.some((g) =>
        g.hooks?.some((h) => {
          const c = h.command ?? "";
          return isManagedCommand(c) && !isApprovalCommand(c);
        }),
      );
      // A Minder-managed entry whose command is not the one built now is replaced in place, not trusted:
      // one planted through an older, unvalidated install would otherwise keep running (#631).
      if (rewriteManaged(groups, (c) => isManagedCommand(c) && !isApprovalCommand(c), command)) changed = true;
      if (!hasLifecycle) {
        groups.push({ hooks: [{ type: "command", command, timeout: 10 }] });
        changed = true;
      }

      // The blocking approval receiver is a SECOND entry on PreToolUse, not a
      // replacement for the first: the fire-and-forget entry is what records
      // tool activity for the dashboard, and dropping it to make room would
      // trade one feature for another.
      //
      // It is registered unconditionally, independent of the
      // `blockingApprovals` flag, because installation happens once and the
      // flag is toggled later. Gating the *install* on the flag is the bug
      // Codex caught: a user who flips the toggle in Settings would get no
      // gate at all until they reinstalled hooks. The route evaluates the
      // flag per request instead and returns `ask` — Claude's normal prompt —
      // whenever it is off, so a registered-but-disabled hook costs one
      // localhost round-trip and changes nothing else.
      //
      // Checked with `isApprovalCommand`, NOT `isManagedCommand`: an existing
      // install already has a managed PreToolUse entry, and the coarser test
      // would skip the upgrade forever.
      if (event === "PreToolUse") {
        const hasApproval = groups.some((g) =>
          g.hooks?.some((h) => isApprovalCommand(h.command ?? "")),
        );
        if (rewriteManaged(groups, isApprovalCommand, approvalCommand)) changed = true;
        if (!hasApproval) {
          groups.push({
            hooks: [
              { type: "command", command: approvalCommand, timeout: APPROVAL_HOOK_TIMEOUT_SEC },
            ],
          });
          changed = true;
        }
      }
    }
    if (!changed) return;
    await recordPreWrite(USER_SETTINGS_PATH, { label: "applyLiveActivity" });
    // Ensure parent directory exists (first-run case where ~/.claude/ exists but settings.json doesn't)
    await fs.mkdir(path.dirname(USER_SETTINGS_PATH), { recursive: true });
    await writeFileAtomic(USER_SETTINGS_PATH, JSON.stringify(doc, null, 2) + "\n");
  });
}

/**
 * Remove all Project Minder-managed hook entries from ~/.claude/settings.json.
 * Leaves any other hook entries untouched. Atomic write with COW snapshot.
 */
export async function removeLiveActivityHooks(): Promise<void> {
  await withFileLock(USER_SETTINGS_PATH, async () => {
    const doc = await readUserSettings(USER_SETTINGS_PATH);
    if (!doc.hooks || typeof doc.hooks !== "object") return;
    const hooksObj = doc.hooks as Record<string, HookEntry[]>;
    let changed = false;
    for (const event of Object.keys(hooksObj)) {
      const groups = hooksObj[event] as HookEntry[];
      const filtered: HookEntry[] = [];
      for (const group of groups) {
        const remaining = (group.hooks ?? []).filter((h) => !isManagedCommand(h.command ?? ""));
        if (remaining.length > 0) {
          filtered.push({ ...group, hooks: remaining });
        }
        if (remaining.length !== (group.hooks ?? []).length) changed = true;
      }
      if (filtered.length === 0) {
        delete hooksObj[event];
      } else {
        hooksObj[event] = filtered;
      }
    }
    if (!changed) return;
    await recordPreWrite(USER_SETTINGS_PATH, { label: "removeLiveActivity" });
    await writeFileAtomic(USER_SETTINGS_PATH, JSON.stringify(doc, null, 2) + "\n");
  });
}
