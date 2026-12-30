// Task P28.SS5.SH1.T1: a question goes up one level at a time. Every repository, fleet home and terminal here is made up.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { admiralLabels } from "../src/admiral.ts";
import { BEARINGS_SCHEMA } from "../src/bearings.ts";
import { captainLabels } from "../src/captain.ts";
import { needsNow } from "../src/change-check.ts";
import { commission } from "../src/commission.ts";
import {
  autoApproveSkip,
  DECISIONS_DIR,
  type DecisionRecord,
  recordOf,
  syncDecisions,
} from "../src/decision-files.ts";
import { fallbackOptions } from "../src/decision-options.ts";
import type { HcClient } from "../src/herdr/client.ts";
import type { MachineView, Terminal } from "../src/herdr/types.ts";
import {
  answeredHolds,
  holdTask,
  openHolds,
  passUp,
  runAnswerCommand,
  runHoldCommand,
} from "../src/hold.ts";
import { categoryFor, type HoldLevel } from "../src/hold-levels.ts";
import { appendEvent } from "../src/ledger.ts";
import { mergePlans } from "../src/plan-merge.ts";
import {
  type Hold,
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
} from "../src/plan-store.ts";
import { pickDecision } from "../src/private-share.ts";
import {
  heldByLevels,
  MATE_GONE_MS,
  questionPass,
  questionTick,
} from "../src/question-wakes.ts";
import { report } from "../src/report.ts";
import { readShipsLog } from "../src/ships-log.ts";
import {
  deliverStanding,
  standingQueuePaths,
} from "../src/standing-orchestrators.ts";
import { readStatus, renderStatus } from "../src/status.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-levels-")));
// What a real idle agent shows: its empty prompt.
const IDLE_SCREEN = "──────────────────────\n❯ \n──────────────────────";
afterAll(() => rmSync(base, { recursive: true, force: true }));

const SHIP = "P1.SS1.SH1";
const T1 = `${SHIP}.T1`;
const TG = `${T1}.TG1`;
const D1 = `${T1}.D1`;

function plan(): Plan {
  const at = (id: string, level: string, parent: string | null) => ({
    id,
    level,
    parent,
    title: `${id} title`,
    status: "doing",
    desc: "",
  });
  return {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      at("P1", "epic", null),
      at("P1.SS1", "feature", "P1"),
      at(SHIP, "sprint", "P1.SS1"),
      { ...at(T1, "task", SHIP), ref: 1, after: [], priority: "normal" },
      at(TG, "item", T1),
    ],
  } as Plan;
}

let n = 0;
function setup() {
  n++;
  const name = `proj${n}`;
  const root = join(base, name);
  const fleetHome = join(base, `home${n}`);
  mkdirSync(root);
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  writeFileSync(join(root, "README.md"), "x\n");
  git("add", "README.md");
  git("commit", "-q", "-m", "start");
  commission(root, { fleetHome });
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(root), JSON.stringify(plan()));
  const berth = join(root, ".fleet", "spacedock", `cmd-${T1}`);
  git("worktree", "add", "-q", "-b", `fleet/cmd/${T1}`, berth);

  const io = (labels?: Record<string, string>, cwd = root) => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      o: {
        out: (l: string) => out.push(l),
        err: (l: string) => err.push(l),
        cwd,
        env: labels === undefined ? {} : { HC_TERMINAL_ID: "t9" },
        callerLabels: async () => labels,
      },
      text: () => [...out, ...err].join("\n"),
    };
  };
  const captain = captainLabels({ ship: SHIP, spacedock: name });
  return {
    name,
    root,
    fleetHome,
    berth,
    captain,
    ask: (
      line = "Files or a database?",
      more: { category?: string; labels?: Record<string, string> } = {},
    ) =>
      report(
        {
          state: "needs-decision",
          line,
          key: "store",
          options: [
            { text: "Files", recommended: true, reason: "Simple" },
            { text: "Database", recommended: false, reason: "Queryable" },
          ],
          ...(more.category === undefined ? {} : { category: more.category }),
        },
        {
          cwd: berth,
          push: false,
          transcripts: null,
          mirrorDir: null,
          pane: null,
          callerLabels: async () => more.labels,
        },
      ),
    /** The hold as the plan has it. */
    hold: (id = D1) =>
      readPlan(root)?.items.find((i) => i.id === id)?.hold as Hold,
    up: async (why: string, labels?: Record<string, string>) => {
      const c = io(labels);
      const code = await runHoldCommand(["up", D1, why], c.o);
      return { code, text: c.text() };
    },
    answer: async (args: string[], labels?: Record<string, string>) => {
      const c = io(labels);
      const code = await runAnswerCommand([D1, "--option", "1", ...args], c.o);
      return { code, text: c.text() };
    },
    pass: (terminals: Terminal[] = [], now = Date.now()) =>
      questionPass({
        fleetHome,
        spacedocks: [{ name, path: root }],
        terminals,
        machines: [] as MachineView[],
        now: () => now,
      }),
    mate: () => listPending(wakeQueuePaths(fleetHome)).map((e) => e.line),
    others: () => listPending(standingQueuePaths(fleetHome)).map((e) => e.line),
  };
}

const live = (address: string, labels: Record<string, string>): Terminal =>
  ({
    address,
    state: "live",
    labels,
    status: { state: "idle", app: "claude-code" },
  }) as unknown as Terminal;
const MATE = live("m1", { "fleet.role": "first-mate" });

/** Passes the question up until `level` holds it. */
async function upTo(f: ReturnType<typeof setup>, level: HoldLevel) {
  while (f.hold().with !== level)
    expect((await f.up("not mine to answer")).code).toBe(0);
}

describe("who holds a question", () => {
  test("a Commander's goes to its Captain", async () => {
    const f = setup();
    expect((await f.ask()).held).toEqual([D1]);
    expect(f.hold()).toMatchObject({
      with: "captain",
      holder: SHIP,
      category: "routine",
    });
  });

  test("a Fighter's goes to its Commander, who answers it from its own copy", async () => {
    const f = setup();
    const labels = {
      "fleet.role": "fighter",
      "fleet.target": TG,
      "fleet.spacedock": f.name,
    };
    await f.ask(undefined, { labels });
    expect(f.hold()).toMatchObject({
      with: "commander",
      holder: T1,
      asker: TG,
    });
    const r = await f.answer([], {
      "fleet.role": "commander",
      "fleet.task": T1,
      "fleet.spacedock": f.name,
    });
    expect(r.text).toContain(`answered ${D1}: Files`);
    expect(r.code).toBe(0);
  });

  test("a decision held by hand names no level and waits for the owner, as before", async () => {
    const f = setup();
    await holdTask(f.root, {
      origin: T1,
      prompt: "Which one?",
      options: ["A", "B"],
      reasons: "r",
    });
    expect(openHolds(f.root)[0]?.with).toBeUndefined();
    expect(readStatus(f.root).waiting).toHaveLength(1);
    expect((await f.up("x")).text).toContain("waits for the owner already");
    // The First Mate records what the owner said, as it does today.
    const r = await f.answer([], { "fleet.role": "first-mate" });
    expect(r.code).toBe(0);
    expect(f.hold().answer?.by).toBe("first-mate");
  });

  test("the category is the one named, else one of the owner's that the words show", () => {
    const of = (q: string, given?: "routine" | "taste") =>
      categoryFor(given, q);
    expect(of("Files or a database?")).toBe("routine");
    expect(of("Files or a database?", "taste")).toBe("taste");
    expect(of("Buy the font licence?", "routine")).toBe("money");
    expect(of("The plan costs $20 a month. Go on?")).toBe("money");
    expect(of("Submit the job application now?")).toBe("application");
    expect(of("Delete the old branches?")).toBe("destructive");
    expect(of("This is out of scope. Do it?")).toBe("outside");
    expect(of("Which column shows the price?")).toBe("routine");
    expect(of("Drop the retry, or keep it?")).toBe("routine");
  });

  test("an unknown category is refused, and so is one on another report", async () => {
    const f = setup();
    await expect(f.ask("q?", { category: "cash" })).rejects.toThrow("money");
    await expect(
      report(
        { state: "working", line: "x", category: "money" },
        { cwd: f.berth, push: false, transcripts: null, mirrorDir: null },
      ),
    ).rejects.toThrow("only with a needs-decision");
  });
});

describe("hold up", () => {
  test("goes one level at a time to the owner, past the machine agent and the Director", async () => {
    const f = setup();
    await f.ask();
    const seen: string[] = [];
    for (const why of ["outside my Ship", "b", "c", "d"]) {
      const r = await f.up(why);
      expect(r.code).toBe(0);
      seen.push(`${f.hold().with} ${f.hold().holder}`);
    }
    expect(seen).toEqual([
      "commodore P1.SS1",
      "admiral P1",
      "orchestrator undefined",
      "owner undefined",
    ]);
    expect(f.hold().path?.map((p) => [p.from, p.to, p.why])).toEqual([
      ["captain", "commodore", "outside my Ship"],
      ["commodore", "admiral", "b"],
      ["admiral", "orchestrator", "c"],
      ["orchestrator", "owner", "d"],
    ]);
    expect((await f.up("e")).code).toBe(1);
  });

  test("the Ship's Log records who passed it, to whom and why", async () => {
    const f = setup();
    await f.ask();
    await f.up("outside my Ship");
    const line = readShipsLog(f.root).entries.find(
      (e) => e.state === "passed up",
    );
    expect(line).toMatchObject({
      from: `captain-${SHIP}`,
      to: "commodore-P1.SS1",
    });
    expect(line?.text).toContain("outside my Ship");
  });

  test("an agent passes up only what it holds itself", async () => {
    const f = setup();
    await f.ask();
    const admiral = admiralLabels({ planet: "P1", spacedock: f.name });
    const other = captainLabels({ ship: "P1.SS1.SH2", spacedock: f.name });
    for (const labels of [admiral, other])
      expect((await f.up("x", labels)).text).toContain(
        `held by the Captain of ${SHIP}`,
      );
    expect((await f.up("x", f.captain)).code).toBe(0);
    expect(f.hold().with).toBe("commodore");
    expect((await f.up("again", f.captain)).code).toBe(1);
  });

  test("it needs a reason", async () => {
    const f = setup();
    await f.ask();
    expect((await f.up(" ")).code).toBe(1);
    expect(f.hold().with).toBe("captain");
  });
});

describe("who answers", () => {
  test("the Captain answers its own, and the answer names it and reaches the Task", async () => {
    const f = setup();
    await f.ask();
    const r = await f.answer(["--by", "captain"], f.captain);
    expect(r.code).toBe(0);
    expect(r.text).toContain(`sent to ${T1}`);
    expect(answeredHolds(f.root)[0]).toMatchObject({
      by: "first-mate",
      with: "captain",
      holder: SHIP,
    });
    const decided = renderStatus(readStatus(f.root), new Date()).join("\n");
    expect(decided).toContain(`the Captain of ${SHIP} decided`);
    expect(decided).not.toContain("you decided");
  });

  test("only the level that holds it", async () => {
    const f = setup();
    await f.ask();
    for (const by of ["commodore", "admiral", "first-mate"])
      expect((await f.answer(["--by", by])).text).toContain(
        `held by the Captain of ${SHIP}`,
      );
    expect((await f.answer([])).code).toBe(1);
    await upTo(f, "orchestrator");
    expect((await f.answer(["--by", "captain"])).code).toBe(1);
    expect((await f.answer([], { "fleet.role": "first-mate" })).code).toBe(0);
  });

  test("a money question is refused below the owner at every level, and can be passed up", async () => {
    const f = setup();
    await f.ask("Buy the licence?");
    const r = await f.answer(["--by", "captain"]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("a money question");
    expect(r.text).toContain(`fleetctl hold up ${D1}`);
    await upTo(f, "orchestrator");
    for (const by of [["--by", "orchestrator"], []])
      expect((await f.answer(by)).text).toContain("only the owner answers");
    const hold = ["answer", D1, "--option", "1", "--words", "he said yes"];
    const err: string[] = [];
    const code = await runHoldCommand([...hold, "--owner-words"], {
      out: () => {},
      err: (l) => err.push(l),
      cwd: f.root,
      env: {},
      callerLabels: async () => ({ "fleet.role": "first-mate" }),
    });
    expect(code).toBe(1);
    expect(err.join()).toContain("money");
    await upTo(f, "owner");
    expect((await f.answer(["--by", "first-mate"])).code).toBe(1);
    expect((await f.answer(["--by", "fleet-admiral"])).code).toBe(0);
    expect(f.hold().answer?.by).toBe("fleet-admiral");
  });

  test("no agent and no First Mate answers as the owner; the owner answers whoever holds it", async () => {
    const f = setup();
    await f.ask();
    for (const by of ["owner", "fleet-admiral"])
      for (const labels of [f.captain, { "fleet.role": "first-mate" }])
        expect((await f.answer(["--by", by], labels)).text).toContain(
          "refused",
        );
    expect(f.hold().state).toBe("open");
    expect((await f.answer(["--by", "owner"])).code).toBe(0);
    // It is the owner's answer, not the Captain's that held it.
    expect(renderStatus(readStatus(f.root), new Date()).join("\n")).toContain(
      "you decided",
    );
  });

  test("the owner's question is not closed as not needed, and never approved by itself", async () => {
    const f = setup();
    await f.ask("Buy the licence?");
    const err: string[] = [];
    const code = await runHoldCommand(["close", D1, "--not-needed", "no"], {
      out: () => {},
      err: (l) => err.push(l),
      cwd: f.root,
    });
    expect([code, err.join()]).toEqual([1, expect.stringContaining("money")]);
    const options = fallbackOptions("hold", "x");
    const hold = { prompt: "x", options };
    expect(autoApproveSkip(hold)).toBeUndefined();
    expect(autoApproveSkip({ ...hold, category: "money" })).toBeDefined();
  });
});

describe("what is shown", () => {
  test("fleetctl status names the holder and counts it apart from what waits for the owner", async () => {
    const f = setup();
    await f.ask();
    const text = () => renderStatus(readStatus(f.root), new Date()).join("\n");
    expect(text()).toContain(`HELD BY THE CAPTAIN OF ${SHIP} ${D1}`);
    expect(text()).toContain("1 held by other levels");
    expect(text()).not.toContain("WAITING ON YOU");
    await upTo(f, "owner");
    expect(text()).toContain(`WAITING ON YOU ${D1}`);
  });

  test("bearings lists every field it gives in its schema", async () => {
    const f = setup();
    await f.ask();
    await f.pass();
    const known =
      BEARINGS_SCHEMA.properties.decisions.items.properties.holds.items
        .properties;
    for (const k of Object.keys(openHolds(f.root)[0] as object))
      expect(Object.keys(known)).toContain(k);
  });
});

describe("the watcher", () => {
  test("wakes the Captain that holds it, once, and types it into its terminal", async () => {
    const f = setup();
    await f.ask();
    const terminal = live("c1", f.captain);
    await f.pass([terminal, MATE]);
    await f.pass([terminal, MATE]);
    expect(f.mate()).toEqual([]);
    expect(f.others()).toHaveLength(1);
    const sent: string[] = [];
    const client = {
      call: async (method: string, p: { text?: string }) => {
        if (method === "terminal.list") return { terminals: [terminal] };
        if (method === "terminal.read" || method === "terminal.get")
          return { text: IDLE_SCREEN };
        sent.push(String(p.text));
        return {};
      },
    } as unknown as Pick<HcClient, "call">;
    await deliverStanding(client, f.fleetHome);
    await deliverStanding(client, f.fleetHome);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`fleetctl answer ${D1} --by captain`);
    expect(sent[0]).toContain(`fleetctl hold up ${D1}`);
    await f.pass([terminal, MATE]);
    expect(f.others()).toEqual([]);
  });

  test("passed up, the next level is woken once and the old wake is gone", async () => {
    const f = setup();
    await f.ask();
    const both = [
      live("c1", f.captain),
      live("a1", admiralLabels({ planet: "P1", spacedock: f.name })),
    ];
    await f.pass(both);
    await f.up("outside my Ship");
    await f.pass(both);
    await f.pass(both);
    // No Commodore runs, so the Admiral has it.
    expect(f.hold().with).toBe("admiral");
    expect(f.others()).toHaveLength(1);
    expect(f.others()[0]).toContain("--by admiral");
  });

  test("where only the First Mate runs it has the question, is woken once, and the path says who was not there", async () => {
    const f = setup();
    await f.ask("Buy the licence?");
    await f.pass([MATE]);
    await f.pass([MATE]);
    expect(f.hold().with).toBe("orchestrator");
    expect(f.hold().path?.[0]?.why).toContain(`the Captain of ${SHIP}`);
    expect(f.mate()).toHaveLength(1);
    expect(f.mate()[0]).toContain("only the owner answers");
    // The timed sweep tells the First Mate nothing it was told, nor what the owner has.
    const needs = () =>
      needsNow({
        fleetHome: f.fleetHome,
        spacedocks: [{ name: f.name, path: f.root, exists: true }] as never,
        terminals: [],
        wakes: wakeQueuePaths(f.fleetHome),
      });
    const got = needs();
    const question = got.needs.filter((x) => x.kind === "question");
    expect(got.toldElsewhere(question).size).toBe(1);
    await upTo(f, "owner");
    expect(needs().needs.filter((x) => x.kind === "question")).toEqual([]);
    await f.pass([MATE]);
    expect(f.mate()).toEqual([]);
  });

  test("with no First Mate either, it goes on to the owner", async () => {
    const f = setup();
    await f.ask();
    const now = Date.now();
    await f.pass([], now);
    expect(f.hold().with).toBe("orchestrator");
    await f.pass([], now + MATE_GONE_MS - 60_000);
    expect(f.hold().with).toBe("orchestrator");
    await f.pass([MATE], now + MATE_GONE_MS + 60_000);
    expect(f.hold().with).toBe("orchestrator");
    await f.pass([], now + MATE_GONE_MS + 60_000);
    expect(f.hold().with).toBe("owner");
    expect(readStatus(f.root).waiting).toHaveLength(1);
  });

  test("an answered question's wake leaves the queue", async () => {
    const f = setup();
    await f.ask();
    const runtime = {
      seen: new Map<string, string>(),
      open: new Set<string>(),
      asked: [],
    };
    const tick = () =>
      questionTick(runtime, { fleetHome: f.fleetHome, connect: null });
    await tick();
    expect(f.mate()).toHaveLength(1);
    await f.answer(["--by", "first-mate"]);
    await tick();
    expect(f.mate()).toEqual([]);
  });

  test("a running watcher wakes the First Mate once for a report, not for the report and the question", async () => {
    const f = setup();
    const stop = new AbortController();
    const run = runWatcher({
      fleetHome: f.fleetHome,
      connect: null,
      pollMs: 20,
      questionMs: 50,
      standingMs: null,
      directorMs: null,
      supervisorMs: null,
      firstMateMs: null,
      sweepMs: null,
      signal: stop.signal,
    });
    await Bun.sleep(300);
    await f.ask();
    const until = Date.now() + 20_000;
    while (f.mate().length === 0 && Date.now() < until) await Bun.sleep(50);
    await Bun.sleep(1_000);
    stop.abort();
    await run;
    expect(f.mate()).toHaveLength(1);
    expect(f.mate()[0]).toContain(D1);
  });

  test("a report no level can hold still wakes the First Mate by itself", async () => {
    const f = setup();
    const rec = async (task: string, options?: unknown) =>
      (
        await appendEvent(
          f.root,
          {
            kind: "ship.report",
            actor: `cmd-${task}`,
            data: { state: "needs-decision", line: "q", key: "k", options },
          },
          { mirrorDir: null },
        )
      ).record;
    const held = async (task: string, options?: unknown) =>
      heldByLevels(f.fleetHome, f.name, await rec(task, options));
    expect(await held(T1, ["A", "B"])).toBe(true);
    expect(await held(T1)).toBe(false);
    expect(await held("P9.SS1.SH1.T1", ["A", "B"])).toBe(false);
  });
});

describe("two copies of one question", () => {
  const item = (f: ReturnType<typeof setup>) =>
    readPlan(f.root)?.items.find((i) => i.id === D1) as PlanItem;

  test("the one passed up further stands, whichever machine held it", async () => {
    const f = setup();
    await f.ask();
    const before = readPlan(f.root) as Plan;
    const old = recordOf(item(f), before, "here");
    await passUp(f.root, D1, { why: "x", by: "captain" });
    const now = readPlan(f.root) as Plan;
    const next: DecisionRecord = recordOf(item(f), now, "here");
    expect(pickDecision(old, next, "here")).toBe("there");
    expect(pickDecision(next, old, "elsewhere")).toBe("here");
    for (const [ours, theirs] of [
      [before, now],
      [now, before],
    ] as const) {
      const merged = JSON.stringify(
        mergePlans(before, ours, theirs, { machine: "here" }),
      );
      expect(merged).toContain('"with":"commodore"');
    }
    // An older file on the machine that held it does not take the question back.
    const file = join(f.root, DECISIONS_DIR, `${D1}.json`);
    writeFileSync(file, JSON.stringify(old));
    await syncDecisions(f.root, { machine: "here" });
    expect(f.hold().with).toBe("commodore");
    expect(JSON.parse(readFileSync(file, "utf8")).with).toBe("commodore");
    // And a further file reaches the plan of the machine that held it.
    writeFileSync(planPath(f.root), JSON.stringify(before));
    await syncDecisions(f.root, { machine: "here" });
    expect(f.hold().with).toBe("commodore");
  });
});
