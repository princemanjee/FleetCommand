// The ssh (and scp) that `dev/p30-t69-host-key-proof.ts` puts first on PATH, compiled. It runs the real program with
// a known_hosts file of the proof's own, so the proof starts from an empty one and never reads or writes the
// account's `~/.ssh/known_hosts`. Each call is noted in T69_SSH_LOG.
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { basename } from "node:path";

const name = basename(process.execPath).replace(/\.exe$/i, "");
const real = process.env[name === "scp" ? "T69_REAL_SCP" : "T69_REAL_SSH"];
const known = process.env.T69_KNOWN_HOSTS;
if (real === undefined || known === undefined) {
  console.error(`${name} stand-in: T69_REAL_SSH and T69_KNOWN_HOSTS not set`);
  process.exit(255);
}
// In a compiled program the arguments start at 2, as under `bun file.ts`.
const args = process.argv.slice(2);
if (process.env.T69_SSH_LOG !== undefined)
  appendFileSync(process.env.T69_SSH_LOG, `${name} ${args.join(" ")}\n`);
const r = spawnSync(
  real,
  [
    "-o",
    `UserKnownHostsFile=${known}`,
    "-o",
    `GlobalKnownHostsFile=${known}.global`,
    ...args,
  ],
  { stdio: "inherit", windowsHide: true },
);
process.exit(r.status ?? 255);
