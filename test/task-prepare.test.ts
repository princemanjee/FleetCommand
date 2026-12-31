// Task P28.SS4.SH1.T1: the layer above prepares a Task (`fleetctl task prepare`) and the Director starts by itself only
// prepared Tasks. The command and who may run it, the Director's skip and its reason in the supervisor log, the one wake
// for a Task left unprepared, the owner's word that needs no preparing, the brief, and the template a Task that builds
// nothing is suggested. Everything runs on a made-up fleet.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import {
  makeStandinFleet,
  ownerCharter,
  STANDIN_SPACEDOCK,
  type StandinFleet,
} from "../scripts/director-standin.ts";
import { suggestionLine, suggestTemplate } from "../src/agent-suggest.ts";
import { builtinTemplates, toAgentTemplate } from "../src/agent-templates.ts";
import { runBriefCommand } from "../src/brief.ts";
import { parseCharter } from "../src/charter.ts";
import { dispatchArgv, passLines, runDirectorPass } from "../src/director.ts";
import {
  DIRECTOR_PREPARE_WOKE_KIND,
  prepareBookPath,
} from "../src/director-prepare.ts";
import { hasTrySteps } from "../src/dispatch-template.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { mergePlans } from "../src/plan-merge.ts";
import {
  authorizeItems,
  childrenOf,
  findItem,
  type PlanItem,
  prepareTask,
  requirePlan,
  setItem,
  validatePlan,
} from "../src/plan-store.ts";
import {
  SUPERVISOR_SKIPPED_KIND,
  SUPERVISOR_STARTED_KIND,
} from "../src/supervisor-log.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";

const T0 = Date.parse("2026-12-27T10:00:00Z");
const MIN = 60_000;

let fleet: StandinFleet | undefined;
afterEach(() => {
  fleet?.cleanup();
  fleet = undefined;
});

async function unprepared(tasks = 1, charter?: string): Promise<StandinFleet> {
  fleet = await makeStandinFleet({
    tasks,
    prepared: false,
    ...(charter === undefined ? {} : { charter }),
  });
  fleet.deps.now = T0;
  return fleet;
}
const item = (f: StandinFleet, id: string): PlanItem =>
  findItem(requirePlan(f.repo), id);
const started = (f: StandinFleet) => f.starts.map((s) => s.start.task.id);
const records = (f: StandinFleet, kind: string) =>
  existsSync(ledgerPath(f.repo))
    ? readLedger(ledgerPath(f.repo)).records.filter((r) => r.kind === kind)
    : [];
const PREPARED = { agent: "builder", try: ["bun test"] };

async function command(
  f: StandinFleet,
  args: string[],
  labels?: Record<string, string>,
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand("task", [...args, "--root", f.repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: f.repo,
    callerLabels: async () =>
      labels && { "fleet.spacedock": STANDIN_SPACEDOCK, ...labels },
    env: {},
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("fleetctl task prepare", () => {
  test("sets the template, model, work items, read list and steps in one go", async () => {
    const f = await unprepared();
    const r = await command(f, [
      ...["prepare", "T1", "--agent", "builder", "--model", "sonnet"],
      ...["--target", "the store", "--target", "the page"],
      ...["--read", "docs/a.md", "--read", "src/b.ts"],
      ...["--try", "bun test", "--try", "by eye in the window: open the page"],
    ]);
    expect(r).toMatchObject({ code: 0, err: "" });
    const plan = requirePlan(f.repo);
    expect(validatePlan(plan)).toEqual([]);
    expect(findItem(plan, "T1")).toMatchObject({
      agent: "builder",
      prepared: {
        model: "sonnet",
        read: ["docs/a.md", "src/b.ts"],
        try: ["bun test", "by eye in the window: open the page"],
      },
    });
    expect(childrenOf(plan, "T1").map((i) => i.title)).toEqual([
      "the store",
      "the page",
    ]);
    const shown = (await command(f, ["show", "T1"])).out;
    expect(shown).toContain("read first: docs/a.md");
    expect(shown).toContain("try: by eye in the window: open the page");
  });

  test("again it replaces the rest and adds only new work items", async () => {
    const f = await unprepared();
    await prepareTask(f.repo, "T1", {
      ...PREPARED,
      model: "opus",
      read: ["a.md"],
      targets: ["one"],
    });
    const r = await prepareTask(f.repo, "T1", {
      agent: "back-end",
      try: ["look"],
      targets: ["one", "two"],
    });
    expect(r.added).toHaveLength(1);
    expect(r.item.agent).toBe("back-end");
    expect(r.item.prepared).toEqual({
      at: r.item.prepared?.at as string,
      try: ["look"],
    });
    expect(childrenOf(requirePlan(f.repo), "T1")).toHaveLength(2);
  });

  test("it refuses what cannot start, and then changes nothing", async () => {
    const f = await unprepared(2);
    await setItem(f.repo, "T2", { status: "doing" });
    const say = async (...a: string[]) => {
      const r = await command(f, ["prepare", ...a]);
      expect(r.code).toBe(1);
      return r.err;
    };
    const b = ["--agent", "builder"];
    const step = ["--try", "bun test"];
    expect(await say("T1", ...b)).toContain("at least one step");
    expect(await say("T1", ...step)).toContain("needs --agent");
    expect(await say("T1", "--agent", "nobody", ...step)).toContain(
      'no agent template "nobody"',
    );
    // A Captain's template starts no Task.
    expect(await say("T1", "--agent", "captain", ...step)).toContain(
      'no agent template "captain"',
    );
    expect(await say("T1", ...b, ...step, "--model", "gpt-5")).toContain(
      'no model "gpt-5"',
    );
    expect(await say("T1", ...b, "--try", " ")).toContain("--try");
    expect(await say("T0", ...b, ...step)).toContain("is done");
    expect(await say("T2", ...b, ...step)).toContain("already being worked");
    expect(await say("SH1", ...b, ...step)).toContain("not a task");
    expect(item(f, "T1").prepared).toBeUndefined();
  });

  test("the Captain, a level above it and the owner may; the Task's own agent and another's may not", async () => {
    const f = await unprepared(2);
    const as = (labels?: Record<string, string>) =>
      command(
        f,
        ["prepare", "T1", "--agent", "builder", "--try", "bun test"],
        labels,
      );
    const role = (r: string, label: string, held: string) => ({
      "fleet.role": r,
      [label]: held,
    });
    for (const no of [
      role("commander", "fleet.task", "T1"),
      role("commander", "fleet.task", "T2"),
      role("captain", "fleet.ship", "SH9"),
    ]) {
      const r = await as(no);
      expect(r.code).toBe(1);
      expect(r.err).toContain("refused");
    }
    expect(item(f, "T1").prepared).toBeUndefined();
    for (const yes of [
      role("captain", "fleet.ship", "SH1"),
      role("commodore", "fleet.station", "SS1"),
      role("admiral", "fleet.planet", "P1"),
      { "fleet.role": "first-mate" },
      undefined,
    ])
      expect(await as(yes)).toMatchObject({ code: 0 });
  });

  test("a wrong preparation is no valid plan, and only a Task has one", async () => {
    const f = await unprepared();
    const plan = requirePlan(f.repo);
    const withIt = (id: string, prepared: unknown) =>
      validatePlan({
        ...plan,
        items: plan.items.map((i) => (i.id === id ? { ...i, prepared } : i)),
      }).join("\n");
    const at = "2026-12-27T10:00:00Z";
    expect(withIt("T1", { at, try: [] })).toContain("T1.prepared");
    expect(withIt("T1", { at: "soon", try: ["x"] })).toContain("T1.prepared");
    expect(withIt("SH1", { at, try: ["x"] })).toContain("SH1.prepared");
    expect(withIt("T1", { at, try: ["x"] })).toBe("");
  });

  test("its steps are try-it steps for a start", () => {
    expect(hasTrySteps({ desc: "Build it." })).toBe(false);
    expect(hasTrySteps({ desc: "Try it: 1. look" })).toBe(true);
    expect(
      hasTrySteps({ desc: "", prepared: { at: "x", try: ["bun test"] } }),
    ).toBe(true);
  });
});

describe("a Task prepared on two machines", () => {
  const early = "2026-12-27T10:00:00.000Z";
  const late = "2026-12-27T11:00:00.000Z";
  type Its = Pick<PlanItem, "agent" | "prepared">;

  test("keeps the later preparation with its template, whichever side merges", async () => {
    const f = await unprepared();
    const plan = requirePlan(f.repo);
    const copy = (its: Its) => ({
      ...plan,
      items: plan.items.map((i) => (i.id === "T1" ? { ...i, ...its } : i)),
    });
    const met = (base: Its | undefined, a: Its, b: Its) =>
      [
        [a, b],
        [b, a],
      ].map(([ours, theirs]) => {
        const r = mergePlans(
          base && copy(base),
          copy(ours as Its),
          copy(theirs as Its),
          { machine: "a" },
        );
        const { agent, prepared } = findItem(r.plan, "T1");
        return { agent, prepared, listed: r.added.length };
      });
    const first: Its = {
      agent: "researcher",
      prepared: { at: early, model: "Gemini Neon", try: ["read it"] },
    };
    const second: Its = {
      agent: "builder",
      prepared: { at: late, model: "opus", try: ["bun test"] },
    };
    const stands = {
      agent: second.agent,
      prepared: second.prepared,
      listed: 0,
    };
    // The template of the second is also the one both started from, so by itself it looks unchanged.
    for (const base of [{ agent: "builder" }, first, undefined])
      expect(met(base, first, second)).toEqual([stands, stands]);
    // A copy nobody prepared is an older one.
    expect(met({}, second, {})).toEqual([stands, stands]);
  });
});

describe("the Director", () => {
  test("leaves a ready Task nobody prepared, says why once in the supervisor log, and starts it once prepared", async () => {
    const f = await unprepared(2);
    await prepareTask(f.repo, "T2", PREPARED);
    const r = await f.pass();
    await f.pass();
    expect(started(f)).toEqual(["T2"]);
    expect(r.skips.map((s) => s.task.id)).toEqual(["T1"]);
    const notes = records(f, SUPERVISOR_SKIPPED_KIND);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.data).toMatchObject({ task: "T1" });
    expect(String(notes[0]?.data?.why)).toContain("waiting to be prepared");
    await prepareTask(f.repo, "T1", PREPARED);
    await f.pass();
    expect(started(f)).toEqual(["T2", "T1"]);
  });

  test("a dry run lists it as waiting to be prepared, then as one that would start", async () => {
    const f = await unprepared();
    const plan = async () =>
      passLines(
        await runDirectorPass(f.runtime, f.deps, { dryRun: true }),
        true,
      ).join("\n");
    await f.pass(); // the logins are checked
    expect(await plan()).toContain("waits T1: waiting to be prepared");
    await prepareTask(f.repo, "T1", PREPARED);
    expect(await plan()).toContain("would start T1 on mac as claude-code");
  });

  test("the model it was prepared with counts, and keeps it on its template's class", async () => {
    const f = await unprepared();
    await prepareTask(f.repo, "T1", { ...PREPARED, model: "haiku" });
    f.logins = {
      mac: { "claude-code": false, antigravity: true },
      rog: { "claude-code": false, antigravity: true },
      pc: { "claude-code": false, antigravity: true },
    };
    const r = await f.pass();
    // Antigravity is signed in, and has no haiku.
    expect(started(f)).toEqual([]);
    expect(r.skips[0]?.task).toMatchObject({
      model: "haiku",
      namesClass: "claude-code",
    });
  });

  test("a model of the fallback class is the one its start names", async () => {
    const f = await unprepared();
    await prepareTask(f.repo, "T1", {
      ...PREPARED,
      agent: "data-entry",
      model: "omniroute/other",
    });
    await f.pass();
    const req = f.starts[0];
    if (req === undefined) throw new Error("nothing started");
    expect(dispatchArgv({ start: req.start }, f.fleetHome)).toContain(
      "omniroute/other",
    );
  });

  test("the owner's word starts an unprepared Task, with start = false too, and the log says so", async () => {
    const f = await unprepared(
      2,
      ownerCharter().replace("start = true", "start = false"),
    );
    for (const id of ["T1", "T2"])
      await setItem(f.repo, id, {
        desc: `Build it. Try it: 1. Look.\nFiles: src/${id}.ts`,
      });
    await authorizeItems(f.repo, "T1", true);
    await f.pass();
    expect(started(f)).toEqual(["T1"]);
    const why = String(records(f, SUPERVISOR_STARTED_KIND)[0]?.data?.why);
    expect(why).toContain("started unprepared");
  });

  test("with start = true the owner's word starts it, and the one the Director would pick itself waits", async () => {
    const f = await unprepared(2);
    await setItem(f.repo, "T1", {
      desc: "Build it. Try it: 1. Look.\nFiles: src/a.ts",
    });
    await authorizeItems(f.repo, "T1", true);
    await f.pass();
    f.deps.now = T0 + 30 * MIN;
    await f.pass();
    expect(started(f)).toEqual(["T1"]);
    expect(listPending(wakeQueuePaths(f.fleetHome))[0]?.line).toStartWith(
      "T2 has been ready",
    );
  });

  test("a prepared Task's start says nothing about preparing", async () => {
    const f = await unprepared();
    await prepareTask(f.repo, "T1", PREPARED);
    await f.pass();
    const why = String(records(f, SUPERVISOR_STARTED_KIND)[0]?.data?.why);
    expect(why).toStartWith("started on mac");
  });
});

describe("the wake for a Task left unprepared", () => {
  const agent = (role: string, label: string, held: string): Terminal =>
    ({
      address: `t-${role}`,
      state: "live",
      argv: ["claude"],
      status: { app: "claude-code", state: "idle" },
      labels: {
        "fleet.role": role,
        "fleet.spacedock": STANDIN_SPACEDOCK,
        [label]: held,
      },
    }) as unknown as Terminal;
  /** Records each line typed; `busy` agents take none. */
  function listen(f: StandinFleet) {
    const told: { to: string; line: string }[] = [];
    const busy = new Set<string>();
    f.deps.wakeAgent = async (t, line) => {
      if (busy.has(t.address)) return false;
      told.push({ to: t.address, line });
      return true;
    };
    return { told, busy };
  }
  const at = async (f: StandinFleet, minutes: number) => {
    f.deps.now = T0 + minutes * MIN;
    return f.pass();
  };
  const mate = (f: StandinFleet) => listPending(wakeQueuePaths(f.fleetHome));

  test("goes to the Captain after prepare_wait_minutes, once, with all its Tasks in one line", async () => {
    const f = await unprepared(2);
    f.terminals.push(agent("captain", "fleet.ship", "SH1"));
    const { told } = listen(f);
    await at(f, 0);
    await at(f, 9);
    expect(told).toEqual([]);
    const r = await at(f, 10);
    expect(r.prepareWakes).toEqual([
      {
        spacedock: STANDIN_SPACEDOCK,
        tasks: ["T2", "T1"], // the most urgent first
        to: { rank: "captain", item: "SH1" },
      },
    ]);
    for (const m of [11, 12, 60, 600]) await at(f, m);
    expect(told).toHaveLength(1);
    expect(told[0]?.to).toBe("t-captain");
    expect(told[0]?.line).toContain("T2, T1 have been ready for 10 minutes");
    expect(told[0]?.line).toContain("fleetctl task prepare");
    expect(records(f, DIRECTOR_PREPARE_WOKE_KIND)).toHaveLength(1);
    expect(mate(f)).toEqual([]);
  });

  test("stays told when the Task is not ready for a while, and across a restart", async () => {
    const f = await unprepared();
    f.terminals.push(agent("captain", "fleet.ship", "SH1"));
    const { told } = listen(f);
    await at(f, 0);
    await at(f, 10);
    await setItem(f.repo, "T1", { assignee: "somebody" });
    await at(f, 20);
    await setItem(f.repo, "T1", { assignee: "" });
    await at(f, 30);
    f.runtime.skipNoted.clear();
    await at(f, 60);
    expect(told).toHaveLength(1);
    // Prepared: nothing is kept of it.
    await prepareTask(f.repo, "T1", PREPARED);
    await at(f, 61);
    expect(
      JSON.parse(readFileSync(prepareBookPath(f.fleetHome), "utf8")).tasks,
    ).toEqual({});
  });

  test("the time it was not ready does not count", async () => {
    const f = await unprepared();
    f.terminals.push(agent("captain", "fleet.ship", "SH1"));
    const { told } = listen(f);
    await at(f, 0);
    await setItem(f.repo, "T1", { assignee: "somebody" });
    await at(f, 5);
    await setItem(f.repo, "T1", { assignee: "" });
    await at(f, 9);
    await at(f, 18);
    expect(told).toEqual([]);
    await at(f, 19);
    expect(told).toHaveLength(1);
  });

  test("waits for a busy Captain, and is typed when it is idle", async () => {
    const f = await unprepared();
    f.terminals.push(agent("captain", "fleet.ship", "SH1"));
    const { told, busy } = listen(f);
    busy.add("t-captain");
    await at(f, 0);
    await at(f, 10);
    await at(f, 11);
    expect(told).toEqual([]);
    expect(mate(f)).toEqual([]);
    busy.clear();
    await at(f, 12);
    await at(f, 13);
    expect(told).toHaveLength(1);
  });

  test("without a Captain it goes to the next level up that runs, at the end to the First Mate", async () => {
    const f = await unprepared();
    f.terminals.push(
      agent("captain", "fleet.ship", "SH2"),
      agent("commodore", "fleet.station", "SS1"),
      agent("admiral", "fleet.planet", "P1"),
    );
    const { told } = listen(f);
    await at(f, 0);
    await at(f, 10);
    expect(told.map((t) => t.to)).toEqual(["t-commodore"]);

    fleet?.cleanup();
    const g = await unprepared();
    const other = listen(g);
    await at(g, 0);
    await at(g, 10);
    await at(g, 11);
    expect(other.told).toEqual([]);
    expect(mate(g)).toHaveLength(1);
    expect(mate(g)[0]?.line).toStartWith("T1 has been ready");
  });

  test("the charter sets the wait, and a wrong value is named", async () => {
    const wait = (v: string) =>
      ownerCharter().replace(
        "login_check_minutes = 15",
        `login_check_minutes = 15\nprepare_wait_minutes = ${v}`,
      );
    expect(parseCharter(ownerCharter()).director?.prepare_wait_minutes).toBe(
      10,
    );
    expect(() => parseCharter(wait('"soon"'))).toThrow(
      "director.prepare_wait_minutes",
    );
    const f = await unprepared(1, wait("2"));
    await at(f, 0);
    await at(f, 2);
    expect(mate(f)).toHaveLength(1);
  });

  test("where Tasks do not start by themselves nobody is woken", async () => {
    const f = await unprepared(
      2,
      ownerCharter().replace("start = true", "start = false"),
    );
    f.terminals.push(agent("captain", "fleet.ship", "SH1"));
    const { told } = listen(f);
    await setItem(f.repo, "T1", {
      desc: "Build it. Try it: 1. Look.\nFiles: src/a.ts",
    });
    await authorizeItems(f.repo, "T1", true);
    await at(f, 0);
    await at(f, 60);
    expect(told).toEqual([]);
    expect(mate(f)).toEqual([]);
  });

  test("a dry run wakes nobody and writes nothing", async () => {
    const f = await unprepared();
    for (const m of [0, 60]) {
      f.deps.now = T0 + m * MIN;
      await runDirectorPass(f.runtime, f.deps, { dryRun: true });
    }
    expect(mate(f)).toEqual([]);
    expect(existsSync(prepareBookPath(f.fleetHome))).toBe(false);
  });
});

describe("the brief", () => {
  async function render(f: StandinFleet): Promise<string> {
    const out: string[] = [];
    const code = await runBriefCommand(
      ["render", "--task", "T1", "--root", f.repo],
      {
        out: (l) => out.push(l),
        err: () => {},
        fleetHome: f.fleetHome,
        sitrep: async () => ({ skipped: "none here", quiet: true }) as never,
        homePull: async () => ({ state: "skipped", line: "" }) as never,
      },
    );
    expect(code).toBe(0);
    return out.join("\n");
  }

  test("has what to read first and the try-it steps under what done means", async () => {
    const f = await unprepared();
    await prepareTask(f.repo, "T1", {
      agent: "builder",
      read: ["docs/a.md"],
      try: ["bun test", "open the page"],
    });
    const text = await render(f);
    expect(text).toContain("\nRead first\n  docs/a.md\n");
    const done = text.slice(text.indexOf("Definition of done"));
    expect(done).toContain("    1. bun test\n    2. open the page");
  });

  test("with no read list it says so; an unprepared Task's brief is as before", async () => {
    const f = await unprepared();
    expect(await render(f)).not.toContain("Read first");
    await prepareTask(f.repo, "T1", PREPARED);
    expect(await render(f)).toContain("Read first\n  nothing beyond");
  });
});

describe("the suggested template of a Task that builds nothing", () => {
  const BUILTIN = builtinTemplates().map(toAgentTemplate);
  const suggest = (title: string, skills?: string[]) =>
    suggestTemplate(BUILTIN, { title, ...(skills && { skills }) });

  test("is never builder", () => {
    for (const title of [
      "Grill the lobby work, then spec and tickets",
      "Grill the database schema, then spec and tickets",
      "Grilling, spec and tickets: the lobby",
      "Write the spec for the lobby",
      "Review the lobby",
      "Research how others do it",
      "Update the docs of the lobby",
    ])
      expect([title, suggest(title).slug]).not.toEqual([title, "builder"]);
  });

  test("is the one of its kind, or none, which is said", () => {
    expect(suggest("Research how others do it").slug).toBe("researcher");
    expect(suggest("Documentation: the lobby").slug).toBe("docs-writer");
    expect(suggest("Review the auth for security faults").slug).toBe(
      "security-review",
    );
    const none = suggest("Grill the lobby work, then spec and tickets");
    expect(none).toEqual({ slug: undefined, words: [], kind: "grill" });
    expect(suggestionLine(none, "T1")).toContain("fleetctl plan set T1");
    expect(suggest("Lobby", ["mattpocock-skills:to-spec"]).slug).toBe(
      undefined,
    );
  });

  test("a build that only mentions such a word is still a build", () => {
    for (const title of [
      "Fix the review page",
      "Speed up the docs publish",
      "The lobby keeps its spec",
    ])
      expect(suggest(title).kind).toBeUndefined();
  });

  test("task add records none and says so", async () => {
    const f = await unprepared();
    const r = await command(f, [
      ...["add", "--parent", "SH1"],
      ...["--title", "Grill the lobby, then spec and tickets"],
    ]);
    expect(r).toMatchObject({ code: 0 });
    expect(r.out).toContain("no agent is set: this is a grill Task");
    expect(r.out).toEndWith("added SH1.T1");
    expect(item(f, "SH1.T1").agent).toBeUndefined();
  });
});
