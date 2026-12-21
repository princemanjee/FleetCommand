// `bun run linux:containers`: build and start the seven Linux containers on the Mac, then prove each
// one over SSH (Issue 07 of .scratch/install-and-linux). The definitions are containers/linux/
// (one Dockerfile per distribution and compose.yaml); this script only feeds them their paths and
// checks the result.
//
//   bun run linux:containers                 rebuild and restart all seven, then check each over SSH
//   bun run linux:containers -- --check      only check the running containers over SSH
//   bun run linux:containers -- --dry-run    print every step and change nothing
//   bun run linux:containers -- --only arch  limit any of the above to one container (repeatable)
//   bun run linux:containers -- --no-join    build and check, but do not join them to the fleet
//
// Each passing container then joins this Mac's fleet as a Sector (Issue 08): its SSH host key (kept
// in the fleet home's linux/) goes into ~/.ssh/known_hosts, `hc machine add fleet@127.0.0.1:<port> --name
// fc-<name>` adds it to this Mac's herdr-core, and `fleetctl sector ls --json` must show it
// connected. Running it again adds nothing twice.
//
// Docker work runs on the Mac only (the owner's rule: Docker on the PC caused the 2026-11-29
// kernel handle leak), so the script refuses to run anywhere but macOS. Nothing secret goes into
// a container: only public keys (the Mac's ~/.ssh/authorized_keys and ~/.ssh/*.pub) and an SSH
// host key made here and kept in the fleet home's linux/ folder so it survives rebuilds and the
// removal of the checkout it was run from.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getFleetHome, listSpacedocks } from "../src/fleet-home.ts";
import {
  type Mode,
  modeOf,
  overrideYaml,
  parseDesktopFlag,
  readModes,
  writeModes,
} from "./linux-desktop-mode.ts";
import {
  isContainerKeyLine,
  joinFleet,
  prepareContainerKey,
  type Target,
} from "./linux-fleet-join.ts";

export type Container = {
  name: string;
  distro: string;
  platform: "linux/arm64" | "linux/amd64";
  port: number;
  /** Always the full desktop, whatever desktops.json says (Kali: Xfce over xrdp is what it is for). */
  alwaysFull?: true;
};

/** The seven containers, in the order compose.yaml lists them. Keep the two in step. */
export const CONTAINERS: Container[] = [
  { name: "ubuntu", distro: "Ubuntu LTS", platform: "linux/arm64", port: 2221 },
  {
    name: "debian",
    distro: "Debian stable",
    platform: "linux/arm64",
    port: 2222,
  },
  { name: "fedora", distro: "Fedora", platform: "linux/arm64", port: 2223 },
  { name: "rocky", distro: "Rocky Linux", platform: "linux/arm64", port: 2224 },
  { name: "arch", distro: "Arch Linux", platform: "linux/amd64", port: 2225 },
  {
    name: "ubuntu-x64",
    distro: "Ubuntu LTS (x86_64)",
    platform: "linux/amd64",
    port: 2226,
  },
  {
    name: "kali",
    distro: "Kali Linux",
    platform: "linux/arm64",
    port: 2227,
    alwaysFull: true,
  },
];

export const PROJECT = "fc-linux";
export const SSH_USER = "fleet";

export type Options = {
  dryRun: boolean;
  checkOnly: boolean;
  only: string[];
  /** Join each passing container to this Mac's fleet as a Sector (default on; --no-join). */
  join: boolean;
  /** Desktop kinds to keep (--desktop <name>=<window|full>), applied to the chosen containers. */
  desktops: [string, Mode][];
};

export function parseArgs(argv: string[]): Options {
  const o: Options = {
    dryRun: false,
    checkOnly: false,
    only: [],
    join: true,
    desktops: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") o.dryRun = true;
    else if (a === "--check") o.checkOnly = true;
    else if (a === "--no-join") o.join = false;
    else if (a === "--desktop") {
      try {
        o.desktops.push(parseDesktopFlag(argv[++i]));
      } catch (e) {
        throw new Error(`linux:containers: ${(e as Error).message}`);
      }
    } else if (a === "--only") {
      const name = argv[++i];
      if (!name || !CONTAINERS.some((c) => c.name === name))
        throw new Error(
          `linux:containers: --only takes one of ${CONTAINERS.map((c) => c.name).join(", ")}`,
        );
      o.only.push(name);
    } else throw new Error(`linux:containers: unknown option ${a}`);
  }
  return o;
}

export type RunResult = {
  code: number;
  stdout: string;
  /** Why it did not exit by itself (killed by a signal, could not start, output too large). */
  why?: string;
};
export type Runner = (
  cmd: string,
  args: string[],
  opts?: { env?: Record<string, string>; quiet?: boolean },
) => RunResult;

export type Deps = {
  platform: string;
  repo: string;
  home: string;
  run: Runner;
  out: (line: string) => void;
  /** Wait between SSH tries while a container is still cloning. */
  sleep: (ms: number) => void;
  /**
   * Where the state that is not committed lives (authorized_keys and each container's SSH host
   * key): the fleet home's `linux/` folder, which outlives any checkout. The containers mount it,
   * so it must not sit in an agent's isolated copy, which is removed at clean-up.
   */
  state: string;
  /** The Mac's SSH host key (public), which the containers pin; /etc/ssh/ssh_host_ed25519_key.pub. */
  macHostKeyFile?: string;
  /**
   * The registered FleetCommand spacedock on this Mac, the repository the watcher keeps `refs/fleet/main` in
   * (src/fleet-main-ref.ts). Its git is what the containers mount, so a rebuild from any other copy (such as
   * ~/fc-release-check) still gives them a repository that has the ref (task P10.SS1.SH1.T221). Absent: `repo`.
   */
  registeredRepo?: string;
};

/** The state folder in a fleet home. */
export function linuxStateDir(fleetHome: string): string {
  return join(fleetHome, "linux");
}

/** The public keys a container accepts: the Mac's authorized_keys and its own *.pub, deduplicated. */
export function collectPublicKeys(home: string): string[] {
  const ssh = join(home, ".ssh");
  if (!existsSync(ssh)) return [];
  const files = [
    "authorized_keys",
    ...readdirSync(ssh)
      .filter((f) => f.endsWith(".pub"))
      .sort(),
  ];
  const keys: string[] = [];
  for (const f of files) {
    const p = join(ssh, f);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
      const t = line.trim();
      if (
        t &&
        !t.startsWith("#") &&
        !isContainerKeyLine(t) &&
        !keys.includes(t)
      )
        keys.push(t);
    }
  }
  return keys;
}

/** Where the Linux installer clones FleetCommand in a container (scripts/install.sh). */
export const CLONE = "~/Documents/GitHub/FleetCommand";
/** Where the Linux installer puts fleetctl in a container. */
export const FLEETCTL = "~/.local/bin/fleetctl";

/** The command that runs on each container over SSH; its output is one `key=value` per line. */
export const PROBE =
  'echo "arch=$(uname -m)"; echo "git=$(git --version)"; echo "bun=$(bun --version)"; ' +
  `echo "repo=$(git -C ${CLONE} rev-parse --short HEAD)"; echo "hc=$(hc --version)"; ` +
  `echo "fleetctl=$(${FLEETCTL} --version)"`;

export function parseProbe(stdout: string): Record<string, string> {
  const r: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) r[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  return r;
}

/**
 * What a passing probe must show for a container: its own architecture, git, Bun, herdr-core, and
 * FleetCommand installed by the Linux installer (the clone and fleetctl in ~/.local/bin).
 */
export function probeProblems(
  c: Container,
  p: Record<string, string>,
): string[] {
  const want = c.platform === "linux/amd64" ? "x86_64" : "aarch64";
  const out: string[] = [];
  if (p.arch !== want) out.push(`arch ${p.arch || "?"} (expected ${want})`);
  if (!p.git?.startsWith("git version")) out.push("no git");
  if (!/^\d+\.\d+\.\d+/.test(p.bun ?? "")) out.push("no bun");
  if (!/^[0-9a-f]{7,}$/.test(p.repo ?? "")) out.push("no repository clone");
  if (!/^hc \d+\.\d+\.\d+/.test(p.hc ?? "")) out.push("no herdr-core");
  if (!/^\d+\.\d+\.\d+/.test(p.fleetctl ?? ""))
    out.push("no fleetctl in ~/.local/bin (installed at first start)");
  return out;
}

/** How many 5-second tries a container gets to pass: 10 minutes native, 30 under emulation. */
export function probeAttempts(c: Container): number {
  return c.platform === "linux/amd64" ? 360 : 120;
}

/** The probe's SSH arguments: `sshOptions` and then the probe command. */
export function sshArgs(c: Container, keyFile?: string): string[] {
  return [...sshOptions(c, keyFile), PROBE];
}

/** How the Mac reaches a container over SSH, up to the remote command. */
export function sshOptions(c: Container, keyFile?: string): string[] {
  return [
    ...(keyFile ? ["-i", keyFile] : []),
    "-p",
    String(c.port),
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=5",
    "-o",
    "StrictHostKeyChecking=no",
    "-o",
    "UserKnownHostsFile=/dev/null",
    "-o",
    "LogLevel=ERROR",
    `${SSH_USER}@127.0.0.1`,
  ];
}

/** The `docker compose` arguments that rebuild and recreate the chosen containers. */
export function composeArgs(
  composeFile: string,
  names: string[],
  override?: string | null,
): string[] {
  return [
    "compose",
    "-f",
    composeFile,
    ...(override ? ["-f", override] : []),
    "-p",
    PROJECT,
    "up",
    "-d",
    "--build",
    "--force-recreate",
    ...names,
  ];
}

/** Run it all; returns the exit code. */
export function runLinuxContainers(o: Options, d: Deps): number {
  if (d.platform !== "darwin") {
    d.out(
      "linux:containers: REFUSED. Docker work runs on the Mac only, never on the PC (or anywhere else).",
    );
    return 1;
  }
  // --desktop alone rebuilds only the containers it names.
  const only = o.only.length ? o.only : o.desktops.map(([n]) => n);
  const chosen = only.length
    ? CONTAINERS.filter((c) => only.includes(c.name))
    : CONTAINERS;
  const names = chosen.map((c) => c.name);
  const composeFile = join(d.repo, "containers", "linux", "compose.yaml");
  const state = d.state;
  // State an earlier version kept in the checkout (.fleet/linux/): its host keys are taken over
  // once, so a container keeps the host key ~/.ssh/known_hosts already trusts.
  const oldState = join(d.repo, ".fleet", "linux");
  let fleetTargets: Target[] = [];

  if (!o.checkOnly) {
    // The containers mount the registered spacedock's git, where the watcher keeps refs/fleet/main, not
    // the git of whichever copy this was run from (task P10.SS1.SH1.T221).
    const source = d.registeredRepo ?? d.repo;
    const gitDir = d.run(
      "git",
      ["-C", source, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { quiet: true },
    );
    if (gitDir.code !== 0) {
      d.out(`linux:containers: PROBLEM: ${source} is not a git repository`);
      return 1;
    }
    const repoGit = gitDir.stdout.trim();
    // Make the ref current now, so a container built before the watcher's next pass still finds it. Only
    // refs/fleet/main and refs/remotes/origin/main are written: never a branch, the index or the checkout.
    if (!o.dryRun) {
      const f = d.run(
        "git",
        [
          "-C",
          source,
          "fetch",
          "--quiet",
          "--no-tags",
          "origin",
          "+refs/heads/main:refs/fleet/main",
          "+refs/heads/main:refs/remotes/origin/main",
        ],
        { quiet: true },
      );
      if (f.code !== 0) {
        d.out(
          `linux:containers: PROBLEM: could not set refs/fleet/main in ${repoGit} (git fetch origin main failed)`,
        );
        return 1;
      }
    }
    const keys = collectPublicKeys(d.home);
    if (keys.length === 0) {
      d.out(
        `linux:containers: PROBLEM: no public key in ${join(d.home, ".ssh")}; make one with ssh-keygen -t ed25519`,
      );
      return 1;
    }
    d.out(`repository: ${repoGit} (mounted read-only, cloned at first start)`);
    d.out(`public keys: ${keys.length} from ${join(d.home, ".ssh")}`);
    if (!o.dryRun) {
      mkdirSync(state, { recursive: true });
      writeFileSync(join(state, "authorized_keys"), `${keys.join("\n")}\n`, {
        mode: 0o600,
      });
    }
    for (const c of chosen) {
      const dir = join(state, "host-keys", c.name);
      const key = join(dir, "ssh_host_ed25519_key");
      if (existsSync(key)) continue;
      const oldDir = join(oldState, "host-keys", c.name);
      if (
        oldState !== state &&
        existsSync(join(oldDir, "ssh_host_ed25519_key"))
      ) {
        d.out(`host key: take over ${oldDir}`);
        if (o.dryRun) continue;
        mkdirSync(dir, { recursive: true });
        for (const f of ["ssh_host_ed25519_key", "ssh_host_ed25519_key.pub"])
          if (existsSync(join(oldDir, f)))
            copyFileSync(join(oldDir, f), join(dir, f));
        continue;
      }
      d.out(`host key: make ${key}`);
      if (o.dryRun) continue;
      mkdirSync(dir, { recursive: true });
      const r = d.run("ssh-keygen", [
        "-q",
        "-t",
        "ed25519",
        "-N",
        "",
        "-C",
        `fc-${c.name}`,
        "-f",
        key,
      ]);
      if (r.code !== 0) {
        d.out(`linux:containers: PROBLEM: ssh-keygen failed for ${c.name}`);
        return 1;
      }
    }
    // The key the containers reach the rest of the fleet with, ready before they start.
    if (o.join) {
      const prepared = prepareContainerKey(
        state,
        d,
        userInfo().username,
        o.dryRun,
      );
      if ("problem" in prepared) {
        d.out(`linux:containers: PROBLEM: ${prepared.problem}`);
        return 1;
      }
      fleetTargets = prepared.targets;
    }
    // The desktop kind of each container (kept in desktops.json); full ones build with DESKTOP=full.
    const modes = readModes(state);
    for (const [n, m] of o.desktops) {
      if (m === "full") modes[n] = "full";
      else delete modes[n];
      d.out(
        `desktop: ${n} is ${m === "full" ? "the full desktop" : "FleetCommand only"}`,
      );
    }
    let override: string | null = null;
    const yaml = overrideYaml(modes);
    if (yaml) {
      override = join(state, "compose.desktops.yaml");
      d.out(
        `desktop: full: ${CONTAINERS.filter((c) => modeOf(modes, c) === "full")
          .map((c) => c.name)
          .join(", ")} (${override})`,
      );
    }
    if (!o.dryRun) {
      if (o.desktops.length) writeModes(state, modes);
      if (yaml && override) writeFileSync(override, yaml);
    }
    const args = composeArgs(composeFile, names, override);
    d.out(`run: docker ${args.join(" ")}`);
    if (!o.dryRun) {
      const r = d.run("docker", args, {
        env: { FC_REPO_GIT: repoGit, FC_LINUX_STATE: state },
      });
      if (r.code !== 0) {
        d.out(
          `linux:containers: PROBLEM: docker compose failed: ${r.why ?? `exit ${r.code}`} (its output is above)`,
        );
        return 1;
      }
    }
  }

  let failed = 0;
  const passed: Container[] = [];
  for (const c of chosen) {
    const args = sshArgs(c);
    if (o.dryRun) {
      d.out(`check: ssh ${args.slice(0, -1).join(" ")} '<probe>'`);
      continue;
    }
    // A fresh container installs FleetCommand (the Linux installer: clone, build, agent programs)
    // before the check can pass; wait for it, longer under emulation.
    let problems: string[] = ["not reached over SSH"];
    let probe: Record<string, string> = {};
    for (let attempt = 0; attempt < probeAttempts(c); attempt++) {
      const r = d.run("ssh", args, { quiet: true });
      probe = parseProbe(r.stdout);
      problems =
        r.code === 0 ? probeProblems(c, probe) : ["not reached over SSH"];
      if (problems.length === 0) break;
      d.sleep(5000);
    }
    const name = `fc-${c.name}`.padEnd(15);
    if (problems.length === 0) {
      passed.push(c);
      d.out(
        `${name} pass  ${c.distro}, ${probe.arch}, port ${c.port}, ${probe.git}, bun ${probe.bun}, ${probe.hc}, fleetctl ${probe.fleetctl}`,
      );
    } else {
      failed++;
      d.out(
        `${name} FAIL  ${c.distro}, port ${c.port}: ${problems.join("; ")}`,
      );
    }
  }
  if (o.join) {
    const notJoined = joinSectors(o.dryRun ? chosen : passed, o, d, state);
    failed += notJoined.length;
    if (o.checkOnly && !o.dryRun) {
      const prepared = prepareContainerKey(
        state,
        d,
        userInfo().username,
        false,
      );
      if ("problem" in prepared) {
        d.out(`linux:containers: PROBLEM: ${prepared.problem}`);
        return 1;
      }
      fleetTargets = prepared.targets;
    }
    const joined = (o.dryRun ? chosen : passed).filter(
      (c) => !notJoined.includes(c.name),
    );
    failed += joinFleet(joined, fleetTargets, d, o.dryRun).length;
  }
  if (o.dryRun) d.out("dry run: nothing was changed");
  else
    d.out(
      failed
        ? `linux:containers: ${failed} of ${chosen.length} failed`
        : `linux:containers: all ${chosen.length} pass`,
    );
  return failed ? 1 : 0;
}

/** The Sector name a container joins the fleet under: its container name. */
export function sectorName(c: Container): string {
  return `fc-${c.name}`;
}

/** How this Mac's herdr-core reaches a container over SSH. */
export function sectorTarget(c: Container): string {
  return `${SSH_USER}@127.0.0.1:${c.port}`;
}

/** The known_hosts host for a container's published port. */
export function knownHostName(c: Container): string {
  return `[127.0.0.1]:${c.port}`;
}

/**
 * Put a container's SSH host key (kept in the state folder's host-keys/) in ~/.ssh/known_hosts,
 * so herdr-core's ssh, which asks nothing, trusts it. A stale entry for the same port (a host key
 * from an older build) is replaced; nothing else in the file is touched. Returns a problem or null.
 */
export function trustHostKey(
  c: Container,
  state: string,
  d: Deps,
): string | null {
  const host = knownHostName(c);
  const knownHosts = join(d.home, ".ssh", "known_hosts");
  const pubFile = join(state, "host-keys", c.name, "ssh_host_ed25519_key.pub");
  const found = d.run("ssh-keygen", ["-F", host, "-f", knownHosts], {
    quiet: true,
  });
  if (!existsSync(pubFile))
    return found.code === 0
      ? null
      : `no host key for it in ${pubFile}; rebuild it from this checkout`;
  const [type, blob] = readFileSync(pubFile, "utf8").trim().split(/\s+/);
  if (!type || !blob) return `${pubFile} is not a public key`;
  if (found.code === 0 && found.stdout.includes(blob)) return null;
  if (found.code === 0) {
    d.out(`known host: replace the old key for ${host}`);
    d.run("ssh-keygen", ["-R", host, "-f", knownHosts], { quiet: true });
  } else d.out(`known host: add ${host}`);
  mkdirSync(join(d.home, ".ssh"), { recursive: true, mode: 0o700 });
  appendFileSync(knownHosts, `${host} ${type} ${blob}\n`, { mode: 0o600 });
  return null;
}

type Machine = { name: string; state: string; target: string };

function machines(stdout: string): Machine[] | null {
  try {
    const parsed = JSON.parse(stdout) as { machines?: Machine[] };
    return Array.isArray(parsed.machines) ? parsed.machines : null;
  } catch {
    return null;
  }
}

/**
 * Join the chosen containers to this Mac's fleet as Sectors and prove each one is in
 * `fleetctl sector ls`. A container already added is left as it is. Returns the names that failed.
 */
export function joinSectors(
  chosen: Container[],
  o: Options,
  d: Deps,
  state: string,
): string[] {
  const fleetctl = [
    "bun",
    join(d.repo, "src", "cli.ts"),
    "sector",
    "ls",
    "--json",
  ];
  if (o.dryRun) {
    for (const c of chosen) {
      d.out(
        `known host: ${knownHostName(c)} from ${join(state, "host-keys", c.name)}`,
      );
      d.out(
        `join: hc machine add ${sectorTarget(c)} --name ${sectorName(c)} --json`,
      );
    }
    d.out(`check: ${fleetctl.join(" ")}`);
    return [];
  }
  if (chosen.length === 0) return [];
  const failed: string[] = [];
  const problem = (c: Container, why: string) => {
    failed.push(c.name);
    d.out(`${sectorName(c).padEnd(15)} FAIL  not joined: ${why}`);
  };
  const before = d.run("hc", ["machine", "ls", "--json"], { quiet: true });
  const have = before.code === 0 ? machines(before.stdout) : null;
  if (!have) {
    for (const c of chosen)
      problem(
        c,
        "this Mac's herdr-core did not answer `hc machine ls` (is hc installed and running?)",
      );
    return failed;
  }
  const toCheck: Container[] = [];
  for (const c of chosen) {
    const trust = trustHostKey(c, state, d);
    if (trust) {
      problem(c, trust);
      continue;
    }
    const known = have.find((m) => m.name === sectorName(c));
    if (known?.state === "connected") {
      toCheck.push(c);
      continue;
    }
    // A rebuilt container starts a new herdr-core, which the old record refuses ("a different core
    // answers there"), so a Sector of that name that is not connected is forgotten and added again.
    // Nothing is lost: a recreated container has no terminals left.
    if (known) {
      d.out(`rejoin: hc machine rm ${sectorName(c)} (it shows ${known.state})`);
      const rm = d.run("hc", ["machine", "rm", sectorName(c), "--json"], {
        quiet: true,
      });
      if (rm.code !== 0) {
        problem(
          c,
          `hc machine rm failed: ${rm.stdout.trim() || `exit ${rm.code}`}`,
        );
        continue;
      }
    }
    const args = [
      "machine",
      "add",
      sectorTarget(c),
      "--name",
      sectorName(c),
      "--json",
    ];
    d.out(`join: hc ${args.join(" ")}`);
    const r = d.run("hc", args, { quiet: true });
    if (r.code !== 0) {
      problem(
        c,
        `hc machine add failed: ${r.stdout.trim() || `exit ${r.code}`}`,
      );
      continue;
    }
    toCheck.push(c);
  }
  // `fleetctl sector ls` is the proof; a machine just added may still be connecting, so wait a little.
  let listed: Machine[] = [];
  for (let attempt = 0; attempt < 12; attempt++) {
    const r = d.run(fleetctl[0] as string, fleetctl.slice(1), { quiet: true });
    listed = (r.code === 0 ? machines(r.stdout) : null) ?? [];
    const pending = toCheck.filter(
      (c) =>
        listed.find((m) => m.name === sectorName(c))?.state !== "connected",
    );
    if (pending.length === 0) break;
    d.sleep(5000);
  }
  for (const c of toCheck) {
    const m = listed.find((x) => x.name === sectorName(c));
    if (!m) problem(c, "not in fleetctl sector ls");
    else if (m.state !== "connected")
      problem(c, `fleetctl sector ls shows it ${m.state}`);
    else
      d.out(
        `${sectorName(c).padEnd(15)} joined  fleetctl sector ls: ${m.state}, ${m.target}`,
      );
  }
  return failed;
}

/** The reason a finished child has no exit code of its own, or undefined when it simply exited. */
export function whyNotExited(r: {
  status: number | null;
  signal?: string | null;
  error?: Error;
}): string | undefined {
  if (r.status !== null) return undefined;
  if (r.error) return `could not run to the end: ${r.error.message}`;
  if (r.signal) return `killed by ${r.signal}`;
  return "ended without an exit code";
}

if (import.meta.main) {
  let o: Options;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  const code = runLinuxContainers(o, {
    platform: process.platform,
    repo: resolve(dirname(import.meta.dir)),
    home: homedir(),
    registeredRepo: listSpacedocks().find(
      (s) => s.name === "FleetCommand" && s.exists,
    )?.path,
    state: linuxStateDir(getFleetHome()),
    out: (l) => console.log(l),
    sleep: (ms) => Bun.sleepSync(ms),
    run: (cmd, args, opts) => {
      // A run that shows its output streams it straight to the terminal. Piping it through
      // spawnSync's default 1 MiB buffer killed `docker compose up --build` with SIGTERM partway
      // through the apt installs (P10.SS1.SH1.T218) and the exit was reported as a bare failure.
      const r = spawnSync(cmd, args, {
        env: { ...process.env, ...(opts?.env ?? {}) },
        stdio: opts?.quiet
          ? ["ignore", "pipe", "pipe"]
          : ["ignore", "inherit", "inherit"],
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
      });
      return {
        code: r.status ?? 1,
        stdout: r.stdout ?? "",
        why: whyNotExited(r),
      };
    },
  });
  process.exit(code);
}
