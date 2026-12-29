// Task P30.SS2.SH2.T1 proof: the Mailbox with 3000 done marks and 1000 items in the real Herdr window with this checkout's
// FleetView, hidden (dev/proof-window.ts), on a throwaway fleet home, Herdr home and private core. Nothing of the owner's is
// read or written; all words are made up. With 771 marks Herdr had cut the page off ("could not be re-rendered").
//   1. 990 of the items are marked done: "Needs you" says 10 and lists them.
//   2. None is marked: "Needs you" says 1000, and the page draws the first 50 of them.
//   bun dev/p30-sh2-t1-mailbox-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { brokenViews } from "./broken-view.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p30-sh2-t1-shots");
mkdirSync(out, { recursive: true });
const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-p30t1-")));
const user = join(tree, "user");
const home = join(tree, "home");
const appHome = join(tree, "herdr");
const repo = join(user, "Harbour");
for (const d of [user, home, appHome, repo]) mkdirSync(d, { recursive: true });
process.env.HOME = user;
process.env.USERPROFILE = user;

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const top = resolve(import.meta.dir, "..");
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;

const log: string[] = [];
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  const s = `${ok ? "PASS" : "FAIL"} ${what}`.replaceAll(tree, "<proof>");
  log.push(s);
  console.log(s);
};
const git = (...a: string[]) => spawnSync("git", a, { cwd: repo });
git("init", "-q");
git("remote", "add", "origin", "https://example.invalid/Harbour.git");
git(
  "-c",
  "user.name=proof",
  "-c",
  "user.email=proof@example.invalid",
  "commit",
  "-q",
  "--allow-empty",
  "-m",
  "init",
);
spawnSync(process.execPath, [join(top, "src", "cli.ts"), "commission", "."], {
  cwd: repo,
  env: { ...process.env, FLEET_HOME: home },
});

const ids = [...Array(1000)].map(() => crypto.randomUUID());
appendFileSync(
  join(repo, ".fleet", "ledger", "events.jsonl"),
  `${ids
    .map((id, i) =>
      JSON.stringify({
        v: 1,
        id,
        ts: new Date(Date.now() - (1000 - i) * 60_000).toISOString(),
        kind: "message.say",
        actor: "first-mate",
        data: {
          from: "first-mate",
          to: "ty",
          text: `Lamp ${i + 1} is out. May I change it?`,
        },
      }),
    )
    .join("\n")}\n`,
);
/** 3000 marks: `mine` of them are items on the list, the others are of messages long gone. */
const marks = (mine: number) =>
  writeFileSync(
    join(home, "mailbox.json"),
    JSON.stringify({
      done: [
        ...ids.slice(0, mine),
        ...[...Array(3000 - mine)].map(() => crypto.randomUUID()),
      ],
      snooze: {},
    }),
  );

const core = startCore(hc, home);
const env: Record<string, string | undefined> = {
  ...core.env,
  HOME: user,
  USERPROFILE: user,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
  FLEET_HOME: home,
};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const sharedOf = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};
async function frames(ms: number) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500))
    run(["shot", join(tree, "frame.png")]);
}
const windowLog = join(tree, "window.log");
let win: ProofWindow | undefined;
async function visit(name: string, mine: number) {
  marks(mine);
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p30t1-${process.pid}-${name}`,
    log: windowLog,
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 240) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await frames(2000);
  run(["do", "fleet-view.mailbox"]);
  const want = 1000 - mine;
  for (
    const end = Date.now() + 40_000;
    sharedOf("mp.mailboxN") !== want && Date.now() < end;
  )
    await frames(500);
  await frames(9000); // the draw times are written some seconds late
  check(
    sharedOf("mp.mailboxN") === want,
    `${name}: ${want} need the owner; the page counted ${sharedOf("mp.mailboxN")}`,
  );
  const shot = run(["shot", join(out, `${name}.png`)]);
  check(shot.status === 0, `${name}: the picture is kept`);
  win.close();
  for (let i = 0; i < 40 && run(["status"]).status === 0; i++) await sleep(250);
  // The window's log says nothing of a draw that was cut off: the red line in the picture does, and the page's own times.
  const broken = brokenViews(readFileSync(join(out, `${name}.png`)));
  check(broken.length === 0, `${name}: no part of the picture is broken`);
  const draws = sharedOf("mp.drawCuts") ?? {};
  const cut = Object.keys(draws.cut ?? {});
  check(
    cut.length === 0,
    `${name}: Herdr cut no draw off${cut.length ? ` (${cut.join(", ")})` : ""}; the longest took ${JSON.stringify(draws.slowestMs ?? {})}`,
  );
}
try {
  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(top, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished", layout: "fleet-view" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 2000, 1200] }),
  );
  await visit("1-990-done", 990);
  await visit("2-none-done", 0);
} catch (e) {
  check(
    false,
    `the proof ran to its end (${String((e as Error)?.message ?? e)})`,
  );
} finally {
  win?.close();
  core.stop();
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
