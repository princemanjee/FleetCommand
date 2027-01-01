// Task P30.SS2.SH5.T7: the team chat is told what is going on, by code from the records: a fix starts, lands, fails the
// check or is stuck for 2 hours, a stage ends, and one summary each evening. Never twice, never program output.
// A throwaway fleet home and repository, and a clock that is given.
//   bun test --timeout 120000 test/p30-sh5-t7-news.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { commission } from "../src/commission.ts";
import {
  readFleetSettings,
  readSpacedockRegistry,
  thisSector,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import { cleanWords, createNewsRuntime, newsPass } from "../src/fleet-news.ts";
import { holdTask } from "../src/hold.ts";
import { LAND_DIR, LAND_QUEUE_FILE } from "../src/land.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { SAY_KIND } from "../src/mailbox.ts";
import { acceptItem, addItem, setItem } from "../src/plan-store.ts";
import { runWatcher } from "../src/watcher.ts";
import { checkBranch } from "./window-check-run.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-news-")));
const savedHome = process.env.FLEET_HOME;
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const MIN = 60_000;
let n = 0;

async function fleet() {
  const root = join(base, `f${n++}`);
  const home = join(root, "home");
  const appHome = join(root, "app");
  mkdirSync(appHome, { recursive: true });
  const repo = join(root, "shop");
  mkdirSync(home, { recursive: true });
  mkdirSync(repo);
  for (const args of [
    ["init", "-q", "-b", "main"],
    [
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "i",
    ],
  ])
    spawnSync("git", args, { cwd: repo });
  process.env.FLEET_HOME = home;
  commission(repo, { fleetHome: home });
  writeFileSync(
    join(repo, ".fleet", "ledger", "plan.json"),
    JSON.stringify({
      title: "Shop",
      project: "shop",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [],
    }),
  );
  await addItem(repo, { level: "epic", id: "P1", title: "P" });
  await addItem(repo, {
    level: "feature",
    id: "SS1",
    parent: "P1",
    title: "S",
  });
  await addItem(repo, {
    level: "sprint",
    id: "SH1",
    parent: "SS1",
    title: "Stage 1: the basics",
  });
  await addItem(repo, {
    level: "sprint",
    id: "SH2",
    parent: "SS1",
    title: "Stage 2: the pages",
  });
  const add = (id: string, sprint: string, title: string, desc = "") =>
    addItem(repo, { level: "task", id, parent: sprint, title, desc });
  await add(
    "T1",
    "SH1",
    "W1: Lines are kept",
    "Try it: 1. Open the chat. *You should see* your line. 2. Reload.",
  );
  await add("T2", "SH2", "The menu opens");
  // A clock that is given: noon, local time, on the day after the records are made.
  const day = new Date();
  day.setDate(day.getDate() + 1);
  day.setHours(12, 0, 0, 0);
  const noon = day.getTime();
  let rt = createNewsRuntime();
  const f = {
    home,
    appHome,
    repo,
    noon,
    restart: () => {
      rt = createNewsRuntime();
    },
    /** One look at `at` milliseconds. */
    look: (at: number = Date.now()) =>
      newsPass(rt, { fleetHome: home, now: at, appHome }),
    ledger: (kind: string, data: Record<string, unknown>) =>
      appendEvent(repo, { kind, data }),
    chat: () =>
      readLedger(ledgerPath(repo))
        .records.filter((r) => r.kind === SAY_KIND)
        .map((r) => String(r.data?.text)),
  };
  return f;
}

async function finish(repo: string, id: string) {
  await acceptItem(repo, id, "good");
  await setItem(repo, id, { status: "done" });
}

/** The first look marks the start; what is written after it is news. */
async function started() {
  const f = await fleet();
  await f.look(Date.now() - MIN);
  return f;
}

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** The Task's branch changes `file`; the check's stand-in may run on it; then it is merged as a landing merges. */
async function land(
  f: Awaited<ReturnType<typeof fleet>>,
  task: string,
  file: string,
  check?: { noPicture?: string[] },
) {
  const branch = `fleet/cmd/${task}`;
  git(f.repo, "checkout", "-q", "-b", branch);
  mkdirSync(dirname(join(f.repo, file)), { recursive: true });
  writeFileSync(join(f.repo, file), "changed\n");
  git(f.repo, "add", file);
  git(f.repo, "commit", "-q", "-m", task);
  git(f.repo, "checkout", "-q", "main");
  if (check !== undefined) await checkBranch(f.repo, check, branch);
  const from = git(f.repo, "rev-parse", "HEAD");
  git(f.repo, "merge", "-q", "--no-ff", "-m", `Merge ${branch}`, branch);
  const to = git(f.repo, "rev-parse", "HEAD");
  await f.ledger("ship.merge", { task, branch, from, to });
  await f.ledger("land.landed", { task });
}

describe("the line names the page and shows the check's picture", () => {
  test("a fix of one page that landed carries the page's picture", async () => {
    const f = await started();
    await land(f, "T2", "mods/fleet-view/chat.js", {});
    await f.look();
    f.restart();
    await f.look();
    expect(f.chat().length).toBe(1);
    const [words, picture] = (f.chat()[0] as string).split(" [attached] ");
    expect(words).toBe("Landed: The menu opens, on the Team chat page.");
    const at = /^chat-10s\.png \(\d+ B\): (.+)$/.exec(picture ?? "")?.[1];
    expect(readFileSync(at as string, "utf8")).toBe("picture of chat");
    const thumbs = join(f.appHome, "chat-thumbs");
    expect(readdirSync(thumbs).length).toBe(1);
  });

  test("no picture when the check's result has none", async () => {
    const f = await started();
    await land(f, "T2", "mods/fleet-view/chat.js", { noPicture: ["chat"] });
    await f.look();
    expect(f.chat()).toEqual([
      "Landed: The menu opens, on the Team chat page.",
    ]);
  });

  test("a fix that changes no page has no picture and no page", async () => {
    const f = await started();
    await land(f, "T2", "docs/notes.md");
    await f.look();
    expect(f.chat()).toEqual(["Landed: The menu opens."]);
  });

  test("a start and a failed check name the page", async () => {
    const f = await started();
    await setItem(f.repo, "T2", {
      desc: "Files: mods/fleet-view/bugsview.js, test/x.test.ts",
    });
    await f.ledger("ship.dispatch", { task: "T2", machine: "macos" });
    await f.ledger("land.catchup", { task: "T2", why: "the check failed" });
    await f.look();
    expect(f.chat()).toEqual([
      "Started: The menu opens, on the Bugs page. The Mac is working on it.",
      "The menu opens failed its check on the Bugs page. An agent is fixing it, then it is checked again.",
    ]);
  });

  test("a file many pages share means every page", async () => {
    const f = await started();
    await setItem(f.repo, "T2", { desc: "Files: mods/fleet-view/theme.js" });
    await f.ledger("land.catchup", { task: "T2", why: "the check failed" });
    await f.look();
    expect(f.chat()[0]).toStartWith(
      "The menu opens failed its check on every page.",
    );
  });
});

describe("the team chat is told", () => {
  test("a fix that starts and lands, once each, over restarts", async () => {
    const f = await started();
    await f.ledger("ship.dispatch", { task: "T1", machine: "macos" });
    await f.look();
    f.restart();
    await f.look();
    await f.ledger("land.landed", { task: "T1" });
    await f.look();
    f.restart();
    await f.look();
    expect(f.chat()).toEqual([
      "Started: Lines are kept. The Mac is working on it.",
      "Landed: Lines are kept. To try it: Open the chat. You should see your line.",
    ]);
  });

  test("a step that starts with a command leaves no colon behind", async () => {
    const f = await started();
    await setItem(f.repo, "T2", {
      desc: "Try it:\n1. `bun run test:targeted test/a.test.ts`: two plans are joined; open `x` , then `y`: look.",
    });
    await f.ledger("land.landed", { task: "T2" });
    await f.look();
    expect(f.chat()).toEqual([
      "Landed: The menu opens. To try it: two plans are joined; open, then: look.",
    ]);
  });

  test("a long line ends at a whole word, with an ellipsis", async () => {
    const f = await started();
    // Title and step are both over their room.
    await setItem(f.repo, "T2", {
      title: "gate ".repeat(30).trim(),
      desc: `Try it: ${"stone ".repeat(33)}`,
    });
    await f.ledger("land.landed", { task: "T2" });
    await f.look();
    const name = `${"gate ".repeat(23)}gate…`;
    expect(f.chat()).toEqual([
      `Landed: ${name}. To try it: ${"stone ".repeat(8)}stone…`,
    ]);
    expect((f.chat()[0] as string).length).toBeLessThanOrEqual(200);
  });

  test("by the watcher itself", async () => {
    const f = await fleet();
    const stop = new AbortController();
    const off = [
      ...["landMs", "verifyMs", "monitorMs", "unblockMs", "servicesMs"],
      ...["clonesMs", "providerMs", "macSecurityMs", "kernelMs", "memoryMs"],
      ...["berthPushMs", "homePullMs", "fleetMainMs", "rosterMs", "presenceMs"],
    ];
    const run = runWatcher({
      ...Object.fromEntries(off.map((k) => [k, null])),
      fleetHome: f.home,
      connect: null,
      pollMs: 50,
      newsMs: 50,
      signal: stop.signal,
    });
    try {
      // The watcher's first look marks the start; what comes after it is news.
      await sleep(500);
      await f.ledger("ship.dispatch", { task: "T2", machine: "macos" });
      for (let i = 0; i < 200 && f.chat().length === 0; i++) await sleep(50);
      expect(f.chat()).toEqual([
        "Started: The menu opens. The Mac is working on it.",
      ]);
    } finally {
      stop.abort();
      await run;
    }
  });

  test("a failed check and a fix that no longer fits, in plain words", async () => {
    const f = await started();
    await f.ledger("land.catchup", {
      task: "T1",
      why: "the check failed: error at /a/b.ts:3",
    });
    await f.ledger("land.stuck", {
      task: "T2",
      step: "push",
      reason: "exit 1: fatal: abc1234def",
    });
    await f.look();
    expect(f.chat()).toEqual([
      "Lines are kept failed its check. An agent is fixing it, then it is checked again.",
      "The menu opens could not be landed. The First Mate has to clear it.",
    ]);
  });

  test("a landing stuck for 2 hours and a decision that waits 2 hours", async () => {
    const f = await started();
    const at = new Date().toISOString();
    mkdirSync(join(f.repo, ".fleet", LAND_DIR), { recursive: true });
    writeFileSync(
      join(f.repo, ".fleet", LAND_DIR, LAND_QUEUE_FILE),
      JSON.stringify({
        entries: [
          {
            task: "T1",
            accepted_at: at,
            state: "stuck",
            steps: [],
            catchups: 0,
            warnings: [],
            updated_at: at,
          },
        ],
      }),
    );
    await holdTask(f.repo, {
      origin: "T2",
      prompt: "Which colour?",
      options: ["Red", "Blue"],
      reasons: "Red reads better.",
    });
    await f.look();
    await f.look(Date.now() + 119 * MIN);
    // Two hours on may be past 20:00, when the evening summary comes too: only the stuck lines are looked at.
    const stuck = () => f.chat().filter((l) => l.startsWith("Stuck"));
    expect(stuck()).toEqual([]);
    await f.look(Date.now() + 121 * MIN);
    f.restart();
    await f.look(Date.now() + 122 * MIN);
    expect(stuck().sort()).toEqual([
      "Stuck for 2 hours: Lines are kept. It could not be landed; the First Mate has to clear it.",
      "Stuck for 2 hours: The menu opens. It needs you: it is on the Decisions page.",
    ]);
  });

  test("a stage that ends, with the faults left and what comes next", async () => {
    const f = await started();
    mkdirSync(join(f.repo, "dev"));
    writeFileSync(
      join(f.repo, "dev", "window-check-known-faults.json"),
      JSON.stringify([{}, {}, {}]),
    );
    await finish(f.repo, "T1");
    await f.look();
    f.restart();
    await f.look();
    expect(f.chat()).toEqual([
      "A stage is finished: Stage 1: the basics. 3 known faults are left. Next: Stage 2: the pages.",
    ]);
  });

  test("one summary each evening at 20:00, not before", async () => {
    const f = await started();
    await setItem(f.repo, "T2", { status: "doing" });
    await f.look(f.noon + 7 * 60 * MIN);
    expect(f.chat()).toEqual([]);
    await f.look(f.noon + 8 * 60 * MIN);
    f.restart();
    await f.look(f.noon + 9 * 60 * MIN);
    expect(f.chat()).toEqual(["Today: 0 landed, 1 being worked on, 0 stuck."]);
  });

  test("the summary counts a fix held at the landing as stuck, not as worked on", async () => {
    const f = await started();
    await setItem(f.repo, "T2", { status: "doing" });
    const at = new Date().toISOString();
    mkdirSync(join(f.repo, ".fleet", LAND_DIR), { recursive: true });
    writeFileSync(
      join(f.repo, ".fleet", LAND_DIR, LAND_QUEUE_FILE),
      JSON.stringify({
        entries: [
          {
            task: "T2",
            accepted_at: at,
            state: "stuck",
            steps: [],
            catchups: 0,
            warnings: [],
            updated_at: at,
          },
        ],
      }),
    );
    await f.look(f.noon + 8 * 60 * MIN);
    expect(f.chat()).toContain("Today: 0 landed, 0 being worked on, 1 stuck.");
  });

  test("nothing about the past on a first start", async () => {
    const f = await fleet();
    await f.ledger("ship.dispatch", { task: "T1", machine: "macos" });
    await f.ledger("land.landed", { task: "T1" });
    await finish(f.repo, "T1");
    await f.look(Date.now() + 1000);
    await f.look(Date.now() + 2000);
    expect(f.chat()).toEqual([]);
  });

  test("nothing while it is turned off, and nothing of that time afterwards", async () => {
    const f = await started();
    const settings = () =>
      readFleetSettings(f.home) as NonNullable<
        ReturnType<typeof readFleetSettings>
      >;
    writeFleetSettings(f.home, { ...settings(), team_news: "off" });
    await f.ledger("ship.dispatch", { task: "T1", machine: "macos" });
    await f.look();
    expect(readFleetSettings(f.home)?.team_news).toBe("off");
    writeFleetSettings(f.home, { ...settings(), team_news: "on" });
    await f.look();
    expect(f.chat()).toEqual([]);
  });

  test("a machine that is not the plan home tells no event of the plan", async () => {
    const f = await started();
    const s = readFleetSettings(f.home) as NonNullable<
      ReturnType<typeof readFleetSettings>
    >;
    const other =
      thisSector({ fleetHome: f.home }) === "windows" ? "macos" : "windows";
    writeFleetSettings(f.home, { ...s, plan_home_sector: other });
    await finish(f.repo, "T1");
    await f.look(f.noon + 9 * 60 * MIN);
    expect(f.chat()).toEqual([]);
    expect(readSpacedockRegistry(f.home).length).toBe(1);
  });

  test("a line holds no path, commit id, quote or title of the owner, and is short", () => {
    expect(
      cleanWords(
        'W3: Fix src/a/b.ts at 9f3c2ab1 for the Fleet Admiral: "do it now" `rm -rf`',
      ),
    ).toBe("Fix at for the owner:");
    expect(cleanWords("x".repeat(400)).length).toBeLessThanOrEqual(120);
  });

  test("a title with @name wakes nobody: the @ is taken off", () => {
    expect(cleanWords("Ask @first-mate and @all about the menu")).toBe(
      "Ask first-mate and all about the menu",
    );
  });
});
