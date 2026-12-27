// Blocked alerts (plan task 94): a notification and a sound, and on macOS the dock badge,
// when a Commander blocks or a decision opens. The watcher hands each ledger record it
// handles to `handleRecord`; only a `blocked` or `needs-decision` report (a Commander
// turning blocked, a decision opening) raises anything, and each record raises it once: its
// id is saved in `<fleet home>/watcher/alerts.json` before the notification is sent, so a
// watcher restart never repeats one. The same file keeps the open alerts, whose count is the
// dock badge; a `resolved` report with the same key, or a later report from the same
// Commander that is not blocked, closes one. On Linux the alert is `notify-send` (libnotify)
// when it is on PATH; when it is not, the watcher logs one plain skip line per alert instead.
// Standard library only.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { LedgerRecord } from "./ledger.ts";
import { joinPath, type Platform, resolveProgram } from "./paths.ts";
import { ASKING_STATES, REPORT_KIND, RESOLVED, shownState } from "./report.ts";
import { SHIP_STATUS_KIND } from "./ship-report.ts";
import { refuseRealWrite } from "./test-guard.ts";

export type AlertKind = "blocked" | "decision";

export interface Alert {
  id: string;
  kind: AlertKind;
  spacedock: string;
  actor?: string;
  line: string;
  /** What closes it: the report key, or the Commander that raised it. */
  key: string;
}

/** A program and its arguments (never a shell line). */
export interface AlertCommand {
  program: string;
  args: string[];
}

const KEEP_IDS = 500;

/** The alert a ledger record calls for, or undefined. */
export function alertFromRecord(
  spacedock: string,
  record: LedgerRecord,
): Alert | undefined {
  if (record.kind !== REPORT_KIND && record.kind !== SHIP_STATUS_KIND)
    return undefined;
  const state = shownState(record.data);
  const line = record.data?.line;
  if (typeof line !== "string") return undefined;
  // What an agent could not establish is the First Mate's to answer: it is woken, the owner is not.
  if (state === "unknown") return undefined;
  if (state !== "blocked" && !ASKING_STATES.includes(state)) return undefined;
  const k = record.data?.key;
  return {
    id: record.id,
    kind: state === "blocked" ? "blocked" : "decision",
    spacedock,
    ...(record.actor === undefined ? {} : { actor: record.actor }),
    line,
    key:
      typeof k === "string" && k !== ""
        ? `${spacedock}:${k}`
        : `${spacedock}:${record.actor ?? record.id}`,
  };
}

export function alertTitle(a: Alert): string {
  return a.kind === "blocked" ? "Commander blocked" : "Decision needed";
}

function oneLine(s: string, max = 200): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

const appleStr = (s: string) =>
  `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const psStr = (s: string) => `'${s.replace(/'/g, "''")}'`;
const xml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** The commands that raise one alert on `platform`; `openCount` is the dock badge on macOS. */
export function alertCommands(
  a: Alert,
  platform: Platform | string,
  openCount: number,
): AlertCommand[] {
  const title = alertTitle(a);
  const body = oneLine(`${a.spacedock}: ${a.line}`);
  if (platform === "darwin")
    return [
      {
        program: "osascript",
        args: [
          "-e",
          `display notification ${appleStr(body)} with title ${appleStr(title)} sound name "Glass"`,
        ],
      },
      {
        program: "osascript",
        args: [
          "-l",
          "JavaScript",
          "-e",
          `ObjC.import("AppKit"); $.NSApplication.sharedApplication.dockTile.badgeLabel = ${JSON.stringify(openCount > 0 ? String(openCount) : "")};`,
        ],
      },
    ];
  if (platform === "win32") {
    const toast = `<toast><visual><binding template="ToastText02"><text id="1">${xml(title)}</text><text id="2">${xml(body)}</text></binding></visual><audio silent="true"/></toast>`;
    const script = [
      "[System.Media.SystemSounds]::Exclamation.Play()",
      "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
      "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
      "$x = New-Object Windows.Data.Xml.Dom.XmlDocument",
      `$x.LoadXml(${psStr(toast)})`,
      "$id = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'",
      "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($x))",
    ].join("; ");
    return [
      {
        program: "powershell",
        args: ["-NoProfile", "-NonInteractive", "-Command", script],
      },
    ];
  }
  if (platform === "linux")
    // Critical urgency keeps it on screen until dismissed, and most desktops sound it.
    return [
      {
        program: LINUX_NOTIFIER,
        args: [
          "--app-name=FleetCommand",
          "--urgency=critical",
          "--",
          title,
          body,
        ],
      },
    ];
  return [];
}

/** The Linux notifier (libnotify). */
export const LINUX_NOTIFIER = "notify-send";

/** Whether `program` is on this process's PATH. */
export function onPath(program: string): boolean {
  return (
    resolveProgram(program, {
      platform: process.platform as Platform,
      pathEnv: process.env.PATH ?? "",
    }) !== undefined
  );
}

/** The plain line logged when Linux has no notifier for an alert. */
export function skipLine(a: Alert): string {
  return `${LINUX_NOTIFIER} not found, alert skipped: ${alertTitle(a)}: ${oneLine(`${a.spacedock}: ${a.line}`)}`;
}

export type CommandRunner = (c: AlertCommand) => void;

/** Fire and forget: a failing notifier never stops the watcher. */
export const spawnRunner: CommandRunner = (c) => {
  try {
    const child = spawn(c.program, c.args, {
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // no notifier on this machine
  }
};

interface AlertState {
  notified: string[];
  open: Record<string, string>;
}

export function alertStatePath(fleetHome: string): string {
  return joinPath(
    { platform: process.platform as Platform },
    fleetHome,
    "watcher",
    "alerts.json",
  );
}

function readState(file: string): AlertState {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Partial<AlertState>;
    return {
      notified: Array.isArray(v.notified) ? v.notified.map(String) : [],
      open: v.open && typeof v.open === "object" ? { ...v.open } : {},
    };
  } catch {
    return { notified: [], open: {} };
  }
}

function writeState(file: string, s: AlertState): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, JSON.stringify(s));
  renameSync(tmp, file);
}

export interface AlertOptions {
  fleetHome: string;
  platform?: Platform | string;
  run?: CommandRunner;
  /** Linux only: whether a notifier program is present. Default: it is on PATH. */
  has?: (program: string) => boolean;
  /** Where the skip line goes when Linux has no notifier. */
  log?: (line: string) => void;
}

/**
 * Handle one ledger record: raise its alert once, and keep the open set. Returns the alert
 * raised, or undefined when the record raises nothing or was already raised.
 */
export function handleRecord(
  spacedock: string,
  record: LedgerRecord,
  o: AlertOptions,
): Alert | undefined {
  const platform = o.platform ?? process.platform;
  const run = o.run ?? spawnRunner;
  const file = alertStatePath(o.fleetHome);
  const alert = alertFromRecord(spacedock, record);
  const state = readState(file);
  if (alert === undefined) {
    // A resolved key, or the Commander moving on, closes its open alerts.
    const data = record.data ?? {};
    if (record.kind !== REPORT_KIND && record.kind !== SHIP_STATUS_KIND)
      return undefined;
    const before = Object.keys(state.open).length;
    const k = typeof data.key === "string" ? `${spacedock}:${data.key}` : "";
    if (data.state === RESOLVED && k !== "") delete state.open[k];
    else if (typeof data.state === "string" && record.actor !== undefined) {
      for (const [key, who] of Object.entries(state.open))
        if (who === `${spacedock}:${record.actor}`) delete state.open[key];
    }
    const after = Object.keys(state.open).length;
    if (after !== before) {
      writeState(file, state);
      if (platform === "darwin") for (const c of badgeOnly(after)) run(c);
    }
    return undefined;
  }
  if (state.notified.includes(alert.id)) return undefined;
  state.notified = [...state.notified, alert.id].slice(-KEEP_IDS);
  state.open[alert.key] = `${spacedock}:${alert.actor ?? alert.id}`;
  // Saved before it is sent: a repeat after a crash is lost rather than doubled.
  writeState(file, state);
  const has = o.has ?? onPath;
  for (const c of alertCommands(
    alert,
    platform,
    Object.keys(state.open).length,
  )) {
    if (platform === "linux" && !has(c.program)) {
      o.log?.(skipLine(alert));
      continue;
    }
    run(c);
  }
  return alert;
}

function badgeOnly(n: number): AlertCommand[] {
  return alertCommands(
    { id: "", kind: "blocked", spacedock: "", line: "", key: "" },
    "darwin",
    n,
  ).slice(1);
}
