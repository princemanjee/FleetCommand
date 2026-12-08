// Task P8.SS1.SH1.T81: the watcher runs on every machine, started by install and upgrade and again after a reboot.
//
// On 7 Dec the owner's recommended "Unblock it" decisions (auto-approve, task T75) were never approved because
// no machine ran `fleetctl watch`: only `fleetctl hq` started it, and nothing started it again after a reboot.
// Now each machine has a per-user login item that runs `fleetctl watch --ensure`, which waits for herdr-core
// and makes sure one watcher runs in its own kept terminal (`watch --terminal`):
//   macOS    a LaunchAgent, ~/Library/LaunchAgents/com.fleetcommand.watcher.plist: at login and every 5 minutes.
//            The watcher itself runs under herdr-core, which may read ~/Documents (where Mac spacedocks live);
//            the agent only asks the core to start it.
//   Windows  a value in HKCU\Software\Microsoft\Windows\CurrentVersion\Run (no administrator needed): at login,
//            through `conhost.exe --headless`, so no console window opens.
//   Linux    a systemd user timer, ~/.config/systemd/user/fleet-watcher.{service,timer}: at boot and every
//            5 minutes. A machine with no systemd user session gets a line saying so.
// Everything that touches the system goes through `run` and `files`, so a test never writes a real login item.
import { dirname, join } from "node:path";

export const AUTOSTART_LABEL = "com.fleetcommand.watcher";
export const RUN_KEY =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
export const RUN_VALUE = "FleetCommand watcher";
export const UNIT = "fleet-watcher";
/** How often the Mac and Linux items run `watch --ensure` again (a watcher that died is started again). */
export const EVERY_SECONDS = 300;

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
}
export interface AutostartState {
  on: boolean;
  /** Where the login item lives (a file, or the registry value). */
  where: string;
  /** The command it runs, as written there. */
  command?: string;
  /** True when it runs a program other than `program` (an older install). */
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
ExecStart=${q} watch --ensure
`,
    timer: `[Unit]
Description=Keep the FleetCommand watcher running

[Timer]
OnBootSec=60
OnUnitActiveSec=${EVERY_SECONDS}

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
      stale: words.join(" ") !== `${xml(d.program)} watch --ensure`,
    };
  }
  if (d.platform === "win32") {
    const where = `${RUN_KEY}\\${RUN_VALUE}`;
    const r = await d.run(["reg", "query", RUN_KEY, "/v", RUN_VALUE]);
    if (r.code !== 0) return { on: false, where };
    const command = /REG_SZ\s+(.+?)\s*$/m.exec(r.stdout)?.[1];
    return {
      on: command !== undefined,
      where,
      command,
      stale: command !== runValue(d.program),
    };
  }
  const where = join(unitDir(d.home), `${UNIT}.timer`);
  const service = d.files.read(join(unitDir(d.home), `${UNIT}.service`));
  if (d.files.read(where) === undefined || service === undefined)
    return { on: false, where };
  const command = /^ExecStart=(.+)$/m.exec(service)?.[1];
  return {
    on: true,
    where,
    command,
    stale:
      command !==
      systemdUnits(d.program).service.match(/^ExecStart=(.+)$/m)?.[1],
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
        line: `watcher autostart: on (${path}, at login and every ${EVERY_SECONDS / 60} min)`,
      };
    }
    if (d.platform === "win32") {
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
        line: `watcher autostart: on (${RUN_KEY}\\${RUN_VALUE}, at login)`,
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
      line: `watcher autostart: on (${dir}/${UNIT}.timer, at boot and every ${EVERY_SECONDS / 60} min)`,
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
