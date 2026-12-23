// How the Linux containers join the whole fleet (task P2.SS1.SH1.T69, the owner's decision A).
//
// A container's herdr-core sees only itself, so the FleetCommand window in its desktop shows 0
// Decisions where the PC shows its own. To see the fleet, each container reaches the Mac, the PC
// and the ROG through the Mac with one key made for the containers alone:
//
//   - The key (a fresh ed25519 pair) lives in the fleet home's linux/ folder; the containers mount
//     the folder's container/ part read-only. Its public half goes into the Mac's
//     ~/.ssh/authorized_keys, limited to Docker's addresses (from=), with no terminal, no
//     forwarding and one forced command: the relay script, ~/.ssh/fleet-container-relay.sh.
//   - The relay takes "<machine> <shell line>" and runs the line on that machine: here on the Mac,
//     or on the PC or ROG with the Mac's own ssh. Only machines in its list (the fleet's own
//     machines, written when this runs) are reachable; nothing else.
//   - In a container, `hc machine add --via 'sh ~/.ssh/mac/via.sh <machine>'` adds each of them
//     as a Sector (hc's own way of reaching a machine by another command).
//
// Nothing secret is printed or committed: the private half never leaves the fleet home and the
// containers' read-only mount.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Container, Deps } from "./linux-containers.ts";

/** What marks the container key's line in ~/.ssh/authorized_keys (its comment). */
export const KEY_COMMENT = "fleet-container-key";
/** Where Docker's connections to the Mac come from (127.0.0.1 with Docker Desktop). */
export const DOCKER_FROM = "127.0.0.1,::1,172.16.0.0/12,192.168.65.0/24";
/** The name the Mac is reached by from a container. */
export const MAC_HOST = "host.docker.internal";

export type Target = {
  /** The Sector's name, as the rest of the fleet shows it. */
  name: string;
  /** "local" for this Mac, otherwise how this Mac's ssh reaches it (user@host). */
  ssh: string;
  /** The Mac itself shows it unreachable (the ROG, off), so a failure to join it is no failure. */
  optional?: boolean;
};

/** The folder the containers mount: key, relay, via script and the Mac's host key. */
export function containerDir(state: string): string {
  return join(state, "container");
}

const SAFE = /^[A-Za-z0-9._@:-]+$/;

/** The relay: the forced command of the container key, running on the Mac. */
export function relayScript(targets: Target[]): string {
  const cases = targets
    .filter((t) => SAFE.test(t.name) && (t.ssh === "local" || SAFE.test(t.ssh)))
    .map((t) =>
      t.ssh === "local"
        ? `  '${t.name}') exec /bin/sh -c "$rest" ;;`
        : `  '${t.name}') exec ssh -o BatchMode=yes -o ConnectTimeout=10 -- '${t.ssh}' "$rest" ;;`,
    )
    .join("\n");
  return `#!/bin/sh
# The forced command of the FleetCommand containers' key (bun run linux:containers writes it; task
# P2.SS1.SH1.T69). It gets "<machine> <shell line>" and runs the line on that machine, for the
# machines of this fleet below and no others.
PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export PATH
line="\${SSH_ORIGINAL_COMMAND:-}"
target="\${line%% *}"
rest="\${line#"$target"}"
rest="\${rest# }"
[ -n "$rest" ] || { echo "fleet relay: no command" >&2; exit 2; }
case "$target" in
${cases}
  *) echo "fleet relay: no machine named $target" >&2; exit 2 ;;
esac
`;
}

/** The container-side command `hc machine add --via` runs: it sends "<machine> <line>" to the Mac. */
export function viaScript(macUser: string): string {
  return `#!/bin/sh
# hc's way to a machine of the fleet from this container: through the Mac (task P2.SS1.SH1.T69).
# Usage: via.sh <machine> '<shell line>'
here="$(dirname "$0")"
target="$1"; shift
exec ssh -i "$here/key" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 \\
  -o UserKnownHostsFile="$here/known_hosts" -o LogLevel=ERROR \\
  ${macUser}@${MAC_HOST} "$target $*"
`;
}

/** The container key's line for the Mac's authorized_keys. */
export function authorizedLine(pub: string, relayPath: string): string {
  const [type, blob] = pub.trim().split(/\s+/);
  return `from="${DOCKER_FROM}",command="${relayPath}",restrict ${type} ${blob} ${KEY_COMMENT}`;
}

/** The Mac's authorized_keys with the container key's line set (replaced when it changed). */
export function withContainerKey(current: string, line: string): string {
  const kept = current
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.includes(KEY_COMMENT));
  return `${[...kept, line].join("\n")}\n`;
}

/** Whether a line of an authorized_keys file is the container key's, which containers must not get. */
export function isContainerKeyLine(line: string): boolean {
  return line.includes(KEY_COMMENT);
}

type Member = {
  name: string;
  how: string;
  target?: string;
  state?: string;
};

/** The fleet's machines this Mac knows, other than the containers: from `fleetctl sector ls`. */
export function fleetTargets(stdout: string): Target[] {
  let members: Member[] = [];
  try {
    members = (JSON.parse(stdout) as { members?: Member[] }).members ?? [];
  } catch {
    return [];
  }
  const out: Target[] = [];
  for (const m of members) {
    if (m.how === "this_machine") out.push({ name: m.name, ssh: "local" });
    else if (
      m.target &&
      !m.name.startsWith("fc-") &&
      !m.target.startsWith("ssh://")
    )
      out.push({
        name: m.name,
        ssh: m.target,
        optional: m.state !== "connected",
      });
  }
  return out;
}

/**
 * Make the container key and its files in the state folder, and authorize it on the Mac. Returns
 * the machines the containers will be joined to, or a problem.
 */
export function prepareContainerKey(
  state: string,
  d: Deps,
  macUser: string,
  dryRun: boolean,
): { targets: Target[] } | { problem: string } {
  const dir = containerDir(state);
  const list = d.run(
    "bun",
    [join(d.repo, "src", "cli.ts"), "sector", "ls", "--json"],
    { quiet: true },
  );
  const targets = fleetTargets(list.stdout);
  if (list.code !== 0 || targets.length === 0)
    return {
      problem:
        "`fleetctl sector ls` did not list this Mac's fleet, so the containers cannot be joined to it",
    };
  d.out(
    `container key: ${targets.map((t) => t.name).join(", ")} reachable through the Mac`,
  );
  if (dryRun) return { targets };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = join(dir, "key");
  if (!existsSync(key)) {
    d.out(`container key: make ${key}`);
    const r = d.run("ssh-keygen", [
      "-q",
      "-t",
      "ed25519",
      "-N",
      "",
      "-C",
      KEY_COMMENT,
      "-f",
      key,
    ]);
    if (r.code !== 0)
      return { problem: "ssh-keygen failed for the container key" };
  }
  // sshd runs a forced command through a shell without quoting it, and the fleet home's path
  // holds a space (Application Support), so the relay sits in ~/.ssh, which is owner-only.
  mkdirSync(join(d.home, ".ssh"), { recursive: true, mode: 0o700 });
  const relay = join(d.home, ".ssh", "fleet-container-relay.sh");
  writeFileSync(relay, relayScript(targets), { mode: 0o755 });
  writeFileSync(join(dir, "via.sh"), viaScript(macUser), { mode: 0o755 });
  // The Mac's own sector name, which a container's `livestore join --hub` asks for the grant (task P30.SS1.SH1.T23).
  const mac = targets.find((t) => t.ssh === "local");
  if (mac)
    writeFileSync(join(dir, "mac-name"), `${mac.name}\n`, { mode: 0o644 });
  const hostPub = [
    d.macHostKeyFile ?? "/etc/ssh/ssh_host_ed25519_key.pub",
  ].find((p) => existsSync(p));
  if (!hostPub)
    return {
      problem: "no /etc/ssh/ssh_host_ed25519_key.pub: is Remote Login on?",
    };
  const [type, blob] = readFileSync(hostPub, "utf8").trim().split(/\s+/);
  writeFileSync(join(dir, "known_hosts"), `${MAC_HOST} ${type} ${blob}\n`, {
    mode: 0o644,
  });
  const authFile = join(d.home, ".ssh", "authorized_keys");
  const line = authorizedLine(readFileSync(`${key}.pub`, "utf8"), relay);
  const current = existsSync(authFile) ? readFileSync(authFile, "utf8") : "";
  const next = withContainerKey(current, line);
  if (next !== current) {
    d.out(
      `container key: authorize it in ${authFile} (Docker's addresses only, relay only)`,
    );
    mkdirSync(join(d.home, ".ssh"), { recursive: true, mode: 0o700 });
    writeFileSync(authFile, next, { mode: 0o600 });
  }
  return { targets };
}

type Machine = { name: string; state: string };

function listMachines(stdout: string): Machine[] | null {
  try {
    const m = (JSON.parse(stdout) as { machines?: Machine[] }).machines;
    return Array.isArray(m) ? m : null;
  } catch {
    return null;
  }
}

/** The `hc machine add` arguments that join one machine in a container, through the Mac. */
export function joinArgs(t: Target): string[] {
  return [
    "machine",
    "add",
    "--name",
    t.name,
    "--via",
    `sh /home/fleet/.ssh/mac/via.sh ${t.name}`,
    "--json",
  ];
}

/**
 * Join the PC, the ROG and the Mac to each container's own herdr-core, through the Mac. A machine
 * already there is left alone. Returns the names of containers that could not be joined.
 */
export function joinFleet(
  chosen: Container[],
  targets: Target[],
  d: Deps,
  dryRun: boolean,
): string[] {
  const failed: string[] = [];
  for (const c of chosen) {
    const box = `fc-${c.name}`;
    const exec = (args: string[]) =>
      d.run("docker", ["exec", "-u", "fleet", box, ...args], { quiet: true });
    if (dryRun) {
      for (const t of targets)
        d.out(`join the fleet: docker exec ${box} hc ${joinArgs(t).join(" ")}`);
      continue;
    }
    const have = listMachines(exec(["hc", "machine", "ls", "--json"]).stdout);
    if (!have) {
      failed.push(c.name);
      d.out(
        `${box.padEnd(15)} FAIL  fleet not joined: its herdr-core did not answer`,
      );
      continue;
    }
    const problems: string[] = [];
    for (const t of targets) {
      const known = have.find((m) => m.name === t.name);
      if (known?.state === "connected") continue;
      if (known) exec(["hc", "machine", "rm", t.name, "--json"]);
      const r = exec(["hc", ...joinArgs(t)]);
      if (r.code !== 0 && !t.optional)
        problems.push(
          `${t.name}: ${r.stdout.trim().slice(0, 120) || `exit ${r.code}`}`,
        );
    }
    if (problems.length) {
      failed.push(c.name);
      d.out(`${box.padEnd(15)} FAIL  fleet not joined: ${problems.join("; ")}`);
    } else
      d.out(
        `${box.padEnd(15)} fleet  ${targets.map((t) => t.name).join(", ")} joined through the Mac`,
      );
  }
  return failed;
}
