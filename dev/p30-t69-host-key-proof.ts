// Proof of task P30.SS1.SH1.T69 with a real ssh, a private herdr-core and a throwaway fleet home:
//
//   bun dev/p30-t69-host-key-proof.ts [member name]
//
// The member (default: the first other member of this machine's list that has a Tailscale address) must answer ssh
// at that address, and this machine must be on the tailnet.
//
//   1. With an empty known_hosts, the member is merged into the private core's list (`fleetctl sector merge`, the
//      sync's own step on a machine). The core refuses each address for its host key; only the key of a Tailscale
//      name or address is recorded, the member is added there, and `fleetctl fleet ls` shows it reachable.
//   2. The member is taken off the private core and another key is recorded for its Tailscale hosts. The next merge
//      is refused, the recorded key is not replaced, and `fleetctl fleet ls` shows the reason.
//
// The private core's ssh is a stand-in that gives the real one a known_hosts file of the proof's own
// (`dev/p30-t69-ssh-stand-in.ts`): the account's `~/.ssh/known_hosts` is never read or written, which is checked at
// the end. `sector merge` never sends the list on, so no other machine's list changes. About a minute.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  localTailscale,
  type RosterMember,
  readRoster,
} from "../src/fleet-roster.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { startCore } from "./dev-gate.ts";

const repo = resolve(import.meta.dir, "..");
const platform = process.platform as Platform;
const exe = platform === "win32" ? ".exe" : "";
const find = (program: string) =>
  resolveProgram(program, {
    platform,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(platform),
  });
const hc = find("hc");
if (hc === undefined) throw new Error("hc must be on PATH");
/** Windows' own OpenSSH where there is one: it is what herdr-core finds outside a Git shell. */
const real = (program: string) => {
  const own = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "OpenSSH",
    `${program}.exe`,
  );
  const found = platform === "win32" && existsSync(own) ? own : find(program);
  if (found === undefined) throw new Error(`${program} must be on PATH`);
  return found;
};

const t0 = Date.now();
const say = (l: string) =>
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${l}`);
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  say(`${ok ? "PASS" : "FAIL"} ${what}`);
};

const self = localTailscale();
if (self === undefined) throw new Error("this machine is not on the tailnet");
const wanted = process.argv[2];
const member = readRoster().members.find(
  (m: RosterMember) =>
    !m.removed &&
    m.tailscale?.ip !== undefined &&
    m.tailscale.ip !== self.ip &&
    (wanted === undefined || m.name === wanted),
);
if (member?.tailscale?.ip === undefined)
  throw new Error(
    `no member ${wanted ?? "with a Tailscale address"} in this machine's list`,
  );
const tsHosts = [member.tailscale.name, member.tailscale.ip];

const accountKnown = join(homedir(), ".ssh", "known_hosts");
const digest = (file: string) =>
  existsSync(file)
    ? createHash("sha256").update(readFileSync(file)).digest("hex")
    : "none";
const accountBefore = digest(accountKnown);

const work = mkdtempSync(join(tmpdir(), "fc-t69-proof-"));
const home = join(work, "fleet");
const bin = join(work, "bin");
mkdirSync(home);
mkdirSync(bin);
const known = join(work, "known_hosts").replaceAll("\\", "/");
const sshLog = join(work, "ssh.log");
writeFileSync(known, "");
writeFileSync(sshLog, "");

const built = spawnSync(
  process.execPath,
  [
    "build",
    "--compile",
    join(repo, "dev", "p30-t69-ssh-stand-in.ts"),
    "--outfile",
    join(bin, `ssh${exe}`),
  ],
  { cwd: work, encoding: "utf8", windowsHide: true, timeout: 120_000 },
);
if (built.status !== 0) throw new Error(`no ssh stand-in: ${built.stderr}`);
copyFileSync(join(bin, `ssh${exe}`), join(bin, `scp${exe}`));

process.env.T69_REAL_SSH = real("ssh");
process.env.T69_REAL_SCP = real("scp");
process.env.T69_KNOWN_HOSTS = known;
process.env.T69_SSH_LOG = sshLog;
process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ""}`;
process.env.FLEETCTL_NO_ALERTS = "1";
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";

const core = startCore(hc, home);
const env = core.env as NodeJS.ProcessEnv;
const fleetctl = (args: string[], input?: string) => {
  const r = spawnSync(
    process.execPath,
    [join(repo, "src", "cli.ts"), ...args],
    {
      env,
      cwd: work,
      encoding: "utf8",
      timeout: 600_000,
      windowsHide: true,
      ...(input === undefined ? {} : { input }),
    },
  );
  return { code: r.status, out: `${r.stdout}${r.stderr}`.trim() };
};
/** One merge of the member into the private core's list, as another machine's sync sends it. */
const merge = () => {
  const r = fleetctl(
    ["sector", "merge", "--json"],
    JSON.stringify({ schema_version: 1, members: [member] }),
  );
  try {
    const a = JSON.parse(r.out) as { done: string[]; failed: string[] };
    for (const l of a.done) say(`  done: ${l}`);
    for (const l of a.failed) say(`  failed: ${l}`);
    return a;
  } catch {
    say(`  sector merge (exit ${r.code}) ${r.out}`);
    return { done: [], failed: [r.out] };
  }
};
const row = () => {
  const r = fleetctl(["fleet", "ls"]);
  const line =
    r.out.split(/\r?\n/).find((l) => l.startsWith(member.name)) ?? r.out;
  say(`  fleet ls: ${line}`);
  return line;
};
const knownHosts = () =>
  readFileSync(known, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .map((l) => (l.split(" ")[0] ?? "").toLowerCase());
const isTs = (host: string) =>
  tsHosts.some((h) => host.split(",").includes(h.toLowerCase()));

try {
  say(
    `${member.name} at ${tsHosts.join(" and ")}, from ${self.name}; ssh is ${process.env.T69_REAL_SSH}`,
  );

  say("1. An empty known_hosts");
  const first = merge();
  const added = first.done.find((l) => l.startsWith(`added ${member.name} (`));
  check(
    added !== undefined && tsHosts.some((h) => added.includes(`@${h}`)),
    `the member is added at a Tailscale name or address: ${added ?? "not added"}`,
  );
  check(first.failed.length === 0, "nothing failed");
  const after = knownHosts();
  say(`  known_hosts now holds: ${after.join(" ") || "nothing"}`);
  check(
    after.length > 0 && after.every(isTs),
    "only the key of its Tailscale name or address was recorded, none of a home address",
  );
  check(
    readFileSync(sshLog, "utf8").includes("ssh "),
    "the private core's ssh was the stand-in",
  );
  // The core says "connecting" for a moment after the add.
  let line = row();
  for (let i = 0; i < 30 && /not reachable/.test(line); i++) {
    await sleep(2000);
    line = row();
  }
  check(
    /\sreachable/.test(line) && !/not reachable/.test(line),
    "fleet ls shows it reachable",
  );

  say("2. The recorded key has changed");
  const rm = spawnSync(hc, ["machine", "rm", member.name], {
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });
  if (rm.status !== 0) throw new Error(`machine rm: ${rm.stderr}`);
  const key = join(work, "other-key");
  const gen = spawnSync(
    "ssh-keygen",
    ["-q", "-t", "ed25519", "-N", "", "-C", "t69-proof", "-f", key],
    { encoding: "utf8", windowsHide: true, timeout: 60_000 },
  );
  if (gen.status !== 0) throw new Error(`ssh-keygen: ${gen.stderr}`);
  const other = readFileSync(`${key}.pub`, "utf8")
    .trim()
    .split(" ")
    .slice(0, 2)
    .join(" ");
  const changed = `${tsHosts.map((h) => `${h} ${other}`).join("\n")}\n`;
  writeFileSync(known, changed);
  const second = merge();
  check(
    !second.done.some((l) => l.startsWith("added ")),
    "the member is not added",
  );
  const why = second.failed.find((l) => l.includes(member.name)) ?? "";
  check(
    /Host key verification failed|IDENTIFICATION HAS CHANGED/i.test(why),
    "the merge says the host key was refused",
  );
  check(
    /the host key recorded for \S+ has changed/.test(why) &&
      why.includes(`no other address of ${member.name} was tried`),
    "it says the recorded key has changed and that no other address was tried",
  );
  check(
    readFileSync(known, "utf8") === changed,
    "the recorded key was not replaced",
  );
  const refused = row();
  check(
    /could not add it here/.test(refused) &&
      /Host key verification failed|IDENTIFICATION HAS CHANGED/i.test(refused),
    "fleet ls shows the reason",
  );
} finally {
  core.stop();
  check(
    digest(accountKnown) === accountBefore,
    "the account's own known_hosts is as it was",
  );
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
say(failed === 0 ? "All passed." : `${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
