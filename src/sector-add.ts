// Install Issue 04: `fleetctl sector add <user@host> [--name <name>]`, run from any machine already in
// the fleet. It reaches the new machine over SSH, tells its OS, streams the matching one-line installer
// there and runs it, then joins it with herdr-core's machine.add so it shows in `fleetctl sector ls`.
// A Linux machine gets the same POSIX installer as a Mac (Install Issue 13). A target may carry an SSH
// port (`user@host:2221`), as herdr-core's own targets do. A machine whose fleetctl already works
// is only joined: nothing is installed there and its version is said (task P30.SS1.SH1.T56). Run again on a
// joined machine it reconnects it, never adding it twice, and runs the installer again only when
// fleetctl does not work there. Every program starts from an argument list; the installers ride in on standard input.
//
// Bug B42: run on a Windows machine inside a non-interactive ssh session (no console), Win32-OpenSSH's
// ssh.exe never exits when its stderr is a pipe of this process: it printed its answer, then sat
// there, and `sector add` hung with no further output. Captured output now goes to temp files, which
// ssh.exe closes normally, and every ssh run and every herdr-core call has a time limit that ends it
// with a message saying what did not answer.
import { spawn } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import pcInstaller from "../scripts/install.ps1" with { type: "text" };
// The installers travel inside fleetctl, so the copy sent is the one this fleetctl was built with.
import macInstaller from "../scripts/install.sh" with { type: "text" };
import { selfCore } from "./fleet-roster.ts";
import { FLEETCTL_INSTALL_PATHS } from "./fleets.ts";
import type { HcClient } from "./herdr/client.ts";
import { HcRpcError } from "./herdr/client.ts";
import { type Platform, realThrowawayReason } from "./install-scope.ts";
import {
  listSectors,
  type SectorCommandOptions,
  withClient,
} from "./sector.ts";
import { type MembersOptions, shareChange } from "./sector-members.ts";
import { seconds, withTimeLimit } from "./time-limit.ts";
import { PATH_REFRESH } from "./windows-path.ts";

export const SECTOR_ADD_USAGE =
  "Usage: fleetctl sector add <user@host> [--name <name>]";

/** One ssh run: `argv` is everything after `ssh`; `target` is the user@host inside it (no port). */
export interface SshCall {
  argv: string[];
  target: string;
  /** Bytes for the remote program's standard input. */
  input?: string;
  /** Show the remote program's output as it comes (the installer), rather than capture it. */
  stream?: boolean;
  /** Stop ssh after this long (default: PROBE_TIMEOUT_MS, or INSTALL_TIMEOUT_MS when streaming). */
  timeoutMs?: number;
}

export interface SshResult {
  /** ssh's exit code: the remote program's, 255 when ssh itself could not connect, 124 when it ran out of time. */
  code: number;
  stdout: string;
  stderr: string;
  /** ssh was stopped because it ran past its time limit. */
  timedOut?: boolean;
}

/** One short command over ssh (uname, ver, id): far longer than a working one takes. */
export const PROBE_TIMEOUT_MS = 90_000;
/** The installer: it may build FleetCommand from source. */
export const INSTALL_TIMEOUT_MS = 45 * 60_000;
/** One herdr-core call that dials the new machine (machine.add, machine.connect). */
export const JOIN_TIMEOUT_MS = 120_000;

export type SshRunner = (c: SshCall) => Promise<SshResult>;

/** Never ask for a password or a host-key answer: a machine that needs one is not reachable yet. */
const SSH_OPTIONS = [
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=15",
  "-o",
  "StrictHostKeyChecking=accept-new",
];

/**
 * Run `program argv` with `input` on its standard input and wait for it, at most `timeoutMs`.
 * Captured output is written to temp files rather than pipes (B42: ssh.exe in a console-less
 * session never exits while its stderr is a pipe); `stream` passes this process's own output on.
 */
export function runCaptured(
  program: string,
  argv: string[],
  o: { input?: string; stream?: boolean; timeoutMs: number },
): Promise<SshResult> {
  return new Promise((resolve) => {
    const dir = o.stream
      ? undefined
      : mkdtempSync(joinPath(tmpdir(), "fc-ssh-"));
    const outFile = dir === undefined ? undefined : joinPath(dir, "out");
    const errFile = dir === undefined ? undefined : joinPath(dir, "err");
    const fds =
      outFile === undefined || errFile === undefined
        ? undefined
        : [openSync(outFile, "w"), openSync(errFile, "w")];
    let settled = false;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (f: string | undefined) => {
      try {
        return f === undefined ? "" : readFileSync(f, "utf8");
      } catch {
        return "";
      }
    };
    const finish = (code: number, extra = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const fd of fds ?? []) closeSync(fd);
      const stdout = read(outFile);
      const stderr = `${read(errFile)}${extra}`;
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
      resolve({ code, stdout, stderr, ...(timedOut ? { timedOut } : {}) });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(program, argv, {
        stdio: [
          "pipe",
          fds === undefined ? "inherit" : (fds[0] as number),
          fds === undefined ? "inherit" : (fds[1] as number),
        ],
        windowsHide: true,
      });
    } catch (e) {
      for (const fd of fds ?? []) closeSync(fd);
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
      resolve({
        code: 255,
        stdout: "",
        stderr: e instanceof Error ? e.message : String(e),
      });
      return;
    }
    timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      finish(124, `\nstopped after ${seconds(o.timeoutMs)} with no end`);
    }, o.timeoutMs);
    child.on("error", (e) => finish(255, e.message));
    child.on("close", (code) => finish(code ?? 255));
    child.stdin?.on("error", () => {});
    child.stdin?.end(o.input ?? "");
  });
}

/** The real ssh, started from an argument list. */
export const runSsh: SshRunner = (c) =>
  runCaptured("ssh", c.argv, {
    ...(c.input === undefined ? {} : { input: c.input }),
    ...(c.stream ? { stream: true } : {}),
    timeoutMs:
      c.timeoutMs ?? (c.stream ? INSTALL_TIMEOUT_MS : PROBE_TIMEOUT_MS),
  });

export type TargetOs = "mac" | "pc" | "linux";

const OS_LABEL: Record<TargetOs, string> = {
  mac: "macOS",
  pc: "Windows",
  linux: "Linux",
};

/** `user@host:port` as ssh takes it: the destination and, when given, `-p <port>`. */
export function sshDestination(target: string): {
  dest: string;
  port?: string;
} {
  const m = /^(.*):(\d+)$/.exec(target);
  if (m === null || (m[1] ?? "").includes(":")) return { dest: target };
  return { dest: m[1] as string, port: m[2] as string };
}

/** What `uname -s` printed, as a target OS; Git Bash or Cygwin as a PC's ssh shell is still a PC. */
export function osFromUname(text: string): TargetOs | undefined {
  const s = text.trim();
  if (s === "Darwin") return "mac";
  if (s === "Linux") return "linux";
  if (/^(MINGW|MSYS|CYGWIN|Windows)/i.test(s)) return "pc";
  return undefined;
}

/** How a PC is told when uname is missing: `ver` under cmd.exe (the default ssh shell), then the
 *  cmd form for a PC whose ssh shell is PowerShell. */
export const PC_PROBES: readonly string[][] = [["ver"], ["cmd", "/c", "ver"]];

/** The PowerShell bootstrap: save the script arriving on standard input to a temp file and run it
 *  with `powershell -File`, the installer's own local mode, passing its exit code back (B40). A
 *  PowerShell started with -EncodedCommand writes its host and error streams to stderr as raw
 *  CLIXML, and a script block cannot `exit` with a code; the -File child does neither. */
const PS_BOOTSTRAP = [
  "$ProgressPreference = 'SilentlyContinue'",
  // B41: sshd's PATH is the one it started with; the user's PATH (bun, fleetctl) is loaded first.
  PATH_REFRESH,
  "$f = Join-Path ([IO.Path]::GetTempPath()) ('fleetcommand-install-' + [guid]::NewGuid() + '.ps1')",
  "[IO.File]::WriteAllText($f, [Console]::In.ReadToEnd(), (New-Object Text.UTF8Encoding $true))",
  "$code = 1",
  "try { & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $f; if ($null -ne $LASTEXITCODE) { $code = $LASTEXITCODE } }",
  "finally { Remove-Item -Force $f -ErrorAction SilentlyContinue }",
  "exit $code",
].join("\n");

/** A PowerShell script as a remote command: encoded, so neither cmd.exe nor PowerShell as the ssh
 *  shell can split or reinterpret it. */
function encodedPowerShell(script: string): string[] {
  return [
    "powershell",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64"),
  ];
}

/**
 * The remote command that prints the version of a fleetctl that works there, else exits 1 (task
 * P30.SS1.SH1.T56). An ssh session's PATH often lacks fleetctl's folder, so the places an install puts it
 * are tried too; one that does not answer `--version` is passed over.
 */
export function fleetctlProbe(os: TargetOs): {
  remote: string[];
  script?: string;
} {
  if (os !== "pc")
    return {
      remote: ["sh", "-s"],
      // `</dev/null`: fleetctl must not read the rest of this script as its input.
      script: [
        `for p in "$(command -v fleetctl 2>/dev/null)" ${FLEETCTL_INSTALL_PATHS.join(" ")}; do`,
        '  if [ -x "$p" ] && v=$("$p" --version 2>/dev/null </dev/null) && [ -n "$v" ]; then',
        '    echo "$v"',
        "    exit 0",
        "  fi",
        "done",
        "exit 1",
        "",
      ].join("\n"),
    };
  return {
    remote: encodedPowerShell(
      [
        "$ProgressPreference = 'SilentlyContinue'",
        PATH_REFRESH,
        "$found = @(Get-Command fleetctl -CommandType Application -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })",
        "if ($env:LOCALAPPDATA) { $found += Join-Path $env:LOCALAPPDATA 'Programs\\fleetctl\\fleetctl.exe' }",
        "foreach ($p in $found) {",
        "  if (-not (Test-Path -LiteralPath $p)) { continue }",
        "  $global:LASTEXITCODE = 1",
        "  try { $v = (& $p --version 2>$null | Out-String).Trim() } catch { continue }",
        "  if ($LASTEXITCODE -eq 0 -and $v) { [Console]::Out.WriteLine($v); exit 0 }",
        "}",
        "exit 1",
      ].join("\n"),
    ),
  };
}

/** The version the look printed; undefined when it found no fleetctl that works. */
function versionFound(r: SshResult): string | undefined {
  if (r.code !== 0) return undefined;
  return r.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /^\d+\.\d+\.\d+/.test(l));
}

/** The remote command that runs each installer, read from standard input. */
export function installerCommand(os: TargetOs): {
  remote: string[];
  script: string;
} {
  // One POSIX installer serves a Mac and Linux; it tells them apart itself.
  if (os !== "pc") return { remote: ["sh", "-s"], script: macInstaller };
  return { remote: encodedPowerShell(PS_BOOTSTRAP), script: pcInstaller };
}

/** The name to give a target: its host, without user@ or :port. */
export function sectorNameFor(target: string): string {
  const host = target.includes("@")
    ? target.slice(target.lastIndexOf("@") + 1)
    : target;
  return host.replace(/:\d+$/, "");
}

function unreachableFix(target: string): string {
  const { dest, port } = sshDestination(target);
  const ssh = port === undefined ? dest : `-p ${port} ${dest}`;
  return [
    `Fix: make \`ssh ${ssh}\` work from this machine without a password, then run this again.`,
    "  On a Mac: System Settings > General > Sharing > Remote Login on.",
    "  On a PC: Settings > System > Optional features > add OpenSSH Server, then start the sshd service.",
    "  On Linux: install and start the SSH server (for example: sudo systemctl enable --now ssh, or sshd).",
    `  Then put this machine's public key there (from a Mac or Linux: \`ssh-copy-id ${ssh}\`).`,
  ].join("\n");
}

async function join(
  client: HcClient,
  name: string,
  target: string,
  o: SectorCommandOptions,
  label: string,
  /** The installer ran there just now. */
  installed: boolean,
): Promise<number> {
  const have = (await listSectors(client)).machines.find(
    (m) => m.name === name || m.target === target,
  );
  if (have !== undefined) {
    await withTimeLimit(
      client.call("machine.connect", { machine: have.name }),
      JOIN_TIMEOUT_MS,
      `herdr-core reconnecting ${have.name} (${target})`,
    );
    o.out(
      `${have.name} (${label}) is already in the fleet: ${installed ? "repaired and " : ""}reconnected. See fleetctl sector ls.`,
    );
    return 0;
  }
  try {
    await withTimeLimit(
      client.call("machine.add", { name, target }),
      JOIN_TIMEOUT_MS,
      `herdr-core adding ${name} (${target})`,
    );
  } catch (e) {
    if (e instanceof HcRpcError && e.kind === "already_added") {
      o.out(
        `${name} (${label}) is already in the fleet${installed ? ": repaired" : ""}. See fleetctl sector ls.`,
      );
      return 0;
    }
    throw e;
  }
  o.out(`added ${name} (${label}) to the fleet. See fleetctl sector ls.`);
  return 0;
}

/** `fleetctl sector add <user@host> [--name <name>]`. */
export async function runSectorAdd(
  args: string[],
  o: MembersOptions & { ssh?: SshRunner },
): Promise<number> {
  let name: string | undefined;
  const targets: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--name") {
      name = args[++i];
      if (name === undefined || name === "") {
        o.err(SECTOR_ADD_USAGE);
        return 1;
      }
    } else if (a.startsWith("--name=")) name = a.slice(7);
    else if (a.startsWith("-")) {
      o.err(`unknown option ${a}`);
      o.err(SECTOR_ADD_USAGE);
      return 1;
    } else targets.push(a);
  }
  const target = targets[0];
  if (targets.length !== 1 || target === undefined || target === "") {
    o.err(SECTOR_ADD_USAGE);
    return 1;
  }
  // T125: the installer runs on the other machine and rebuilds its live fleetctl; a proof or throwaway
  // home must never reach a real machine. A stand-in ssh runner (tests) reaches none, so it passes.
  if (o.ssh === undefined) {
    const reason = realThrowawayReason(
      process.platform as Platform,
      o.env ?? process.env,
    );
    if (reason !== undefined) {
      o.err(
        `fleetctl sector add: throwaway_home: refused, ${reason}. Adding a machine runs the installer on it and rebuilds its live fleetctl, which a proof or throwaway home must not do. Nothing was installed. Run it from the account's own fleet home.`,
      );
      return 1;
    }
  }
  const ssh = o.ssh ?? runSsh;
  const fail = (kind: string, message: string): number => {
    o.err(`fleetctl sector add: ${kind}: ${message}`);
    return 1;
  };
  const { dest, port } = sshDestination(target);
  const sshArgv = (remote: string[]) => [
    ...SSH_OPTIONS,
    ...(port === undefined ? [] : ["-p", port]),
    dest,
    ...remote,
  ];
  const unreachable = (r: SshResult) =>
    fail(
      "unreachable",
      `cannot reach ${target} over SSH: ${r.stderr.trim() || `ssh exited ${r.code}`}\n${unreachableFix(target)}`,
    );
  // B42: ssh that never ends is stopped and said, never waited on for ever.
  const timedOut = (r: SshResult, what: string) =>
    fail(
      "timed_out",
      `ssh to ${target} (${what}) did not finish and was stopped: ${r.stderr.trim() || "no output"}. Check that \`ssh ${dest} ${what}\` ends by itself from this machine, then run this again. Nothing more was changed.`,
    );

  // 1. Tell its OS: uname on a Mac or Linux (or Git Bash), `ver` on a PC.
  o.out(`== Reaching ${target} over SSH`);
  const uname = await ssh({ argv: sshArgv(["uname", "-s"]), target: dest });
  if (uname.timedOut) return timedOut(uname, "uname -s");
  if (uname.code === 255) return unreachable(uname);
  let os = uname.code === 0 ? osFromUname(uname.stdout) : undefined;
  if (uname.code !== 0) {
    // B40: a PC's OpenSSH server already runs each command through `cmd.exe /c`, so `ver` goes on
    // its own; `cmd /c ver` nested inside that arrives as `ver"` and fails. Only when PowerShell is
    // the ssh shell (no `ver` there) is the cmd form needed, so it is the second try.
    for (const probe of PC_PROBES) {
      const ver = await ssh({ argv: sshArgv(probe), target: dest });
      if (ver.timedOut) return timedOut(ver, probe.join(" "));
      if (ver.code === 255) return unreachable(ver);
      if (ver.code === 0 && /Windows/i.test(ver.stdout)) {
        os = "pc";
        break;
      }
    }
  }
  if (os === undefined)
    return fail(
      "unknown_os",
      `cannot tell what ${target} runs (uname said "${uname.stdout.trim() || uname.stderr.trim()}"); only a Mac, a PC or a Linux machine can be added. Nothing was installed.`,
    );
  const label = OS_LABEL[os];
  o.out(`${target} runs ${label}.`);

  // 2. A machine whose fleetctl works is only joined: the installer would clone and build a second
  // copy there (task P30.SS1.SH1.T56).
  const probe = fleetctlProbe(os);
  const look = await ssh({
    argv: sshArgv(probe.remote),
    target: dest,
    ...(probe.script === undefined ? {} : { input: probe.script }),
  });
  if (look.timedOut) return timedOut(look, "fleetctl --version");
  if (look.code === 255) return unreachable(look);
  const version = versionFound(look);
  if (version !== undefined)
    o.out(
      `${target} already runs FleetCommand ${version}: nothing is installed there.`,
    );

  // On Linux the installer installs missing packages with sudo, which cannot ask for a password over
  // this connection. Say so before it starts; it stops at the first package it cannot install.
  let sudoNote = "";
  if (version === undefined && os === "linux") {
    const id = await ssh({ argv: sshArgv(["id", "-u"]), target: dest });
    if (id.timedOut) return timedOut(id, "id -u");
    if (id.code === 255) return unreachable(id);
    if (id.stdout.trim() !== "0") {
      const sudo = await ssh({
        argv: sshArgv(["sudo", "-n", "true"]),
        target: dest,
      });
      if (sudo.timedOut) return timedOut(sudo, "sudo -n true");
      if (sudo.code === 255) return unreachable(sudo);
      if (sudo.code !== 0) {
        sudoNote = `\nOn Linux the installer needs sudo without a password to install missing packages. Fix: on ${target} run \`echo "$USER ALL=(ALL) NOPASSWD: ALL" | sudo tee /etc/sudoers.d/fleetcommand\` (or install the packages it named yourself), then run this again.`;
        o.out(
          `note: ${target} has no sudo without a password; the installer stops if it must install a package.`,
        );
      }
    }
  }

  // 3. Else run the matching installer there. It is safe to run again: it skips what is installed.
  if (version === undefined) {
    o.out(`== Installing FleetCommand on ${target} (${label} installer)`);
    const inst = installerCommand(os);
    const run = await ssh({
      argv: sshArgv(inst.remote),
      target: dest,
      input: inst.script,
      stream: true,
    });
    if (run.timedOut)
      return fail(
        "timed_out",
        `the installer on ${target} ran past ${seconds(INSTALL_TIMEOUT_MS)} and was stopped; its output above shows where it was. Run fleetctl sector add ${target} again (it skips what is installed).${sudoNote}`,
      );
    if (run.code === 255 && run.stdout === "" && run.stderr !== "")
      return unreachable(run);
    if (run.code !== 0)
      return fail(
        "install_failed",
        `the installer on ${target} stopped (exit ${run.code}); its output above says what to do. Fix that and run fleetctl sector add ${target} again.${sudoNote}`,
      );
  }

  // 4. Join it with herdr-core's machine.add (or reconnect it when it is already joined).
  o.out(`== Joining ${target} to the fleet`);
  const sector = name ?? sectorNameFor(target);
  return withClient(
    o,
    false,
    async (client) => {
      const code = await join(
        client,
        sector,
        target,
        o,
        label,
        version === undefined,
      );
      if (code !== 0) return code;
      // Shared membership (task P2.SS1.SH1.T65): every other reachable machine adds it too.
      const self = await selfCore(client);
      if (self === null) return code;
      const joined = (await listSectors(client)).machines.find(
        (m) => m.name === sector || m.target === target,
      );
      if (joined !== undefined)
        await shareChange(
          client,
          o,
          { id: joined.id, name: joined.name, removed: false },
          self,
        );
      return code;
    },
    "sector add",
  );
}
