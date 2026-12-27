// Task P29.SS2.SH1.T1 proof: `report unknown` and a proof's result in the real window. One throwaway project with four
// Tasks, made with the real `fleetctl`: one done with a proof that holds, one that reports unknown, one from before proofs, and one whose code
// breaks after its proof, so `task accept` refuses it and the First Mate sends it back. Then the Decisions page, the project's
// page, the Ship's Log, and the panels of the Task whose proof held and of the one whose proof was refused.
// The fleet home, the core and the Herdr home are temporary and the window is hidden (dev/proof-window.ts).
//   bun dev/p29-t1-unknown-proof-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { hostname, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p29-t1-shots");
mkdirSync(out, { recursive: true });
const root = realpathSync(mkdtempSync(join(tmpdir(), "fp29-")));
const appHome = mkdtempSync(join(tmpdir(), "fh-p29-"));
const fleetHome = join(root, "fh");
mkdirSync(fleetHome);
const top = resolve(import.meta.dir, "..");
const hc = Bun.which("hc") ?? "hc";
const app = findHerdrApp({ includeDefault: true }) as string;

const log: string[] = [];
const say = (l: string) => {
  const t = l.split(root).join("<tmp>").trimEnd();
  log.push(t);
  console.log(t);
};
let failed = 0;
const expectThat = (what: string, ok: boolean) => {
  if (!ok) failed++;
  say(`${ok ? "OK  " : "FAIL"} ${what}`);
};

const core = startCore(hc, fleetHome);
// A home folder of its own, so the spend read from session logs is nothing and never this computer's (Windows asks
// USERPROFILE for it, the others HOME), and a core not named after this computer.
const fakeHome = join(root, "home");
mkdirSync(fakeHome);
core.env.HOME = fakeHome;
core.env.USERPROFILE = fakeHome;
// StarFleet Command: a stand-in with no usage, so the service this computer really runs is never asked.
const gateway = createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  res.setHeader("content-type", "application/json");
  if (path === "/api/usage/history") res.end('{"history":[]}');
  else if (path === "/api/keys") res.end('{"keys":[]}');
  else {
    res.statusCode = 404;
    res.end("{}");
  }
});
await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", () => r()));
const stateRoot = (
  process.platform === "win32" ? core.env.LOCALAPPDATA : core.env.XDG_STATE_HOME
) as string;
const coreJson = join(
  stateRoot,
  "herdr-core",
  core.env.HC_SESSION as string,
  "core.json",
);
const server = (verb: string) =>
  spawnSync(hc, ["server", verb], {
    env: core.env,
    windowsHide: true,
  });
server("stop");
writeFileSync(
  coreJson,
  JSON.stringify({
    ...JSON.parse(readFileSync(coreJson, "utf8")),
    name: "sample-pc",
  }),
);
server("start");
const fleetctl = (cwd: string, ...a: string[]) => {
  const r = spawnSync(process.execPath, [join(top, "src", "cli.ts"), ...a], {
    cwd,
    encoding: "utf8",
    // As the First Mate runs it: the owner's own hand would accept a proof that does not hold, with a warning.
    env: { ...core.env, FLEETCTL_NO_AUTOLAND: "1", CLAUDECODE: "1" },
    timeout: 120_000,
    windowsHide: true,
  });
  const text = `${r.stdout}${r.stderr}`.trim();
  say(`$ fleetctl ${a.join(" ")}\n${text}\n[exit ${r.status}]`);
  return { code: r.status, text };
};
const must = (cwd: string, ...a: string[]) => {
  const r = fleetctl(cwd, ...a);
  if (r.code !== 0) throw new Error(`fleetctl ${a.join(" ")}: ${r.text}`);
  return r.text;
};
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync(
    "git",
    ["-c", "user.email=p@example.invalid", "-c", "user.name=p", ...a],
    { cwd, encoding: "utf8", windowsHide: true },
  );
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
};

let pw: ProofWindow | undefined;
const run = (a: string[]) =>
  spawnSync(app, a, {
    env: { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app },
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
try {
  const dir = join(root, "Lantern");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "# Lantern\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  must(dir, "commission", dir);
  // The fleet carries a made-up machine name, never this computer's.
  const settingsFile = join(fleetHome, "settings.json");
  const settings = existsSync(settingsFile)
    ? JSON.parse(readFileSync(settingsFile, "utf8"))
    : { schema_version: 1 };
  writeFileSync(
    settingsFile,
    JSON.stringify({
      ...settings,
      fleet_name: "sample-pc",
      name: "sample-pc",
      starfleet_command: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`,
    }),
  );
  writeFileSync(join(fleetHome, "fleet.name"), "sample-pc\n");
  // Not `spawnSync`: the stand-in answers from this process.
  const asked = Bun.spawn(
    [process.execPath, join(top, "src", "cli.ts"), "spend", "--json"],
    { cwd: dir, env: core.env, stdout: "pipe", windowsHide: true },
  );
  const spend = await new Response(asked.stdout).text();
  say(`$ fleetctl spend --json\n${spend.slice(0, 1500)}`);
  expectThat(
    "nothing of this computer's spend is read",
    !/"(?:usd|cost|total)[^"]*":\s*[1-9]/.test(spend),
  );
  /** A build Task with its isolated copy and a committed file its try-it step reads. */
  const task = (title: string) => {
    const id =
      /added (\S+)/.exec(
        must(
          dir,
          "task",
          "add",
          title,
          "--desc",
          "Try it: (1) Run `cat check.txt && grep -qw ok check.txt`: it says ok.",
        ),
      )?.[1] ?? "";
    must(dir, "task", "start", id);
    must(dir, "berth", "get", id);
    const berth = join(dir, ".fleet", "spacedock", `cmd-${id}`);
    writeFileSync(join(berth, "check.txt"), "ok\n");
    git(berth, "add", ".");
    git(berth, "commit", "-q", "-m", title);
    return { id, berth };
  };
  const prove = (t: { id: string; berth: string }, line: string) => {
    must(t.berth, "proof", "run");
    must(
      t.berth,
      "report",
      "done",
      line,
      "--proof",
      `.fleet/proof/${t.id}.json`,
    );
  };
  const holds = task("Light the lamp");
  prove(holds, "The lamp lights; its proof holds");
  expectThat(
    "its proof holds",
    fleetctl(dir, "proof", "check", holds.id).code === 0,
  );
  const lost = task("Find why the lamp flickers");
  expectThat(
    "unknown is held",
    must(
      lost.berth,
      "report",
      "unknown",
      "Why the lamp flickers after an hour",
      "--key",
      "flicker",
      "--step",
      "an hour-long voltage log",
    ).includes("by the Captain of"),
  );
  const broken = task("Dim the lamp");
  prove(broken, "The lamp dims");
  writeFileSync(join(broken.berth, "check.txt"), "it broke\n");
  const refused = fleetctl(dir, "task", "accept", broken.id, "looks right");
  expectThat(
    "a proof that fails now is refused, with both outputs",
    refused.code !== 0 &&
      refused.text.includes("it broke") &&
      refused.text.includes("--proof-override"),
  );
  must(
    dir,
    "task",
    "reject",
    broken.id,
    "its proof does not hold: check.txt says it broke, not ok",
  );

  // Finished before proofs were asked for: in review, with no proof. It is the First Mate's, not the owner's.
  const old = task("Paint the lamp post");
  const inReview = (id: string) =>
    spawnSync(
      process.execPath,
      [
        "-e",
        `const { markReady } = await import(${JSON.stringify(join(top, "src", "plan-store.ts"))}); await markReady(process.argv[1], process.argv[2]);`,
        dir,
        id,
      ],
      { cwd: dir, env: core.env, encoding: "utf8", windowsHide: true },
    );
  const put = inReview(old.id);
  expectThat(
    `an old Task is in review with no proof ${put.stderr}`.trim(),
    put.status === 0,
  );

  // The Bugs page: a bug whose fix is in review.
  must(
    dir,
    "bug",
    "add",
    "--project",
    "Lantern",
    "--title",
    "The lamp hums",
    "--happens",
    "It hums when lit.",
    "--should",
    "It is silent.",
  );
  const bugs = () => must(dir, "bug", "list", "--project", "Lantern");
  const fix = /(\S+) \((?:backlog|todo|doing|review)\)/.exec(bugs())?.[1] ?? "";
  const fixed = inReview(fix);
  expectThat(
    `the bug's fix is in review ${fixed.stderr}`.trim(),
    fixed.status === 0 && bugs().includes("(review)"),
  );

  const il: string[] = [];
  const ic = runInstallCommand(["ui"], {
    out: (l) => il.push(l),
    err: (l) => il.push(l),
    herdrHome: appHome,
    env: { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app },
    srcDir: join(top, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  const version = run(["--version"]).stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? "";
  writeFileSync(
    join(appHome, "update-notes.json"),
    JSON.stringify({ last_run: version, presented: [version] }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1700, 1200] }),
  );
  pw = openProofWindow({
    app,
    env: { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app },
    appHome,
    name: `fc-proof-p29-${process.pid}`,
    show: showWindowFlag(),
  });
  say(`window: ${pw.how}`);
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 60) {
      const s = run(["status"]);
      const alive = spawnSync("tasklist", ["/FI", `PID eq ${pw.pid}`], {
        encoding: "utf8",
        windowsHide: true,
      }).stdout.trim();
      const logFile = join(appHome, "herdr-app.log");
      const tail = existsSync(logFile)
        ? readFileSync(logFile, "utf8").slice(-1500)
        : "no log";
      throw new Error(
        `no window from ${app}: status ${s.status} ${s.error ?? ""} ${s.stdout}${s.stderr}\n${alive}\n${readdirSync(appHome).join(" ")}\n${tail}`,
      );
    }
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  // A window nobody sees draws only when a frame is asked for, and its pages read as they are drawn.
  const drawFor = async (ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(400))
      run(["shot", join(root, "scratch.png")]);
  };
  await drawFor(45_000);
  for (const [cmd, name] of [
    ["go:project:local:Lantern", "2-project"],
    ["projects-page", "4-projects"],
    ["go:shipslog", "3-ships-log"],
    ["go:decisions", "1-decisions"],
    [`task:local:Lantern|${holds.id}`, "5-task-proof-held"],
    [`task:local:Lantern|${broken.id}`, "6-task-proof-refused"],
    ["go:mailbox", "7-mailbox"],
    ["tasks-page", "8-tasks"],
    ["go:bugs", "9-bugs"],
  ] as const) {
    const d = run(["do", `fleet-view.${cmd}`]);
    expectThat(`opened ${cmd} ${d.stderr}`.trim(), d.status === 0);
    // The first page waits for the whole window to fill in, which takes longer than 12 seconds on a busy computer.
    await drawFor(name === "2-project" ? 45_000 : 12_000);
    const s = run(["shot", join(out, `${name}.png`)]);
    expectThat(`picture ${name}.png ${s.stderr}`.trim(), s.status === 0);
  }
} finally {
  if (pw !== undefined) {
    run(["do", "app.quit"]);
    await sleep(1500);
    pw.close();
  }
  core.stop();
  gateway.close();
  // The log names neither this computer nor its user.
  const mine = new RegExp(
    [hostname(), userInfo().username].map((w) => RegExp.escape(w)).join("|"),
    "gi",
  );
  writeFileSync(
    join(out, "run-log.txt"),
    `${log.join("\n").replace(mine, "<this computer>")}\n`,
  );
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
say(failed === 0 ? "every step as expected" : `${failed} step(s) wrong`);
process.exit(failed === 0 ? 0 : 1);
