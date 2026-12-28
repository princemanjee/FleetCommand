// `fleetctl window check --bad-days` (task P30.SS2.SH1.T4): plays the days of src/window-check-bad.ts in the hidden
// window of the throwaway fleet that dev/window-check.ts built, and writes report.html. Only the made-up fleet is
// touched; every program started here is ended here, also when a day fails.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { newInboxTracker } from "../src/inbox.ts";
import { inboxDeliverPass } from "../src/watcher.ts";
import type { Capture, PageSpec, Part } from "../src/window-check.ts";
import {
  type BadCell,
  type BadRow,
  badVerdict,
  cutDraws,
  idleScreen,
  judgeBad,
  newNothing,
  PLAYS,
  type PlayId,
  renderBadReport,
  settled,
} from "../src/window-check-bad.ts";
import { findAll, type Step } from "../src/window-check-buttons.ts";

export interface BadDays {
  pages: PageSpec[];
  out: string;
  tree: string;
  /** herdr-app, with the run's environment: runs one of its commands. */
  run: (args: string[]) => { status: number | null; stdout: string };
  /** A picture and the words of the window as it is now. */
  take: (second: number, picture: string) => Promise<Capture>;
  words: () => Promise<Part[]>;
  /** Where the window writes its words; the answer to a press lies beside it. */
  wordsFile: string;
  shared: () => Record<string, unknown>;
  /** How many draws of each part Herdr has stopped so far. */
  cuts: () => Record<string, number>;
  /** Sets how the stand-in store answers. */
  mood: (mood: "normal" | "slow" | "silent") => Promise<void>;
  closeWindow: () => Promise<void>;
  openWindow: () => Promise<void>;
  /** A stand-in agent in a terminal of the first machine's core. */
  agent: (
    name: string,
    labels: Record<string, string>,
    cwd: string,
    script: string,
  ) => void;
  kill: (name: string) => void;
  fleetctl: (args: string[], cwd: string) => { code: number; text: string };
  /** The second project of the made-up fleet, and its spacedock's name. */
  docs: { path: string; name: string };
  fleetHome: string;
  env: Record<string, string | undefined>;
  note: (line: string) => void;
  out_: (line: string) => void;
  clean: (text: string) => string;
  commit: string;
}

/**
 * Seconds after a page was opened at which it is looked at; a page still grey is looked at again until the check's
 * limit for a complete page. The good day, which every other day is held against, is waited for longer: a slow page is
 * the good-day check's finding, not this one's.
 */
const LOOK_AT = 4;
const AT_MOST = 10;
const GOOD_DAY_AT_MOST = 45;
/** A message to an idle agent must arrive within this. */
const ARRIVE_MS = 60_000;
const IDLE_ROW = "message to an idle agent";
const MATE_ROW = "a line to a busy First Mate";

export async function playBadDays(
  b: BadDays,
  days: PlayId[] = PLAYS.map((p) => p.id),
): Promise<number> {
  const rows: BadRow[] = b.pages.map((p) => ({ title: p.title, cells: {} }));
  const base: (Part[] | undefined)[] = [];
  const notes: string[] = [];
  const note = (s: string) => {
    notes.push(s);
    b.note(s);
  };
  const phase = () =>
    (b.shared()["mp.live"] ?? {}) as { phase?: string; quiet?: boolean };
  /** Waits for the window to say something of the store; the pages are only looked at once it has, or after `ms`. */
  const until = async (what: string, ok: () => boolean, ms: number) => {
    const from = Date.now();
    // A hidden window does its waiting work when a picture is asked for, and asks the store on a change of page.
    for (let i = 0; !ok() && Date.now() - from < ms; i++) {
      if (i % 10 === 0)
        b.run(["do", `fleet-view.go:${i % 20 ? "machines" : "decisions"}`]);
      b.run(["shot", join(b.tree, "first-draw.png")]);
      await sleep(1000);
    }
    const s = Math.round((Date.now() - from) / 1000);
    note(
      ok()
        ? `the window ${what} after ${s} s`
        : `the window never ${what} (waited ${s} s); it says ${JSON.stringify(phase())}`,
    );
    return ok();
  };

  /** The page after it was opened: at 4 s, or as soon after as it has drawn, up to `atMost` seconds. */
  const look = async (picture: string, atMost: number): Promise<Capture> => {
    const from = Date.now();
    b.run(["shot", join(b.tree, "first-draw.png")]);
    await sleep(LOOK_AT * 1000);
    for (;;) {
      const second = Math.round((Date.now() - from) / 1000);
      const shot = await b.take(second, picture);
      if (settled(shot.parts) || second >= atMost) return shot;
      await sleep(2000);
    }
  };

  const open = async (spec: PageSpec, picture: string, atMost: number) => {
    for (const c of spec.first ?? []) {
      b.run(["do", c]);
      await sleep(1500);
    }
    b.run(["do", spec.go]);
    const shot = await look(picture, atMost);
    for (const undo of spec.after ?? []) b.run(["do", undo]);
    return shot;
  };

  /**
   * Every page once, before any day: a page remembers its last tab and choice, so only from the second visit on do all
   * the days start from the same window.
   */
  const first: Part[][] = [];
  const warmUp = async () => {
    for (const [i, spec] of b.pages.entries()) {
      first[i] = (
        await open(spec, `first-visit-${spec.id}.png`, GOOD_DAY_AT_MOST)
      ).parts;
      b.out_(`  first visit, page ${i + 1}/${b.pages.length}: ${spec.title}`);
    }
  };

  const walk = async (day: PlayId) => {
    const n = PLAYS.findIndex((p) => p.id === day);
    for (const [i, spec] of b.pages.entries()) {
      const cutsBefore = b.cuts();
      const shot = await open(
        spec,
        `bad-${day}-${spec.id}.png`,
        day === "normal" ? GOOD_DAY_AT_MOST : AT_MOST,
      );
      if (day === "normal") base[i] = shot.parts;
      const before = base[i];
      const findings = before ? judgeBad(day, before, shot.parts) : [];
      findings.push(...cutDraws(cutsBefore, b.cuts(), spec.view));
      // The good day is held against itself above; a "nothing" the first visit did not say is wrong there too.
      if (day === "normal")
        findings.push(...newNothing(first[i] ?? [], shot.parts));
      if (shot.withheld)
        findings.push({ rule: "private", part: "view", text: shot.withheld });
      (rows[i] as BadRow).cells[day] = {
        findings,
        ...(shot.picture ? { picture: shot.picture } : {}),
      };
      b.out_(
        `  ${PLAYS[n]?.name} (${n + 1}/${PLAYS.length}), page ${i + 1}/${b.pages.length}: ${spec.title}${findings.length ? ` RED ${findings[0]?.text}` : ""}`,
      );
    }
  };

  const extra = (title: string, day: PlayId, cell: BadCell) => {
    let row = rows.find((r) => r.title === title);
    if (!row) {
      row = { title, cells: {} };
      rows.push(row);
    }
    row.cells[day] = cell;
  };

  /** Press one control of the window (mods/fleet-view/press.js); what went wrong, or nothing. */
  let tags = 0;
  const press = async (step: Step): Promise<string | undefined> => {
    const found = findAll(await b.words(), step)[0];
    if (!found) return `"${step.name}" is not on the ${step.part}`;
    const tag = `bad${++tags}`;
    const file = join(dirname(b.wordsFile), "window-press.json");
    b.run([
      "do",
      `fleet-view.words:press:${JSON.stringify({ ...step, name: found.name, tag })}`,
    ]);
    for (let i = 0; i < 160; i++) {
      try {
        const a = JSON.parse(readFileSync(file, "utf8")) as {
          tag?: string;
          error?: string;
        };
        if (a.tag === tag) return a.error;
      } catch {
        // not written yet, or half written
      }
      if (i % 40 === 39) b.run(["shot", join(b.tree, "first-draw.png")]);
      await sleep(50);
    }
    return "the window did not answer the press within 8 s";
  };

  /** What the stand-in First Mate reads at its terminal. */
  const mateGot = join(b.tree, "first-mate-got.txt");
  const lineToFirstMate = async () => {
    const line = "Is the delivery date on the order page?";
    b.run(["do", "fleet-view.go:project:sample-shop@overview"]);
    await look("bad-busy-before-line.png", GOOD_DAY_AT_MOST);
    // A hidden window draws only when a picture is asked for: the box must be the First Mate's before it is typed in.
    const drawn = async () => {
      await sleep(1000);
      b.run(["shot", join(b.tree, "first-draw.png")]);
      await sleep(1000);
    };
    let wrong = await press({ part: "chat", name: "mp-chat-to-first-mate" });
    await drawn();
    wrong ??= await press({ part: "chat", name: "field:*", text: line });
    await drawn();
    wrong ??= await press({ part: "chat", name: "mp-chat-send" });
    const sent = Date.now();
    await sleep(3000);
    const there = (c: Capture) =>
      c.parts.some(
        (p) =>
          p.part.split(" ")[0] === "chat" &&
          p.words.some((w) => w.includes(line)),
      );
    const shot = await b.take(3, "bad-busy-first-mate.png");
    if (!wrong && !there(shot)) {
      // It is due at once; how long it really takes is said too.
      let shown = false;
      while (!shown && Date.now() - sent < 30_000) {
        await sleep(3000);
        shown = there(await b.take(30, "bad-busy-first-mate-later.png"));
      }
      wrong = `the line sent is not in the chat 3 s after it was sent; ${shown ? `it showed after ${Math.round((Date.now() - sent) / 1000)} s` : "nor within 30 s"}`;
    }
    // Whether it was lost or only not shown: what the stand-in First Mate's terminal was given.
    const got = existsSync(mateGot) && readFileSync(mateGot, "utf8");
    note(
      `${MATE_ROW}: the First Mate's terminal ${got && got.includes(line) ? "was given the line" : "was not given the line"}`,
    );
    extra(MATE_ROW, "busy", {
      findings: wrong ? [{ rule: "line", part: "chat", text: wrong }] : [],
      ...(shot.picture ? { picture: shot.picture } : {}),
    });
  };

  /** Two agents at their prompts, one with a grey suggested line; each is sent a line by the real inbox and watcher step. */
  const idleAgents = async () => {
    const cases = [
      { id: "empty", what: "an empty prompt", grey: "" },
      {
        id: "grey",
        what: "a grey suggested line",
        grey: "run the tests once more",
      },
    ].map((c) => {
      const got = join(b.tree, `idle-${c.id}.txt`);
      const made = b.fleetctl(
        ["task", "add", "--adhoc", "--desc", `Wait for orders (${c.id})`],
        b.docs.path,
      );
      const task = /P[\w.]*T\d+/.exec(made.text)?.[0];
      if (made.code !== 0 || !task)
        throw new Error(`no Task for the idle agent: ${made.text}`);
      const state = "\x1b]7501;state=idle\x07";
      b.agent(
        `cmd-idle-${c.id}`,
        {
          "fleet.class": "claude-code",
          "fleet.task": task,
          "fleet.spacedock": b.docs.name,
          "fleet.role": "commander",
        },
        b.docs.path,
        `import { appendFileSync } from "node:fs";
process.stdout.write(${JSON.stringify(`\x1b[H\x1b[2J${idleScreen(c.grey)}${state}`)});
setInterval(() => process.stdout.write(${JSON.stringify(state)}), 2000);
process.stdin.on("data", (d) => appendFileSync(${JSON.stringify(got)}, d));
`,
      );
      return { ...c, got, task, line: `Please check the ${c.id} manual page.` };
    });
    await sleep(5000);
    const sent = Date.now();
    for (const c of cases) {
      const r = b.fleetctl(["inbox", "send", c.task, c.line], b.docs.path);
      if (r.code !== 0) throw new Error(`inbox send: ${r.text}`);
    }
    const tracker = newInboxTracker();
    const arrived = new Map<string, number>();
    const has = (c: (typeof cases)[number]) =>
      existsSync(c.got) && readFileSync(c.got, "utf8").includes(c.line);
    let pass = 0;
    while (arrived.size < cases.length && Date.now() - sent < ARRIVE_MS) {
      // The watcher's own step, every 5 s as the watcher takes it.
      if (Date.now() - pass >= 5000) {
        pass = Date.now();
        await inboxDeliverPass(
          {
            fleetHome: b.fleetHome,
            connect: { env: b.env },
            log: (l) => note(`watcher: ${l}`),
          },
          tracker,
        );
      }
      for (const c of cases)
        if (!arrived.has(c.id) && has(c))
          arrived.set(c.id, Math.round((Date.now() - sent) / 1000));
      await sleep(500);
    }
    const findings = cases.flatMap((c) => {
      const at = arrived.get(c.id);
      note(
        `${IDLE_ROW} with ${c.what}: ${at === undefined ? "did not arrive within 60 s" : `arrived after ${at} s`}`,
      );
      return at === undefined
        ? [
            {
              rule: "late",
              part: "agent",
              text: `with ${c.what} the message did not arrive within 60 s`,
            },
          ]
        : [];
    });
    extra(IDLE_ROW, "normal", { findings });
    for (const c of cases) b.kill(`cmd-idle-${c.id}`);
  };

  const loaded = async () => {
    const spinners: ChildProcess[] = [];
    const chatty = [1, 2, 3].map((i) => `cmd-load-${i}`);
    try {
      for (const name of chatty)
        b.agent(
          name,
          { "fleet.spacedock": b.docs.name },
          b.docs.path,
          `let n = 0; setInterval(() => console.log("step " + ++n + ": " + "x".repeat(200)), 20); setTimeout(() => process.exit(0), 900000);`,
        );
      // Half a core each, and each ends by itself should this run be killed.
      for (let i = 0; i < 2; i++)
        spinners.push(
          spawn(
            process.execPath,
            [
              "-e",
              "const end = Date.now() + 900000; setInterval(() => { const t = Date.now() + 50; while (Date.now() < t); if (Date.now() > end) process.exit(0); }, 100);",
            ],
            { stdio: "ignore", windowsHide: true },
          ),
        );
      await walk("load");
    } finally {
      for (const s of spinners) s.kill();
      for (const name of chatty) b.kill(name);
    }
  };

  mkdirSync(b.out, { recursive: true });
  let failed: string | undefined;
  try {
    // The good day is walked first whatever was asked: every other day is held against it.
    await warmUp();
    await walk("normal");
    if (days.includes("slow")) {
      await b.mood("slow");
      await sleep(20_000);
      await walk("slow");
      await b.mood("normal");
    }
    const down = () => phase().phase === "down" || Boolean(phase().quiet);
    const live = () => phase().phase === "live" && !phase().quiet;
    if (days.includes("silent") || days.includes("back")) {
      await b.mood("silent");
      await until("said the store does not answer", down, 180_000);
      if (days.includes("silent")) await walk("silent");
      await b.mood("normal");
      await until("was live again", live, 180_000);
      if (days.includes("back")) await walk("back");
    }
    if (days.includes("restart")) {
      await b.closeWindow();
      await b.openWindow();
      await until("was live after a restart", live, 60_000);
      await walk("restart");
    }
    if (days.includes("restart-silent")) {
      await b.mood("silent");
      await b.closeWindow();
      await b.openWindow();
      await until("said the store does not answer", down, 180_000);
      await walk("restart-silent");
      await b.mood("normal");
      await until("was live again", live, 180_000);
    }
    if (days.includes("load")) await loaded();
    if (days.includes("busy")) {
      b.agent(
        "first-mate",
        { "fleet.role": "first-mate", "fleet.class": "claude-code" },
        b.docs.path,
        `import { appendFileSync } from "node:fs";
const s = "\\x1b]7501;state=working\\x07"; let n = 0; setInterval(() => { process.stdout.write(s); console.log("working on step " + ++n); }, 200);
process.stdin.on("data", (d) => appendFileSync(${JSON.stringify(mateGot)}, d));`,
      );
      await sleep(5000);
      await walk("busy");
      await lineToFirstMate();
      b.kill("first-mate");
    }
    await idleAgents();
  } catch (e) {
    failed = e instanceof Error ? (e.stack ?? e.message) : String(e);
    note(`the bad days stopped: ${failed}`);
    extra("the run itself", "normal", {
      findings: [
        { rule: "run", part: "run", text: failed.split("\n")[0] ?? "" },
      ],
    });
  }
  const report = { rows, commit: b.commit, notes };
  writeFileSync(join(b.out, "report.html"), b.clean(renderBadReport(report)));
  writeFileSync(
    join(b.out, "report.json"),
    b.clean(JSON.stringify(report, null, 1)),
  );
  const red = rows.filter((r) => badVerdict(r) === "red");
  for (const r of rows)
    b.out_(
      `${badVerdict(r) === "red" ? "RED  " : "GREEN"} ${r.title}${Object.entries(
        r.cells,
      )
        .filter(([, c]) => c.findings.length)
        .map(([d, c]) => `; ${d}: ${c.findings[0]?.text}`)
        .join("")}`,
    );
  b.out_(`${red.length} of ${rows.length} rows are red`);
  return red.length || failed ? 1 : 0;
}
