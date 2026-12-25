// Proof of task P30.SS1.SH1.T34 with real builds, a real watcher and a private herdr-core (macOS or Linux):
//
//   bun dev/p30-t34-watcher-place-proof.ts [--new <fleetctl>]
//
// A throwaway account home under `.fleet/` (not in the temporary folder) is set up as the Mac was on 24 Dec 2026: the
// installed mod and the login item name a fleetctl in a folder in the temporary folder, and the watcher runs from
// there. Then a new build's `fleetctl upgrade` runs, as `fleet upgrade-all` has it run on a follower. Checked:
//   1. the watcher's program and the login item are the installed ~/.local/bin/fleetctl;
//   2. with the temporary folder removed the watcher keeps running, and after a kill the login item's own command
//      starts it again from the installed place.
// `--new` takes a ready build in place of this checkout's (a build from before the fix fails at 1).
// `launchctl` is a stand-in that only writes down its arguments, so the account's real login item is never touched;
// `brew`, `pip` and `npm` are stand-ins that fail, so the upgrade's REA step installs nothing on this machine.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { artifactFor, buildArgs } from "../scripts/release-targets.ts";
import { FLEETCTL_FILE } from "../src/install.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import {
  autostartStatus,
  launchAgentPlist,
  plistPath,
  realAutostartDeps,
} from "../src/watch-autostart.ts";
import { type GateCore, startCore } from "./dev-gate.ts";

const platform = process.platform as Platform;
const root = join(import.meta.dir, "..");
if (platform !== "darwin") {
  console.error("this proof is for macOS (the login item is a LaunchAgent)");
  process.exit(2);
}
const say = (l: string) => console.log(l);
let failed = false;
const check = (what: string, ok: boolean, seen: string) => {
  if (!ok) failed = true;
  say(`${ok ? "ok  " : "FAIL"} ${what}: ${seen}`);
};

const at = process.argv.indexOf("--new");
const given = at < 0 ? undefined : process.argv[at + 1];
const work = join(root, ".fleet", "t34-proof");
rmSync(work, { recursive: true, force: true });
const home = join(work, "home");
const local = join(home, ".local", "bin", "fleetctl");
const mod = join(home, ".config", "herdr-app", "mods", "fleet-view");
const shims = join(work, "shims");
const dist = join(work, "dist");
for (const d of [dirname(local), dirname(mod), shims, dist])
  mkdirSync(d, { recursive: true });
const temp = mkdtempSync("/private/tmp/fc-t34-");
const inTemp = join(temp, "fleetctl-macos-arm64");

async function build(label: string, out: string): Promise<void> {
  const target = artifactFor(process.platform, process.arch);
  if (target === undefined) throw new Error("no build for this system");
  // A folder each, so two builds can run at once.
  const folder = `${work}/build-${label.split(" ")[0]}`;
  const p = Bun.spawn([process.execPath, ...buildArgs(target, folder, label)], {
    cwd: root,
    stdout: "ignore",
    stderr: "pipe",
  });
  const problem = await new Response(p.stderr).text();
  if ((await p.exited) !== 0) throw new Error(problem);
  copyFileSync(join(folder, target.file), out);
  chmodSync(out, 0o755);
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const programOf = (pid: number): string =>
  spawnSync("ps", ["-o", "command=", "-p", String(pid)], {
    encoding: "utf8",
  }).stdout.trim();

let core: GateCore | undefined;
const pids = new Set<number>();
try {
  say("building the old and the new fleetctl");
  const newBuild = join(dist, "fleetctl-macos-arm64");
  await Promise.all([
    build("t34-old 2026-12-18", inTemp),
    given === undefined
      ? build("t34-new 2026-12-24", newBuild)
      : copyFileSync(given, newBuild),
  ]);
  copyFileSync(inTemp, local);
  for (const c of ["layouts", "mods", "themes", "assets"])
    if (existsSync(join(root, c)))
      cpSync(join(root, c), join(dist, c), { recursive: true });
  cpSync(join(root, "mods", "fleet-view"), mod, { recursive: true });
  writeFileSync(
    join(mod, FLEETCTL_FILE),
    JSON.stringify({ command: inTemp, args: [] }),
  );
  const calls = join(work, "launchctl.txt");
  writeFileSync(
    join(shims, "launchctl"),
    `#!/bin/sh\necho "$@" >> '${calls}'\n`,
  );
  chmodSync(join(shims, "launchctl"), 0o755);
  for (const name of ["brew", "pip", "pip3", "npm"]) {
    writeFileSync(join(shims, name), "#!/bin/sh\nexit 1\n");
    chmodSync(join(shims, name), 0o755);
  }

  const hc = resolveProgram("hc", {
    platform,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(platform),
  });
  const app = resolveProgram("herdr-app", {
    platform,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(platform),
  });
  if (hc === undefined || app === undefined)
    throw new Error("hc and herdr-app must be on PATH");
  process.env.PATH = `${shims}:${dirname(local)}:${process.env.PATH}`;
  process.env.HOME = home;
  process.env.HERDR_APP_HOME = dirname(dirname(mod));
  process.env.HERDR_APP_PATH = app;
  process.env.FLEETCTL_NO_ALERTS = "1";
  process.env.FLEETCTL_NO_SPREAD = "1";
  process.env.FLEETCTL_NO_ICON = "1";
  process.env.FLEETCTL_NO_WINDOW_SWITCH = "1";
  process.env.FLEETCTL_UPGRADE_FOLLOW = "1";
  core = startCore(hc, join(work, "fleet"));
  const env = core.env as NodeJS.ProcessEnv;
  const run = (program: string, args: string[]): string => {
    const r = spawnSync(program, args, {
      env,
      cwd: work,
      encoding: "utf8",
      timeout: 120_000,
    });
    const text = `${r.stdout}${r.stderr}`.trim();
    say(`$ ${program} ${args.join(" ")}  (exit ${r.status})`);
    for (const l of text.split("\n")) say(`    ${l}`);
    return text;
  };
  const watcher = (): number => {
    const r = spawnSync(local, ["watch", "status"], { env, encoding: "utf8" });
    const pid = Number(/running pid (\d+)/.exec(r.stdout)?.[1] ?? 0);
    if (pid > 0) pids.add(pid);
    return pid;
  };
  // The login item as this throwaway home holds it.
  const item = async () => {
    const d = await realAutostartDeps(local);
    return (await autostartStatus({ ...d, home })).command ?? "none";
  };

  say("\nas it was: everything names the temporary folder");
  mkdirSync(dirname(plistPath(home)), { recursive: true });
  writeFileSync(plistPath(home), launchAgentPlist(inTemp, home));
  const was = await item();
  check(
    "the old login item names the temporary folder",
    was === `${inTemp} watch --ensure`,
    was,
  );
  run(inTemp, ["watch", "--ensure"]);
  const before = watcher();
  check(
    "the old watcher runs from the temporary folder",
    programOf(before).startsWith(inTemp),
    programOf(before),
  );

  say("\n1. the upgrade");
  run(newBuild, ["upgrade"]);
  // The upgrade leaves the login item of a throwaway home alone, so its own step is run by name.
  run(local, ["watch", "autostart", "on"]);
  const after = watcher();
  check(
    "the watcher runs the installed fleetctl",
    after !== before && programOf(after) === `${local} watch`,
    `pid ${after}: ${programOf(after)}`,
  );
  const command = await item();
  check(
    "the login item runs the installed fleetctl",
    command === `${local} watch --ensure`,
    command,
  );

  say("\n2. the temporary folder is removed");
  rmSync(temp, { recursive: true, force: true });
  await Bun.sleep(2000);
  check(
    "the watcher keeps running",
    after > 0 && alive(after) && watcher() === after,
    `pid ${watcher()}`,
  );
  if (after > 0 && alive(after)) process.kill(after, "SIGKILL");
  await Bun.sleep(1000);
  const [program = "", ...args] = command.split(" ");
  run(program, args);
  const again = watcher();
  check(
    "after a kill the login item's command starts it again from the installed place",
    again > 0 && again !== after && programOf(again).startsWith(local),
    `pid ${again}: ${programOf(again)}`,
  );
  say(
    `\nlaunchctl was asked (stand-in): ${readFileSync(calls, "utf8").trim().split("\n").join("; ")}`,
  );
} catch (e) {
  failed = true;
  say(`FAIL ${e instanceof Error ? e.message : String(e)}`);
} finally {
  for (const pid of pids) if (alive(pid)) process.kill(pid, "SIGTERM");
  core?.stop();
  rmSync(temp, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}
say(failed ? "\nFAILED" : "\nPASSED");
process.exit(failed ? 1 : 0);
