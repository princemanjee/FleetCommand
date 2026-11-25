// Wait for the owner (ticket 35). A step that opens a real Herdr window, takes a screenshot or
// moves the mouse or focus goes through `waitForOwner` first. If the owner used the keyboard or
// mouse in the last few minutes, the step holds and a small always-on-top pop-up says what wants
// to run, with "Run now" and "Later". "Run now" lets it go; "Later" keeps the hold until the owner
// has been idle for the set time; saying nothing does the same. When no one is at the computer it
// runs without asking. Idle time is Windows GetLastInputInfo or the macOS HID idle time.
// A setting turns it off for unattended machines. Everything outside the decision (the idle
// reading, the pop-up, the sleep) is passed in, so a test uses stand-ins and opens nothing.
import { spawn, spawnSync } from "node:child_process";
import {
  defaultFleetSettings,
  getFleetHome,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import type { Platform } from "./paths.ts";

/** How long the owner must have been idle before a held step runs. */
export const DEFAULT_IDLE_SECONDS = 180;
export const OWNER_WAIT_ENV = "FLEET_OWNER_WAIT";
export const OWNER_IDLE_ENV = "FLEET_OWNER_IDLE_SECONDS";

export interface OwnerWaitSettings {
  enabled: boolean;
  idleSeconds: number;
}

/** The setting: the environment first (`off`/`on`, seconds), then the fleet home's settings.json. */
export function ownerWaitSettings(
  env: Record<string, string | undefined> = process.env,
  homeDir?: string,
): OwnerWaitSettings {
  let saved: ReturnType<typeof readFleetSettings> = null;
  try {
    saved = readFleetSettings(homeDir ?? getFleetHome({ env }));
  } catch {
    saved = null;
  }
  const flag = (env[OWNER_WAIT_ENV] ?? "").trim().toLowerCase();
  const enabled =
    flag === "off" || flag === "0" || flag === "false"
      ? false
      : flag === "on" || flag === "1" || flag === "true"
        ? true
        : saved?.owner_wait !== "off";
  const fromEnv = Number(env[OWNER_IDLE_ENV]);
  const idleSeconds =
    Number.isFinite(fromEnv) && fromEnv > 0
      ? fromEnv
      : (saved?.owner_idle_seconds ?? DEFAULT_IDLE_SECONDS);
  return { enabled, idleSeconds };
}

export type OwnerChoice = "run-now" | "later";

export interface OwnerPrompt {
  /** What the owner pressed; undefined when the pop-up closed with no answer. */
  choice: Promise<OwnerChoice | undefined>;
  close(): void;
}

export interface OwnerWaitDeps {
  settings: OwnerWaitSettings;
  /** Seconds since the owner last used the keyboard or mouse; undefined when it cannot be read. */
  idleSeconds(): number | undefined;
  /** Show the pop-up; undefined when this machine cannot show one (the step still waits). */
  prompt(what: string): OwnerPrompt | undefined;
  sleep(ms: number): Promise<void>;
  /** How often the idle time is read while holding (default 2000). */
  pollMs?: number;
  /** Told once when the step starts to hold. */
  onHold?(what: string): void;
}

/**
 * How the step was cleared: `off` (the setting is off), `clear` (the owner was already idle or
 * the idle time cannot be read), `idle` (held, then the owner went idle) or `run-now`.
 */
export type OwnerWaitResult = "off" | "clear" | "idle" | "run-now";

export async function waitForOwner(
  what: string,
  deps: OwnerWaitDeps,
): Promise<OwnerWaitResult> {
  if (!deps.settings.enabled) return "off";
  const limit = deps.settings.idleSeconds;
  const idle = (): boolean => {
    const s = deps.idleSeconds();
    return s === undefined || s >= limit;
  };
  if (idle()) return "clear";

  deps.onHold?.(what);
  const pop = deps.prompt(what);
  let choice: OwnerChoice | undefined;
  void pop?.choice.then(
    (c) => {
      choice = c;
    },
    () => {},
  );
  const pollMs = deps.pollMs ?? 2000;
  try {
    for (;;) {
      if (choice === "run-now") return "run-now";
      if (idle()) return "idle";
      // "Later" or a closed pop-up: keep holding, and never ask again.
      await Promise.race([
        deps.sleep(pollMs),
        ...(pop === undefined ? [] : [pop.choice.catch(() => undefined)]),
      ]);
    }
  } finally {
    pop?.close();
  }
}

// --- reading the idle time ---------------------------------------------------------------

/** The Windows script: milliseconds since the last input (GetLastInputInfo). */
export const WINDOWS_IDLE_SCRIPT =
  "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class FcIdle{[StructLayout(LayoutKind.Sequential)]struct LII{public uint cbSize;public uint dwTime;}[DllImport(\"user32.dll\")]static extern bool GetLastInputInfo(ref LII p);public static uint Ms(){LII i=new LII();i.cbSize=8;GetLastInputInfo(ref i);return unchecked((uint)Environment.TickCount-i.dwTime);}}'; [FcIdle]::Ms()";

/** Seconds from the Windows script's output. */
export function parseWindowsIdle(stdout: string): number | undefined {
  const ms = Number(stdout.trim().split(/\s+/).pop());
  return Number.isFinite(ms) && ms >= 0 ? ms / 1000 : undefined;
}

/** Seconds from `ioreg -c IOHIDSystem` output (`"HIDIdleTime" = <nanoseconds>`). */
export function parseMacIdle(stdout: string): number | undefined {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(stdout);
  return m === null ? undefined : Number(m[1]) / 1e9;
}

export type IdleReader = (
  program: string,
  args: string[],
) => string | undefined;

const spawnReader: IdleReader = (program, args) => {
  const r = spawnSync(program, args, {
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
  });
  return r.status === 0 ? r.stdout : undefined;
};

export function readIdleSeconds(
  platform: Platform | string = process.platform,
  run: IdleReader = spawnReader,
): number | undefined {
  if (platform === "win32") {
    const out = run("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      WINDOWS_IDLE_SCRIPT,
    ]);
    return out === undefined ? undefined : parseWindowsIdle(out);
  }
  if (platform === "darwin") {
    const out = run("ioreg", ["-c", "IOHIDSystem"]);
    return out === undefined ? undefined : parseMacIdle(out);
  }
  return undefined;
}

// --- the pop-up --------------------------------------------------------------------------

/**
 * The Windows pop-up: always on top, in the bottom-right corner, and it never takes focus or the
 * keyboard (WS_EX_NOACTIVATE), so it cannot disturb what the owner is typing. "Later" and "Run now".
 * It prints `run-now` or `later`.
 */
export const WINDOWS_PROMPT_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @"
public class QuietForm : System.Windows.Forms.Form {
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override System.Windows.Forms.CreateParams CreateParams {
    get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x00000008; return p; }
  }
}
"@
$f = New-Object QuietForm
$f.Text = 'FleetCommand'; $f.TopMost = $true; $f.FormBorderStyle = 'FixedToolWindow'
$f.Size = New-Object System.Drawing.Size(380, 150); $f.StartPosition = 'Manual'
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$f.Location = New-Object System.Drawing.Point(($wa.Right - 400), ($wa.Bottom - 170))
$l = New-Object System.Windows.Forms.Label
$l.Location = New-Object System.Drawing.Point(12, 10); $l.Size = New-Object System.Drawing.Size(350, 50)
$l.Text = $env:FLEET_WAIT_WHAT + " will open windows or move the mouse. It is waiting until you have stopped working."
$f.Controls.Add($l)
$b = New-Object System.Windows.Forms.Button; $b.Text = 'Later'; $b.Location = New-Object System.Drawing.Point(12, 70); $b.Size = New-Object System.Drawing.Size(110, 30)
$r = New-Object System.Windows.Forms.Button; $r.Text = 'Run now'; $r.Location = New-Object System.Drawing.Point(132, 70); $r.Size = New-Object System.Drawing.Size(110, 30)
$b.Add_Click({ [Console]::Out.Write('later'); $f.Close() })
$r.Add_Click({ [Console]::Out.Write('run-now'); $f.Close() })
$f.Controls.Add($b); $f.Controls.Add($r)
[System.Windows.Forms.Application]::Run($f)
`;

/**
 * The program and arguments of the pop-up. What the step is goes in the environment variable
 * `FLEET_WAIT_WHAT`, never in the script text. The program prints `run-now` or `later`.
 */
export function promptCommand(
  platform: Platform | string,
): { program: string; args: string[] } | undefined {
  if (platform === "win32")
    return {
      program: "powershell",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-EncodedCommand",
        Buffer.from(WINDOWS_PROMPT_SCRIPT, "utf16le").toString("base64"),
      ],
    };
  if (platform === "darwin")
    return {
      program: "osascript",
      args: [
        "-e",
        'set w to system attribute "FLEET_WAIT_WHAT"',
        "-e",
        'set r to button returned of (display dialog ("Waiting for you to stop working before this runs (it opens a window or moves the mouse):" & return & w) with title "FleetCommand" buttons {"Later", "Run now"} default button "Later")',
        "-e",
        'if r is "Run now" then return "run-now"',
        "-e",
        'return "later"',
      ],
    };
  return undefined;
}

/** The real pop-up: runs `promptCommand` and reads its answer. */
export function showPrompt(
  what: string,
  platform: Platform | string = process.platform,
): OwnerPrompt | undefined {
  const c = promptCommand(platform);
  if (c === undefined) return undefined;
  try {
    const child = spawn(c.program, c.args, {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: false,
      env: { ...process.env, FLEET_WAIT_WHAT: what },
    });
    let out = "";
    child.stdout?.on("data", (d) => {
      out += String(d);
    });
    const choice = new Promise<OwnerChoice | undefined>((resolve) => {
      child.on("error", () => resolve(undefined));
      child.on("close", () => {
        const t = out.trim();
        resolve(
          t === "run-now" ? "run-now" : t === "later" ? "later" : undefined,
        );
      });
    });
    return {
      choice,
      close: () => {
        try {
          child.kill();
        } catch {
          // already gone
        }
      },
    };
  } catch {
    return undefined;
  }
}

/** The real dependencies for this machine. */
export function realOwnerWaitDeps(
  env: Record<string, string | undefined> = process.env,
  homeDir?: string,
): OwnerWaitDeps {
  return {
    settings: ownerWaitSettings(env, homeDir),
    idleSeconds: () => readIdleSeconds(),
    prompt: (what) => showPrompt(what),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

/** The one shared step: hold here until the owner is idle or says run. */
export function holdForOwner(what: string): Promise<OwnerWaitResult> {
  return waitForOwner(what, realOwnerWaitDeps());
}

/** A bun test timeout long enough to cover a hold (4 hours) plus the step's own time. */
export const OWNER_HOLD_TEST_TIMEOUT_MS = 4 * 3600_000 + 600_000;

// --- the command -------------------------------------------------------------------------

export interface OwnerCommandOptions {
  out: (l: string) => void;
  err: (l: string) => void;
  /** Tests pass stand-ins; the command line uses the real ones. */
  deps?: OwnerWaitDeps;
  homeDir?: string;
  env?: Record<string, string | undefined>;
}

const OWNER_USAGE =
  "Usage: fleetctl owner wait <what it will run>\n       fleetctl owner set <on|off> [--idle <seconds>]\n       fleetctl owner show";

/** `fleetctl owner wait|set|show`: the same on the PC and the Mac. */
export async function runOwnerCommand(
  args: string[],
  o: OwnerCommandOptions,
): Promise<number> {
  const env = o.env ?? process.env;
  const [verb, ...rest] = args;
  if (verb === "show") {
    const s = ownerWaitSettings(env, o.homeDir);
    o.out(`wait ${s.enabled ? "on" : "off"}, idle ${s.idleSeconds} seconds`);
    return 0;
  }
  if (verb === "wait") {
    const what = rest.join(" ").trim();
    if (what === "") {
      o.err(OWNER_USAGE);
      return 1;
    }
    const deps = o.deps ?? realOwnerWaitDeps(env, o.homeDir);
    const r = await waitForOwner(what, {
      ...deps,
      onHold: (w) => o.err(`holding for the owner: ${w}`),
    });
    o.out(r);
    return 0;
  }
  if (verb === "set") {
    const value = rest[0];
    if (value !== "on" && value !== "off") {
      o.err(OWNER_USAGE);
      return 1;
    }
    let idle: number | undefined;
    if (rest[1] === "--idle") {
      idle = Number(rest[2]);
      if (!Number.isFinite(idle) || idle <= 0) {
        o.err("--idle needs a number of seconds above 0");
        return 1;
      }
    } else if (rest.length > 1) {
      o.err(OWNER_USAGE);
      return 1;
    }
    const home = o.homeDir ?? getFleetHome({ env });
    const cur = readFleetSettings(home) ?? defaultFleetSettings();
    writeFleetSettings(home, {
      ...cur,
      owner_wait: value,
      ...(idle === undefined ? {} : { owner_idle_seconds: idle }),
    });
    o.out(`owner wait ${value}`);
    return 0;
  }
  o.err(OWNER_USAGE);
  return 1;
}
