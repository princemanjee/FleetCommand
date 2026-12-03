// Install Issue 04: `fleetctl sector add <user@host> [--name <name>]`, run from any machine already in
// the fleet. It reaches the new machine over SSH, tells its OS, streams the matching one-line installer
// there and runs it, then joins it with herdr-core's machine.add so it shows in `fleetctl sector ls`.
// A Linux machine is refused as not ready (it waits on Linux parity). Run again on a joined machine it
// repairs: the installer runs again (it skips what is there) and the machine is reconnected, never added
// twice. Every program starts from an argument list; the installers ride in on standard input.
import { spawn } from "node:child_process";
import pcInstaller from "../scripts/install.ps1" with { type: "text" };
// The installers travel inside fleetctl, so the copy sent is the one this fleetctl was built with.
import macInstaller from "../scripts/install.sh" with { type: "text" };
import type { HcClient } from "./herdr/client.ts";
import { HcRpcError } from "./herdr/client.ts";
import {
  listSectors,
  type SectorCommandOptions,
  withClient,
} from "./sector.ts";

export const SECTOR_ADD_USAGE =
  "Usage: fleetctl sector add <user@host> [--name <name>]";

/** One ssh run: `argv` is everything after `ssh`; `target` is the user@host inside it. */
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

/** What `uname -s` printed, as a target OS; Git Bash or Cygwin as a PC's ssh shell is still a PC. */
export function osFromUname(text: string): TargetOs | undefined {
  const s = text.trim();
  if (s === "Darwin") return "mac";
  if (s === "Linux") return "linux";
  if (/^(MINGW|MSYS|CYGWIN|Windows)/i.test(s)) return "pc";
  return undefined;
}

/** The PowerShell bootstrap: run the script arriving on standard input as a script block. */
const PS_BOOTSTRAP = "& ([scriptblock]::Create([Console]::In.ReadToEnd()))";

/** The remote command that runs each installer, read from standard input. */
export function installerCommand(os: "mac" | "pc"): {
  remote: string[];
  script: string;
} {
  if (os === "mac") return { remote: ["sh", "-s"], script: macInstaller };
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
  return [
    `Fix: make \`ssh ${target}\` work from this machine without a password, then run this again.`,
    "  On a Mac: System Settings > General > Sharing > Remote Login on.",
    "  On a PC: Settings > System > Optional features > add OpenSSH Server, then start the sshd service.",
    `  Then put this machine's public key there (from a Mac or Linux: \`ssh-copy-id ${target}\`).`,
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
  o: SectorCommandOptions & { ssh?: SshRunner },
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
  const sshArgv = (remote: string[]) => [...SSH_OPTIONS, target, ...remote];
  const unreachable = (r: SshResult) =>
    fail(
      "unreachable",
      `cannot reach ${target} over SSH: ${r.stderr.trim() || `ssh exited ${r.code}`}\n${unreachableFix(target)}`,
    );

  // 1. Tell its OS: uname on a Mac or Linux (or Git Bash), `ver` from cmd.exe on a PC.
  o.out(`== Reaching ${target} over SSH`);
  const uname = await ssh({ argv: sshArgv(["uname", "-s"]), target });
  if (uname.code === 255) return unreachable(uname);
  let os = uname.code === 0 ? osFromUname(uname.stdout) : undefined;
  if (uname.code !== 0) {
    const ver = await ssh({ argv: sshArgv(["cmd", "/c", "ver"]), target });
    if (ver.code === 255) return unreachable(ver);
    if (ver.code === 0 && /Windows/i.test(ver.stdout)) os = "pc";
  }
  if (os === undefined)
    return fail(
      "unknown_os",
      `cannot tell what ${target} runs (uname said "${uname.stdout.trim() || uname.stderr.trim()}"); only a Mac or a PC can be added. Nothing was installed.`,
    );
  if (os === "linux")
    return fail(
      "not_ready",
      `${target} runs Linux; adding a Linux machine is not ready yet (it waits on the Linux parity work). Nothing was installed.`,
    );
  const label = OS_LABEL[os];
  o.out(`${target} runs ${label}.`);

  // 2. Run the matching installer there. It is safe to run again: it skips what is installed.
  o.out(`== Installing FleetCommand on ${target} (${label} installer)`);
  const inst = installerCommand(os);
  const run = await ssh({
    argv: sshArgv(inst.remote),
    target,
    input: inst.script,
    stream: true,
  });
  if (run.code === 255 && run.stdout === "" && run.stderr !== "")
    return unreachable(run);
  if (run.code !== 0)
    return fail(
      "install_failed",
      `the installer on ${target} stopped (exit ${run.code}); its output above says what to do. Fix that and run fleetctl sector add ${target} again.`,
    );

  // 3. Join it with herdr-core's machine.add (or reconnect it when it is already joined).
  o.out(`== Joining ${target} to the fleet`);
  const sector = name ?? sectorNameFor(target);
  return withClient(
    o,
    false,
    (client) => join(client, sector, target, o, label),
    "sector add",
  );
}
