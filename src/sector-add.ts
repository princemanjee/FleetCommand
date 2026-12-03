// Install Issue 04: `fleetctl sector add <user@host> [--name <name>]`, run from any machine already in
// the fleet. It reaches the new machine over SSH, tells its OS, streams the matching one-line installer
// there and runs it, then joins it with herdr-core's machine.add so it shows in `fleetctl sector ls`.
// A Linux machine gets the same POSIX installer as a Mac (Install Issue 13). A target may carry an SSH
// port (`user@host:2221`), as herdr-core's own targets do. Run again on a joined machine it repairs: the installer runs again (it skips what is there) and the machine is reconnected, never added
// twice. Every program starts from an argument list; the installers ride in on standard input.
import { spawn } from "node:child_process";
import pcInstaller from "../scripts/install.ps1" with { type: "text" };
// The installers travel inside fleetctl, so the copy sent is the one this fleetctl was built with.
import macInstaller from "../scripts/install.sh" with { type: "text" };
import type { HcClient } from "./herdr/client.ts";
import { HcRpcError } from "./herdr/client.ts";
import { selfCore } from "./fleet-roster.ts";
import { type MembersOptions, shareChange } from "./sector-members.ts";
import {
  listSectors,
  type SectorCommandOptions,
  withClient,
} from "./sector.ts";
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
}

export interface SshResult {
  /** ssh's exit code: the remote program's, or 255 when ssh itself could not connect. */
  code: number;
  stdout: string;
  stderr: string;
}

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

/** The real ssh, started from an argument list. */
export const runSsh: SshRunner = (c) =>
  new Promise((resolve) => {
    const child = spawn("ssh", c.argv, {
      stdio: [
        "pipe",
        c.stream ? "inherit" : "pipe",
        c.stream ? "inherit" : "pipe",
      ],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr?.on("data", (d) => {
      stderr += String(d);
    });
    child.on("error", (e) =>
      resolve({ code: 255, stdout, stderr: `${stderr}${e.message}` }),
    );
    child.on("close", (code) => resolve({ code: code ?? 255, stdout, stderr }));
    child.stdin?.on("error", () => {});
    child.stdin?.end(c.input ?? "");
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

/** The remote command that runs each installer, read from standard input. */
export function installerCommand(os: TargetOs): {
  remote: string[];
  script: string;
} {
  // One POSIX installer serves a Mac and Linux; it tells them apart itself.
  if (os !== "pc") return { remote: ["sh", "-s"], script: macInstaller };
  // Encoded, so neither cmd.exe nor PowerShell as the ssh shell can split or reinterpret it.
  const encoded = Buffer.from(PS_BOOTSTRAP, "utf16le").toString("base64");
  return {
    remote: [
      "powershell",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      encoded,
    ],
    script: pcInstaller,
  };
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
): Promise<number> {
  const have = (await listSectors(client)).machines.find(
    (m) => m.name === name || m.target === target,
  );
  if (have !== undefined) {
    await client.call("machine.connect", { machine: have.name });
    o.out(
      `${have.name} (${label}) is already in the fleet: repaired and reconnected. See fleetctl sector ls.`,
    );
    return 0;
  }
  try {
    await client.call("machine.add", { name, target });
  } catch (e) {
    if (e instanceof HcRpcError && e.kind === "already_added") {
      o.out(
        `${name} (${label}) is already in the fleet: repaired. See fleetctl sector ls.`,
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

  // 1. Tell its OS: uname on a Mac or Linux (or Git Bash), `ver` on a PC.
  o.out(`== Reaching ${target} over SSH`);
  const uname = await ssh({ argv: sshArgv(["uname", "-s"]), target: dest });
  if (uname.code === 255) return unreachable(uname);
  let os = uname.code === 0 ? osFromUname(uname.stdout) : undefined;
  if (uname.code !== 0) {
    // B40: a PC's OpenSSH server already runs each command through `cmd.exe /c`, so `ver` goes on
    // its own; `cmd /c ver` nested inside that arrives as `ver"` and fails. Only when PowerShell is
    // the ssh shell (no `ver` there) is the cmd form needed, so it is the second try.
    for (const probe of PC_PROBES) {
      const ver = await ssh({ argv: sshArgv(probe), target: dest });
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

  // On Linux the installer installs missing packages with sudo, which cannot ask for a password over
  // this connection. Say so before it starts; it stops at the first package it cannot install.
  let sudoNote = "";
  if (os === "linux") {
    const id = await ssh({ argv: sshArgv(["id", "-u"]), target: dest });
    if (id.code === 255) return unreachable(id);
    if (id.stdout.trim() !== "0") {
      const sudo = await ssh({
        argv: sshArgv(["sudo", "-n", "true"]),
        target: dest,
      });
      if (sudo.code === 255) return unreachable(sudo);
      if (sudo.code !== 0) {
        sudoNote = `\nOn Linux the installer needs sudo without a password to install missing packages. Fix: on ${target} run \`echo "$USER ALL=(ALL) NOPASSWD: ALL" | sudo tee /etc/sudoers.d/fleetcommand\` (or install the packages it named yourself), then run this again.`;
        o.out(
          `note: ${target} has no sudo without a password; the installer stops if it must install a package.`,
        );
      }
    }
  }

  // 2. Run the matching installer there. It is safe to run again: it skips what is installed.
  o.out(`== Installing FleetCommand on ${target} (${label} installer)`);
  const inst = installerCommand(os);
  const run = await ssh({
    argv: sshArgv(inst.remote),
    target: dest,
    input: inst.script,
    stream: true,
  });
  if (run.code === 255 && run.stdout === "" && run.stderr !== "")
    return unreachable(run);
  if (run.code !== 0)
    return fail(
      "install_failed",
      `the installer on ${target} stopped (exit ${run.code}); its output above says what to do. Fix that and run fleetctl sector add ${target} again.${sudoNote}`,
    );

  // 3. Join it with herdr-core's machine.add (or reconnect it when it is already joined).
  o.out(`== Joining ${target} to the fleet`);
  const sector = name ?? sectorNameFor(target);
  return withClient(
    o,
    false,
    async (client) => {
      const code = await join(client, sector, target, o, label);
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
