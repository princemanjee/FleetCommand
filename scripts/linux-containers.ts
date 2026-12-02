// `bun run linux:containers`: build and start the six Linux containers on the Mac, then prove each
// one over SSH (Issue 07 of .scratch/install-and-linux). The definitions are containers/linux/
// (one Dockerfile per distribution and compose.yaml); this script only feeds them their paths and
// checks the result.
//
//   bun run linux:containers                 rebuild and restart all six, then check each over SSH
//   bun run linux:containers -- --check      only check the running containers over SSH
//   bun run linux:containers -- --dry-run    print every step and change nothing
//   bun run linux:containers -- --only arch  limit any of the above to one container (repeatable)
//
// Docker work runs on the Mac only (the owner's rule: Docker on the PC caused the 2026-11-29
// kernel handle leak), so the script refuses to run anywhere but macOS. Nothing secret goes into
// a container: only public keys (the Mac's ~/.ssh/authorized_keys and ~/.ssh/*.pub) and an SSH
// host key made here and kept under .fleet/linux/ so it survives rebuilds.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export type Container = {
  name: string;
  distro: string;
  platform: "linux/arm64" | "linux/amd64";
  port: number;
};

/** The six containers, in the order compose.yaml lists them. Keep the two in step. */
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
];

export const PROJECT = "fc-linux";
export const SSH_USER = "fleet";

export type Options = {
  dryRun: boolean;
  checkOnly: boolean;
  only: string[];
};

export function parseArgs(argv: string[]): Options {
  const o: Options = { dryRun: false, checkOnly: false, only: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") o.dryRun = true;
    else if (a === "--check") o.checkOnly = true;
    else if (a === "--only") {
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

export type RunResult = { code: number; stdout: string };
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
};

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
      if (t && !t.startsWith("#") && !keys.includes(t)) keys.push(t);
    }
  }
  return keys;
}

/** The command that runs on each container over SSH; its output is one `key=value` per line. */
export const PROBE =
  'echo "arch=$(uname -m)"; echo "git=$(git --version)"; echo "bun=$(bun --version)"; ' +
  'echo "repo=$(git -C ~/FleetCommand rev-parse --short HEAD)"';

export function parseProbe(stdout: string): Record<string, string> {
  const r: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) r[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  return r;
}

/** What a passing probe must show for a container: its own architecture, git, Bun and a clone. */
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
  return out;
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
export function composeArgs(composeFile: string, names: string[]): string[] {
  return [
    "compose",
    "-f",
    composeFile,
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
  const chosen = o.only.length
    ? CONTAINERS.filter((c) => o.only.includes(c.name))
    : CONTAINERS;
  const names = chosen.map((c) => c.name);
  const composeFile = join(d.repo, "containers", "linux", "compose.yaml");
  const state = join(d.repo, ".fleet", "linux");

  if (!o.checkOnly) {
    const gitDir = d.run(
      "git",
      ["-C", d.repo, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { quiet: true },
    );
    if (gitDir.code !== 0) {
      d.out(`linux:containers: PROBLEM: ${d.repo} is not a git repository`);
      return 1;
    }
    const repoGit = gitDir.stdout.trim();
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
    const args = composeArgs(composeFile, names);
    d.out(`run: docker ${args.join(" ")}`);
    if (!o.dryRun) {
      const r = d.run("docker", args, {
        env: { FC_REPO_GIT: repoGit, FC_LINUX_STATE: state },
      });
      if (r.code !== 0) {
        d.out(
          "linux:containers: PROBLEM: docker compose failed (its output is above; is Docker Desktop running?)",
        );
        return 1;
      }
    }
  }

  let failed = 0;
  for (const c of chosen) {
    const args = sshArgs(c);
    if (o.dryRun) {
      d.out(`check: ssh ${args.slice(0, -1).join(" ")} '<probe>'`);
      continue;
    }
    // A fresh container clones and runs bun install before the check can pass; wait for it.
    let problems: string[] = ["not reached over SSH"];
    let probe: Record<string, string> = {};
    for (let attempt = 0; attempt < 60; attempt++) {
      const r = d.run("ssh", args, { quiet: true });
      probe = parseProbe(r.stdout);
      problems =
        r.code === 0 ? probeProblems(c, probe) : ["not reached over SSH"];
      if (problems.length === 0) break;
      d.sleep(5000);
    }
    const name = `fc-${c.name}`.padEnd(15);
    if (problems.length === 0)
      d.out(
        `${name} pass  ${c.distro}, ${probe.arch}, port ${c.port}, ${probe.git}, bun ${probe.bun}, repo ${probe.repo}`,
      );
    else {
      failed++;
      d.out(
        `${name} FAIL  ${c.distro}, port ${c.port}: ${problems.join("; ")}`,
      );
    }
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
    out: (l) => console.log(l),
    sleep: (ms) => Bun.sleepSync(ms),
    run: (cmd, args, opts) => {
      const r = spawnSync(cmd, args, {
        env: { ...process.env, ...(opts?.env ?? {}) },
        stdio: opts?.quiet
          ? ["ignore", "pipe", "pipe"]
          : ["ignore", "pipe", "inherit"],
        encoding: "utf8",
      });
      if (!opts?.quiet && r.stdout) process.stdout.write(r.stdout);
      return { code: r.status ?? 1, stdout: r.stdout ?? "" };
    },
  });
  process.exit(code);
}
