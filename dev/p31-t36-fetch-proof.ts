// Task P31.SS1.SH1.T36 proof: `fleetctl chat fetch` run by hand between two throwaway fleet homes, each with a private
// herdr-core and a home folder of its own, joined by a command in place of ssh. The files lie only in the second home
// (`~/...`). Prints both files' sha256, a second fetch, a hostile name, a gone file, one too big, and the machine cut off.
// All names and files are made up; nothing is opened. macOS or Linux: bun dev/p31-t36-fetch-proof.ts
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type Platform, resolveProgram } from "../src/paths.ts";
import { type GateCore, startCore } from "./dev-gate.ts";

const cli = resolve(import.meta.dir, "../src/cli.ts");
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
}) as string;
if (hc === undefined) throw new Error("hc is not on the PATH");
const tree = mkdtempSync(join(tmpdir(), "fc-p31t36-"));
const dir = (name: string) => {
  const d = join(tree, name);
  mkdirSync(d, { recursive: true });
  return d;
};
const script = (name: string, body: string) => {
  const f = join(tree, name);
  writeFileSync(f, `#!/bin/sh\n${body}\n`);
  chmodSync(f, 0o755);
  return f;
};
const sum = (f: string) =>
  createHash("sha256").update(readFileSync(f)).digest("hex");

const cores: GateCore[] = [];
/** A private core whose programs have `home` as their home folder. */
function coreWithHome(home: string, fleetHome: string): GateCore {
  const was = process.env.HOME;
  process.env.HOME = home;
  try {
    const c = startCore(hc, fleetHome);
    cores.push(c);
    return c;
  } finally {
    process.env.HOME = was;
  }
}

let failed = 0;
const check = (what: string, ok: boolean) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
};
try {
  const farHome = dir("far-home");
  const here = coreWithHome(dir("here-home"), dir("fleet-a"));
  await sleep(5); // the session's name has the time in it
  const far = coreWithHome(farHome, dir("fleet-b"));
  const program = script(
    "fleetctl",
    `exec '${process.execPath}' '${cli}' "$@"`,
  );
  const cut = join(tree, "cut");
  const via = script(
    "to-far",
    `[ -f '${cut}' ] && exit 255\nunset HC_SOCKET HC_TERMINAL_SOCKET\nexport HOME='${farHome}' XDG_STATE_HOME='${far.env.XDG_STATE_HOME}' HC_SESSION='${far.env.HC_SESSION}'\nexec sh -c "$1"`,
  );
  const temp = dir("temp");
  const env = { ...here.env, FLEETCTL_REMOTE_PROGRAM: program, TMPDIR: temp };
  const added = spawnSync(
    hc,
    ["machine", "add", "--via", via, "--name", "far"].concat(
      "--session",
      far.env.HC_SESSION as string,
    ),
    { env, encoding: "utf8", timeout: 60_000 },
  );
  if (added.status !== 0)
    throw new Error(`machine add: ${added.stderr}${added.stdout}`);

  const fetchIt = (path: string, ...more: string[]) => {
    const args = [cli, "chat", "fetch", path, ...more];
    const r = spawnSync(process.execPath, args, {
      env,
      encoding: "utf8",
      timeout: 120_000,
    });
    const said = `${r.stdout}${r.stderr}`.trim().replaceAll(tree, "<tree>");
    console.log(`$ fleetctl ${args.slice(1).join(" ")}\n  ${said}`);
    return { code: r.status, said, path: r.stdout.trim().split(": ").at(-1) };
  };
  const shot = join(farHome, "shot.png");
  writeFileSync(shot, randomBytes(7 * 1024 * 1024));
  const one = fetchIt("~/shot.png", "--from", "far");
  console.log(`  there ${sum(shot)}\n  here  ${sum(one.path as string)}`);
  check("7 MB fetched whole", sum(shot) === sum(one.path as string));
  const two = fetchIt("~/shot.png", "--from", "far");
  check("the second fetch carries nothing", /not fetched again/.test(two.said));
  const guess = fetchIt("~/shot.png");
  check("found with no machine named", guess.path === one.path);

  const bad = `a b & touch ran; $(touch ran) "q" 'r'.png`;
  writeFileSync(join(farHome, bad), "hostile");
  const three = fetchIt(`~/${bad}`, "--from", "far");
  check(
    "a hostile name is fetched and ran nothing",
    sum(three.path as string) === sum(join(farHome, bad)) &&
      ![tree, farHome, temp, process.cwd()].some((d) =>
        existsSync(join(d, "ran")),
      ),
  );
  check("gone", /is gone/.test(fetchIt("~/no.png", "--from", "far").said));
  writeFileSync(join(farHome, "big.png"), "");
  truncateSync(join(farHome, "big.png"), 11 * 1024 * 1024);
  check("big", /11\.0 MB/.test(fetchIt("~/big.png", "--from", "far").said));
  writeFileSync(cut, "");
  far.stop();
  check("off", /is off/.test(fetchIt("~/shot.png", "--from", "far").said));
} finally {
  for (const c of cores) c.stop();
  rmSync(tree, { recursive: true, force: true });
}
process.exit(failed === 0 ? 0 : 1);
