// Task P30.SS2.SH5.T19: no automatic message to an agent whose last step the safety check refused, or that waits at a
// permission prompt. Made-up screen lines only, against a scripted core and a virtual clock.
// Same command in PowerShell and zsh: bun test test/p30-refused-no-nudge.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { commission } from "../src/commission.ts";
import { LABEL_ROLE, LABEL_SPACEDOCK, LABEL_TASK } from "../src/dispatch.ts";
import { readSpacedockRegistry, thisSector } from "../src/fleet-home.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { ADMIRAL, SAY_KIND } from "../src/mailbox.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { addItem, readPlan, setItem } from "../src/plan-store.ts";
import {
  BLANK_WAKE_MS,
  createSupervisorRuntime,
  flushOwnerNudges,
  IDLE_READY_MS,
  queueOwnerNudge,
  READY_EVERY_MS,
  runSupervisorPass,
} from "../src/supervisor.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";

const PLAT = { platform: process.platform as Platform };
const base = realpathSync(mkdtempSync(joinPath(PLAT, tmpdir(), "fc-ref-")));
const savedHome = process.env.FLEET_HOME;

afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const PROMPT = ["", "──────────────────────", "❯ ", "──────────────────────"];
const screen = (...lines: string[]) => [...lines, ...PROMPT].join("\n");

const IDLE = screen("● Bash(ls)", "  ⎿  README.md", "", "● The list is read.");
const REFUSED = screen(
  "● Bash(rm -rf made-up-folder)",
  "  ⎿  Error: Permission for this action was denied by the Claude Code auto",
  "     mode classifier. Reason: [Destructive or Unwanted Actions].",
  "",
  "● That step was refused, so I stopped.",
);
const REFUSED_SHORT = screen(
  "● Bash(made-up-command)",
  "  ⎿  Denied by auto mode classifier · /feedback if incorrect",
);
const REFUSED_THEN_DONE = screen(
  "● Bash(made-up-command)",
  "  ⎿  Denied by auto mode classifier · /feedback if incorrect",
  "",
  "● Bash(ls)",
  "  ⎿  README.md",
);
const TALKS_OF_REFUSALS = screen(
  "● Bash(ls)",
  "  ⎿  README.md",
  "",
  "● Lines denied by auto mode are now held back.",
);
const ASKING = [
  "● Bash(made-up-command)",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. No",
].join("\n");

let seq = 0;

async function setUp(shown: string | Error) {
  const home = joinPath(PLAT, base, `home-${seq}`);
  const repo = joinPath(PLAT, base, `repo-${seq++}`);
  mkdirSync(repo, { recursive: true });
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["config", "user.email", "t@example.invalid"],
    ["config", "user.name", "t"],
    ["commit", "-q", "--allow-empty", "-m", "init"],
  ])
    expect(spawnSync("git", args, { cwd: repo }).status).toBe(0);
  writeFileSync(joinPath(PLAT, repo, "README.md"), "ok\n");
  process.env.FLEET_HOME = home;
  await commission(repo, { fleetHome: home });
  writeFileSync(
    joinPath(PLAT, repo, ".fleet", "ledger", "plan.json"),
    JSON.stringify({
      title: "made up",
      project: "made-up",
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
  await addItem(repo, { level: "epic", title: "E", id: "P1" });
  await addItem(repo, {
    level: "feature",
    title: "F",
    id: "SS1",
    parent: "P1",
  });
  await addItem(repo, {
    level: "sprint",
    title: "S",
    id: "SH1",
    parent: "SS1",
  });
  await addItem(repo, {
    level: "task",
    title: "Build engine",
    id: "T1",
    parent: "SH1",
  });
  await setItem(repo, "T1", { status: "todo" });
  const dock = readSpacedockRegistry(home)[0]?.name as string;
  const terminal = {
    address: "t1",
    argv: ["claude"],
    cwd: repo,
    created: 1_000,
    state: "running",
    status: { state: "idle" },
    labels: { [LABEL_SPACEDOCK]: dock, [LABEL_TASK]: "T1" },
    sector: thisSector({ fleetHome: home }),
  } as unknown as Terminal;
  const sent: string[] = [];
  const core = { shown };
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: test double for HcClient
    call: (async (method: string, params: any) => {
      if (method === "terminal.list")
        return { terminals: [terminal], hidden_finished: 0, machines: [] };
      if (method === "terminal.read") {
        if (core.shown instanceof Error) throw core.shown;
        return { complete: true, how: "screen", text: core.shown };
      }
      if (method === "terminal.send") sent.push(params.text);
      return {};
    }) as never,
  };
  const rt = createSupervisorRuntime();
  const pass = (now: number) =>
    runSupervisorPass(client, rt, { fleetHome: home, now });
  /** The first look, then three more, each long enough after the last to nudge. */
  const looks = async () => {
    const actions = await pass(1_000);
    for (let i = 0; i < 3; i++)
      actions.push(
        ...(await pass(1_000 + IDLE_READY_MS + i * (READY_EVERY_MS + 1_000))),
      );
    return actions;
  };
  const asked = () =>
    (readPlan(repo)?.items ?? []).filter((i) => i.hold !== undefined);
  return {
    home,
    repo,
    dock,
    client,
    rt,
    sent,
    core,
    looks,
    pass,
    asked,
    terminal,
  };
}

describe("an idle agent", () => {
  for (const [why, shown] of [
    ["only idle", IDLE],
    ["refused before its last step", REFUSED_THEN_DONE],
    ["only writing about refusals", TALKS_OF_REFUSALS],
  ] as const)
    test(`${why}: still gets its message`, async () => {
      const s = await setUp(shown);
      await s.looks();
      expect(s.sent).toHaveLength(1);
      expect(s.sent[0]).toContain("Continue working");
      expect(s.asked()).toHaveLength(0);
    });
});

describe("an agent that must not be typed to", () => {
  for (const [why, shown, words] of [
    ["its last step was refused", REFUSED, "refused"],
    ["the short refusal line", REFUSED_SHORT, "refused"],
    ["a permission prompt waits", ASKING, "permission prompt"],
  ] as const)
    test(`${why}: no message, asked of the owner once`, async () => {
      const s = await setUp(shown);
      const actions = await s.looks();
      expect(s.sent).toEqual([]);
      expect(s.asked()).toHaveLength(1);
      expect(s.asked()[0]?.hold?.prompt).toContain(words);
      expect(s.asked()[0]?.hold?.prompt).toContain("T1");
      expect(actions.filter((a) => a.kind === "held_back")).toHaveLength(1);

      // A watcher that starts again asks nothing more.
      await runSupervisorPass(s.client, createSupervisorRuntime(), {
        fleetHome: s.home,
        now: 10_000_000,
      });
      expect(s.sent).toEqual([]);
      expect(s.asked()).toHaveLength(1);
    });

  for (const [why, shown] of [
    ["the read fails", new Error("made-up: no screen")],
    ["the screen is blank", ""],
  ] as const)
    test(`${why}: no message and nothing asked`, async () => {
      const s = await setUp(shown);
      await s.looks();
      expect(s.sent).toEqual([]);
      expect(s.asked()).toHaveLength(0);
    });
});

describe("a lead and an unreadable screen", () => {
  const says = (repo: string) =>
    readLedger(ledgerPath(repo)).records.filter(
      (r) => r.kind === SAY_KIND && r.data?.to === ADMIRAL,
    );

  test("a First Mate at a prompt with no Task: one chat line to the owner", async () => {
    const s = await setUp(ASKING);
    s.terminal.labels = { [LABEL_ROLE]: "first-mate" };
    await s.looks();
    expect(s.sent).toEqual([]);
    expect(says(s.repo)).toHaveLength(1);
    expect(says(s.repo)[0]?.data?.text).toContain("permission prompt");
  });

  test("a refused First Mate without a Task: the chat line only, no Task it last worked on is blocked", async () => {
    const s = await setUp(REFUSED);
    s.terminal.labels = { [LABEL_ROLE]: "first-mate" };
    await appendEvent(s.repo, {
      kind: "made.up",
      actor: "first-mate",
      data: { task: "T1" },
    });
    await s.looks();
    expect(s.asked()).toHaveLength(0);
    expect(says(s.repo)).toHaveLength(1);
  });

  test("a second permission prompt with the same question is told too", async () => {
    const prompt = (command: string) =>
      [" Bash command", `   ${command}`, "", ASKING].join("\n");
    const s = await setUp(prompt("made-up-one"));
    await s.pass(1_000);
    s.core.shown = prompt("made-up-two");
    await s.pass(40_000);
    await s.pass(80_000);
    expect(s.asked()).toHaveLength(2);
  });

  test("blank for over 10 minutes: one wake to the First Mate", async () => {
    const s = await setUp("");
    const wakes = () => listPending(wakeQueuePaths(s.home));
    await s.pass(1_000);
    await s.pass(1_000 + BLANK_WAKE_MS);
    expect(wakes()).toHaveLength(0);
    await s.pass(2_000 + BLANK_WAKE_MS);
    await s.pass(3_000 + 2 * BLANK_WAKE_MS);
    expect(wakes()).toHaveLength(1);
  });
});

const UPDATE = {
  task: "T1",
  agent: "T1",
  text: "leave that folder",
  ts: 1_000,
};

describe("the owner's own task update", () => {
  const flush = (s: Awaited<ReturnType<typeof setUp>>, now: number) =>
    flushOwnerNudges(s.client, s.rt, { fleetHome: s.home, now });

  test("reaches a refused agent: it is the owner's word", async () => {
    const s = await setUp(REFUSED);
    await queueOwnerNudge(s.repo, UPDATE);
    await flush(s, 100_000);
    expect(s.sent).toEqual(["Task update from admiral: leave that folder"]);
  });

  test("waits while a permission prompt is open, and is sent after", async () => {
    const s = await setUp(ASKING);
    await queueOwnerNudge(s.repo, UPDATE);
    await flush(s, 100_000);
    expect(s.sent).toEqual([]);
    s.core.shown = IDLE;
    await flush(s, 200_000);
    expect(s.sent).toEqual(["Task update from admiral: leave that folder"]);
  });
});
