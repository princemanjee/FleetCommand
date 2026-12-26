// Task P30.SS1.SH1.T95 proof: the real window, hidden, on a made-up fleet home whose project has a chat of 300 lines, says what
// became of a First Mate whose program was lost: the notice in each of its states on the Dashboard, then on the other pages.
//   bun dev/p30-t95-notice-window.ts <out folder> <fleet-view | fleet-view-lcars>
// Both looks at the same time: run it twice. The names of the pictures and logs begin with the look, so one folder takes both. A hidden
// window has no log of its own: what it reports is the `errors` of `herdr-app status`.
// No watcher runs here: the states are put in `<fleet home>/watcher/first-mate.json` as src/first-mate-back.ts writes them.
// That the real program writes them is proven by dev/p30-t95-first-mate-back-proof.ts and test/first-mate-back.test.ts.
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
import type { MateRecord } from "../src/first-mate-back.ts";
import { firstMateLabels } from "../src/hq.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { writeJson } from "../src/watch-outage.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t95-notice");
const look = process.argv[3] ?? "fleet-view";
mkdirSync(out, { recursive: true });
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
});
const app = findHerdrApp({ includeDefault: true });
if (hc === undefined || app === undefined)
  throw new Error("hc and herdr-app must be on this machine");
const src = resolve(import.meta.dir, "..", "src");
const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-t95n-")));
const home = join(tree, "fleet");
const appHome = join(tree, "herdr");
const dock = join(tree, "Harbour");
mkdirSync(home);
mkdirSync(dock);

const t0 = Date.now();
const log: string[] = [];
const note = (s: string) => {
  log.push(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
  console.log(`${look} ${log.at(-1)}`);
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};
const core = startCore(hc, home);
const env = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
  FLEET_OWNER_INPUTS_COPY_DIR: join(tree, "second-machine"),
};
const call = (program: string, args: string[], cwd = tree) => {
  const r = spawnSync(program, args, {
    env,
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
};
const must = (program: string, args: string[], cwd = tree) => {
  const r = call(program, args, cwd);
  if (r.code !== 0)
    throw new Error(`${program} ${args.join(" ")}: exit ${r.code} ${r.text}`);
};
const shot = (name: string) => {
  const r = call(app, ["shot", join(out, `${look}-${name}.png`)]);
  check(r.code === 0, `picture ${look}-${name}.png ${r.code ? r.text : ""}`);
};
const said = (): { kind?: string; text?: string } | null => {
  try {
    const all = JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
    return all["mp.firstmate-back"] ?? null;
  } catch {
    return null;
  }
};

const LOST = Date.now() - 4 * 60_000;
const base: MateRecord = {
  state: "starting",
  lost: new Date(LOST).toISOString(),
  how: "resume",
  session: "made-up",
  starts: [LOST],
  cwd: join(home, "first-mate"),
  class: "claude-code",
  labels: firstMateLabels(),
};
const STATES: [MateRecord["state"], Partial<MateRecord>, string][] = [
  ["starting", {}, "It is being started again"],
  [
    "failed",
    { why: "claude-code was still starting after 180000 ms" },
    "could not be started again",
  ],
  [
    "held",
    { why: "claude.exe runs in the shell in its terminal" },
    "claude.exe runs in the shell",
  ],
  [
    "back",
    { back: new Date(LOST + 9000).toISOString() },
    "in the same conversation",
  ],
];

let win: ProofWindow | undefined;
try {
  must("git", ["init", "-q"], dock);
  must("git", ["config", "user.name", "t"], dock);
  must("git", ["config", "user.email", "t@example.invalid"], dock);
  must("git", ["commit", "-q", "--allow-empty", "-m", "init"], dock);
  must(process.execPath, [join(src, "cli.ts"), "commission", dock]);
  // 300 lines, as `fleetctl say` writes them.
  const lines: string[] = [];
  for (let i = 1; i <= 300; i++) {
    const [from, to] = i % 2 ? ["ty", "first-mate"] : ["first-mate", "admiral"];
    lines.push(
      JSON.stringify({
        v: 1,
        id: crypto.randomUUID(),
        ts: new Date(Date.now() - (301 - i) * 60_000).toISOString(),
        kind: "message.say",
        actor: from,
        data: {
          from,
          to,
          text:
            i % 2
              ? `Line ${i}: is pier ${i} painted yet?`
              : `Line ${i}: pier ${i - 1} is painted, Fleet Admiral. The lamps come next.`,
        },
      }),
    );
  }
  appendFileSync(
    join(dock, ".fleet", "ledger", "events.jsonl"),
    `${lines.join("\n")}\n`,
  );

  const installed: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => installed.push(l),
    err: (l) => installed.push(l),
    herdrHome: appHome,
    env,
    srcDir: src,
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${installed.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.chatHidden": false,
      "mp.view": { kind: "dashboard" },
      layout: look,
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t95n-${look}-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; call(app, ["status"]).code !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  call(app, ["do", "layout.switch", "--name", look]);
  call(app, ["do", "fleet-view.go:dashboard"]);
  await sleep(3000);

  for (const [state, more, words] of STATES) {
    writeJson(join(home, "watcher"), "first-mate.json", {
      ...base,
      state,
      ...more,
    });
    // The window looks every 10 s.
    for (let i = 0; said()?.kind !== state && i < 100; i++) await sleep(200);
    const n = said();
    check(
      n?.kind === state && n.text?.includes(words) === true,
      `${state}: ${n?.text}`,
    );
    await sleep(1000);
    shot(`dashboard-${state}`);
  }
  // The last state, `back`, on the other pages.
  for (const [name, page] of [
    ["chat", "project:local:Harbour"],
    ["decisions", "decisions"],
    ["mailbox", "mailbox"],
    ["tasks", "project:local:Harbour@tasks"],
  ] as const) {
    call(app, ["do", `fleet-view.go:${page}`]);
    await sleep(4000);
    if (name === "chat") {
      // The mod writes this down at the chat's first frame with lines in it.
      const first = join(
        appHome,
        "mods",
        "fleet-view",
        ".gen",
        "chat-first.log",
      );
      let lines = "";
      for (let i = 0; !lines.includes("first lines") && i < 100; i++) {
        await sleep(200);
        try {
          lines = readFileSync(first, "utf8").trim();
        } catch {}
      }
      check(lines.includes("first lines"), `the chat: ${lines}`);
    }
    shot(name);
  }
  const errors = call(app, ["status"]).text.match(/"errors": \[[^\]]*\]/)?.[0];
  check(errors === '"errors": []', `the window reports ${errors}`);
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? e.message : String(e)}`);
} finally {
  win?.close();
  core.stop();
  await sleep(500);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
note(failed === 0 ? "all passed" : `${failed} failed`);
writeFileSync(join(out, `${look}-checks.txt`), `${log.join("\n")}\n`);
process.exit(failed === 0 ? 0 : 1);
