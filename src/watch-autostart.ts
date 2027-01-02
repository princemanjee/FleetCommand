// Task P8.SS1.SH1.T81: the watcher runs on every machine, started by install and upgrade and again after a reboot.
//
// On 7 Dec the owner's recommended "Unblock it" decisions (auto-approve, task T75) were never approved because
// no machine ran `fleetctl watch`: only `fleetctl hq` started it, and nothing started it again after a reboot.
// Now each machine has a per-user timer that runs `fleetctl watch --ensure`, which waits for herdr-core
// and makes sure one watcher runs in its own kept terminal (`watch --terminal`):
//   macOS    a LaunchAgent, ~/Library/LaunchAgents/com.fleetcommand.watcher.plist: at login and every 30 s.
//            The watcher itself runs under herdr-core, which may read ~/Documents (where Mac spacedocks live);
//            the agent only asks the core to start it.
//   Windows  a scheduled task of the signed-in user (no administrator needed): every 30 s, on battery too,
//            through `conhost.exe --headless`, so no console window opens. Where the task is refused, a value in
//            HKCU\Software\Microsoft\Windows\CurrentVersion\Run, at login only.
//   Linux    a systemd user timer, ~/.config/systemd/user/fleet-watcher.{service,timer}: at boot and every
//            30 s. A machine with no systemd user session gets a line saying so.
// Each of the three starts no second run while one is still going (one waiting for the core, say).
// Task P32.SS1.SH2.T71: `watch --ensure` starts herdr-core where none runs, and that core must outlive the run that
// started it: launchd and systemd would end it with the run (AbandonProcessGroup, KillMode=process).
// Task P30.SS1.SH1.T38: Windows had only the Run value. On 24 Dec 2026 FleetCommand's window, its core and the
// watcher (one process tree) were all ended at 16:46; the window was opened again at 19:21 and nothing started the
// watcher until 19:31, by hand. A timer outside that tree cannot go down with it.
// Everything that touches the system goes through `run` and `files`, so a test never writes a real login item.
import { dirname, join } from "node:path";

export const AUTOSTART_LABEL = "com.fleetcommand.watcher";
export const RUN_KEY =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
export const RUN_VALUE = "FleetCommand watcher";
export const UNIT = "fleet-watcher";
/** The Windows scheduled task. */
export const TASK_NAME = "FleetCommand watcher";
/**
 * How often `watch --ensure` runs (a watcher that ended is started again). Half a minute, so that with the start itself
 * a watcher is back within a minute at worst.
 */
export const EVERY_SECONDS = 30;

export type Platform = "darwin" | "win32" | "linux";
export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}
export interface AutostartDeps {
  platform: Platform;
  home: string;
  /** The fleetctl program the login item starts (the installed one). */
  program: string;
  run: (argv: string[]) => Promise<RunResult>;
  files: {
    read: (path: string) => string | undefined;
    write: (path: string, text: string) => void;
    remove: (path: string) => void;
  };
  /** The user's numeric id (macOS launchctl domain). */
  uid?: number;
  /** The Windows task's name (a proof uses its own); TASK_NAME when unset. */
  taskName?: string;
}
export interface AutostartState {
  on: boolean;
  /** Where the login item lives (a file, or the registry value). */
  where: string;
  /** The command it runs, as written there. */
  command?: string;
  /** True when it is not what this build would put there (another program, an older interval, Windows' Run value). */
  stale?: boolean;
}

const xml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export const plistPath = (home: string) =>
  join(home, "Library", "LaunchAgents", `${AUTOSTART_LABEL}.plist`);
export const unitDir = (home: string) =>
  join(home, ".config", "systemd", "user");

const every = `${EVERY_SECONDS} s`;

/** The LaunchAgent: `fleetctl watch --ensure` at login and every EVERY_SECONDS. */
export function launchAgentPlist(program: string, home: string): string {
  const log = join(home, "Library", "Logs", "fleet-watcher-autostart.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${AUTOSTART_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(program)}</string>
    <string>watch</string>
    <string>--ensure</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>StartInterval</key>
  <integer>${EVERY_SECONDS}</integer>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}

/** The Run value: the installed fleetctl through a headless console, so no window opens at login. */
export function runValue(program: string): string {
  return `conhost.exe --headless "${program}" watch --ensure`;
}

const TASK_STARTS = ["2026-01-01T00:00:00", "2026-01-01T00:00:30"];
const TASK_PROGRAM = "conhost.exe";
const taskArguments = (program: string) =>
  runValue(program).slice(TASK_PROGRAM.length + 1);

/**
 * The scheduled task. Windows repeats a trigger once a minute at most, so there are two, half a minute apart. The repetition has no end, a missed run (the machine was off or asleep) is made up, a run still
 * going is never joined by a second, and a laptop on battery is served too (Windows leaves it out by default).
 */
export function taskXml(program: string): string {
  const triggers = TASK_STARTS.map(
    (at) => `    <TimeTrigger>
      <Repetition>
        <Interval>PT1M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
      <StartBoundary>${at}</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>`,
  ).join("\n");
  return `<?xml version="1.0"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Keeps the FleetCommand watcher running (fleetctl watch autostart)</Description>
  </RegistrationInfo>
  <Triggers>
${triggers}
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${TASK_PROGRAM}</Command>
      <Arguments>${xml(taskArguments(program))}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

export function systemdUnits(program: string): {
  service: string;
  timer: string;
} {
  const q = program.includes(" ") ? `"${program}"` : program;
  return {
    service: `[Unit]
Description=FleetCommand watcher (fleetctl watch --ensure)

[Service]
Type=oneshot
KillMode=process
ExecStart=${q} watch --ensure
`,
    timer: `[Unit]
Description=Keep the FleetCommand watcher running

[Timer]
OnBootSec=${EVERY_SECONDS}
OnUnitActiveSec=${EVERY_SECONDS}
AccuracySec=1

[Install]
WantedBy=timers.target
`,
  };
}

/** Whether the login item is there, and what it runs. */
export async function autostartStatus(
  d: AutostartDeps,
): Promise<AutostartState> {
  if (d.platform === "darwin") {
    const where = plistPath(d.home);
    const text = d.files.read(where);
    if (text === undefined) return { on: false, where };
    const words = [
      ...(/<array>([\s\S]*?)<\/array>/.exec(text)?.[1] ?? "").matchAll(
        /<string>([^<]*)<\/string>/g,
      ),
    ].map((m) => m[1] as string);
    return {
      on: true,
      where,
      command: words.join(" "),
      stale: text !== launchAgentPlist(d.program, d.home),
    };
  }
  if (d.platform === "win32") {
    const name = d.taskName ?? TASK_NAME;
    const where = `the scheduled task "${name}"`;
    const t = await d.run(["schtasks", "/query", "/tn", name, "/xml"]);
    if (t.code === 0) {
      const part = (n: string) =>
        new RegExp(`<${n}>([^<]*)</${n}>`)
          .exec(t.stdout)?.[1]
          ?.replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, "&");
      const command = `${part("Command")} ${part("Arguments")}`;
      return {
        on: true,
        where,
        command,
        stale:
          command !== runValue(d.program) ||
          !TASK_STARTS.every((at) =>
            t.stdout.includes(`<StartBoundary>${at}<`),
          ),
      };
    }
    const r = await d.run(["reg", "query", RUN_KEY, "/v", RUN_VALUE]);
    const command =
      r.code === 0 ? /REG_SZ\s+(.+?)\s*$/m.exec(r.stdout)?.[1] : undefined;
    // At login only: always worth another try at the task.
    return command === undefined
      ? { on: false, where }
      : { on: true, where: `${RUN_KEY}\\${RUN_VALUE}`, command, stale: true };
  }
  const where = join(unitDir(d.home), `${UNIT}.timer`);
  const service = d.files.read(join(unitDir(d.home), `${UNIT}.service`));
  const timer = d.files.read(where);
  if (timer === undefined || service === undefined) return { on: false, where };
  const command = /^ExecStart=(.+)$/m.exec(service)?.[1];
  const want = systemdUnits(d.program);
  return {
    on: true,
    where,
    command,
    stale: service !== want.service || timer !== want.timer,
  };
}

/**
 * Add (or bring up to date) the login item. Returns a line to print. Never throws: a machine where it cannot be
 * added says why, and install or upgrade carries on.
 */
export async function enableAutostart(d: AutostartDeps): Promise<{
  ok: boolean;
  line: string;
}> {
  try {
    const before = await autostartStatus(d);
    if (before.on && !before.stale)
      return {
        ok: true,
        line: `watcher autostart: already on (${before.where})`,
      };
    if (d.platform === "darwin") {
      const path = plistPath(d.home);
      d.files.write(path, launchAgentPlist(d.program, d.home));
      const domain = `gui/${d.uid ?? 501}`;
      // A loaded older copy is taken out first; "not loaded" is fine.
      await d.run(["launchctl", "bootout", `${domain}/${AUTOSTART_LABEL}`]);
      const r = await d.run(["launchctl", "bootstrap", domain, path]);
      if (r.code !== 0)
        return {
          ok: false,
          line: `watcher autostart: wrote ${path} but launchctl bootstrap failed: ${(r.stderr || r.stdout).trim() || `exit ${r.code}`}`,
        };
      return {
        ok: true,
        line: `watcher autostart: on (${path}, at login and every ${every})`,
      };
    }
    if (d.platform === "win32") {
      const name = d.taskName ?? TASK_NAME;
      const file = join(d.home, `.fleet-watcher-task-${process.pid}.xml`);
      d.files.write(file, taskXml(d.program));
      const task = await d
        .run(["schtasks", "/create", "/tn", name, "/xml", file, "/f"])
        .finally(() => d.files.remove(file));
      if (task.code === 0) {
        // The task does what the Run value did, and more often.
        await d.run(["reg", "delete", RUN_KEY, "/v", RUN_VALUE, "/f"]);
        return {
          ok: true,
          line: `watcher autostart: on (the scheduled task "${name}", every ${every})`,
        };
      }
      const why = (task.stderr || task.stdout).trim() || `exit ${task.code}`;
      const r = await d.run([
        "reg",
        "add",
        RUN_KEY,
        "/v",
        RUN_VALUE,
        "/t",
        "REG_SZ",
        "/d",
        runValue(d.program),
        "/f",
      ]);
      if (r.code !== 0)
        return {
          ok: false,
          line: `watcher autostart: reg add failed: ${(r.stderr || r.stdout).trim() || `exit ${r.code}`}`,
        };
      return {
        ok: true,
        line: `watcher autostart: at login only (${RUN_KEY}\\${RUN_VALUE}): a watcher that ends is not started again, for Windows refused the scheduled task: ${why}`,
      };
    }
    const dir = unitDir(d.home);
    const u = systemdUnits(d.program);
    const probe = await d.run(["systemctl", "--user", "show-environment"]);
    if (probe.code !== 0)
      return {
        ok: false,
        line: "watcher autostart: this machine has no systemd user session; start the watcher with `fleetctl watch --terminal` after each boot",
      };
    d.files.write(join(dir, `${UNIT}.service`), u.service);
    d.files.write(join(dir, `${UNIT}.timer`), u.timer);
    await d.run(["systemctl", "--user", "daemon-reload"]);
    // A timer already running keeps its old interval until it is started again.
    await d.run(["systemctl", "--user", "stop", `${UNIT}.timer`]);
    const r = await d.run([
      "systemctl",
      "--user",
      "enable",
      "--now",
      `${UNIT}.timer`,
    ]);
    if (r.code !== 0)
      return {
        ok: false,
        line: `watcher autostart: systemctl --user enable failed: ${(r.stderr || r.stdout).trim() || `exit ${r.code}`}`,
      };
    return {
      ok: true,
      line: `watcher autostart: on (${dir}/${UNIT}.timer, at boot and every ${every})`,
    };
  } catch (e) {
    return {
      ok: false,
      line: `watcher autostart: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/** Take the login item away (`fleetctl watch autostart off`). The running watcher is left alone. */
export async function disableAutostart(d: AutostartDeps): Promise<{
  ok: boolean;
  line: string;
}> {
  try {
    if (d.platform === "darwin") {
      await d.run([
        "launchctl",
        "bootout",
        `gui/${d.uid ?? 501}/${AUTOSTART_LABEL}`,
      ]);
      d.files.remove(plistPath(d.home));
    } else if (d.platform === "win32") {
      const name = d.taskName ?? TASK_NAME;
      await d.run(["schtasks", "/delete", "/tn", name, "/f"]);
      await d.run(["reg", "delete", RUN_KEY, "/v", RUN_VALUE, "/f"]);
    } else {
      await d.run(["systemctl", "--user", "disable", "--now", `${UNIT}.timer`]);
      d.files.remove(join(unitDir(d.home), `${UNIT}.timer`));
      d.files.remove(join(unitDir(d.home), `${UNIT}.service`));
    }
    return { ok: true, line: "watcher autostart: off" };
  } catch (e) {
    return {
      ok: false,
      line: `watcher autostart: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/** The real system: node's file calls and a spawned program. */
export async function realAutostartDeps(
  program: string,
): Promise<AutostartDeps> {
  const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } =
    await import("node:fs");
  const { homedir, userInfo } = await import("node:os");
  const { spawn } = await import("node:child_process");
  return {
    platform: process.platform as Platform,
    home: homedir(),
    program,
    uid: process.platform === "darwin" ? userInfo().uid : undefined,
    run: (argv) =>
      new Promise((resolve) => {
        const [cmd, ...rest] = argv;
        let stdout = "";
        let stderr = "";
        try {
          const c = spawn(cmd as string, rest, { windowsHide: true });
          c.stdout?.on("data", (b) => {
            stdout += String(b);
          });
          c.stderr?.on("data", (b) => {
            stderr += String(b);
          });
          c.on("error", (e) =>
            resolve({ code: 127, stdout, stderr: String(e.message) }),
          );
          c.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
        } catch (e) {
          resolve({
            code: 127,
            stdout,
            stderr: e instanceof Error ? e.message : String(e),
          });
        }
      }),
    files: {
      read: (p) => (existsSync(p) ? readFileSync(p, "utf8") : undefined),
      write: (p, text) => {
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, text, "utf8");
      },
      remove: (p) => rmSync(p, { force: true }),
    },
  };
}
