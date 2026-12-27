// The Director as a layer (task P28.SS1.SH1.T2, decision D34): each start is handed to its machine (a
// `director.handed` record, no inbox line), and a Task NO machine can take as things are for longer than
// `director_wait_minutes` goes up to the Orchestrator: one question per cause, kept by the Director itself,
// never in the plan and never on the owner's Decisions page, told once to a First Mate where one runs.
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  makeStandinFleet,
  markPrepared,
  ownerCharter,
  type StandinFleet,
} from "../scripts/director-standin.ts";
import { machineInbox } from "../src/chain.ts";
import { CharterError, parseCharter } from "../src/charter.ts";
import {
  type LoginResult,
  type MachineState,
  planStarts,
  type ReadyTask,
} from "../src/director.ts";
import type { DirectorDef } from "../src/director-charter.ts";
import { runDirectorCommand } from "../src/director-cli.ts";
import {
  DIRECTOR_ASKED_KIND,
  DIRECTOR_HANDED_KIND,
  DIRECTOR_QUESTION_CLOSED_KIND,
  type DirectorQuestion,
  questionLine,
  questionsPath,
  readQuestions,
  readWaitingBook,
  type Told,
  waitingBookPath,
} from "../src/director-handoff.ts";
import { applyDirectorEdit } from "../src/director-set.ts";
import { LABEL_ROLE } from "../src/dispatch.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { openHolds } from "../src/hold.ts";
import { listInbox } from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { readPlan, setItem } from "../src/plan-store.ts";
import { readStatus, renderStatus } from "../src/status.ts";
import { FIRST_MATE_ROLE } from "../src/wake-queue.ts";

const MIN = 60_000;
const T0 = Date.parse("2026-12-25T10:00:00Z");

/** The owner's charter with no local fallback, so a signed-out class has no other route. */
const noFallback = (extra = ""): string =>
  ownerCharter()
    .replace('fallback = "opencode"\n', "")
    .replace('fallback_model = "omniroute/qwen3-coder"\n', "")
    .replace("login_check_minutes = 15", `login_check_minutes = 15${extra}`);

const signedOut = () => ({ "claude-code": false, antigravity: false });
const allOut = () => ({ mac: signedOut(), rog: signedOut(), pc: signedOut() });

/** A First Mate's terminal on a machine (`mac` is the Director's own). */
const firstMate = (machine: string): Terminal =>
  ({
    address: machine === "mac" ? "fm1" : `${machine}/fm1`,
    state: "live",
    labels: { [LABEL_ROLE]: FIRST_MATE_ROLE },
  }) as unknown as Terminal;

const kinds = (repo: string, kind: string) =>
  readLedger(ledgerPath(repo)).records.filter((x) => x.kind === kind);

/** The wakes queued on this machine for a question: none, since a question is told in an inbox. */
const queuedWakes = (fleetHome: string): string[] => {
  const dir = join(fleetHome, "watcher", "wake", "pending");
  return existsSync(dir)
    ? readdirSync(dir).filter((n) => n.includes("director-question"))
    : [];
};

const live = (fleetHome: string): DirectorQuestion[] =>
  readQuestions(fleetHome).filter((q) => q.state !== "closed");

describe("the Director hands each machine its work", () => {
  let fleet: StandinFleet | undefined;
  afterEach(() => {
    fleet?.cleanup();
    fleet = undefined;
  });

  // Third review, point 2: a hand-over line for every start piled up in the First Mate's inbox, read by nobody.
  test("a start writes director.handed with the machine, the Task and the reason, and no inbox line", async () => {
    fleet = await makeStandinFleet();
    fleet.terminals.push(firstMate("mac"));
    const r = await fleet.pass();
    expect(r.started.length).toBeGreaterThan(10);
    const handed = kinds(fleet.repo, DIRECTOR_HANDED_KIND);
    expect(handed).toHaveLength(r.started.length);
    expect(handed[0]?.actor).toBe("director");
    expect(handed[0]?.data).toMatchObject({
      machine: "mac",
      task: r.started[0]?.task.id,
      class: "claude-code",
    });
    expect(String(handed[0]?.data?.why)).toContain("mac has 0 of its first 5");
    for (const m of ["mac", "rog", "pc"]) {
      expect(handed.some((h) => h.data?.machine === m)).toBe(true);
      expect(listInbox(fleet.repo, machineInbox(m))).toHaveLength(0);
    }
  });

  test("a failed start hands nothing", async () => {
    fleet = await makeStandinFleet({ tasks: 1 });
    fleet.deps.startTask = async () => ({ ok: false, error: "no" });
    await fleet.pass();
    expect(kinds(fleet.repo, DIRECTOR_HANDED_KIND)).toHaveLength(0);
  });

  test("machineInbox is a name fleetctl inbox takes", () => {
    expect(machineInbox("Mac")).toBe("mate-mac");
    expect(machineInbox("my mac.local")).toBe("mate-my-mac-local");
  });
});

describe("the planner says when NO machine can take a Task as things are", () => {
  const def = (text = noFallback()): DirectorDef =>
    parseCharter(text).director as DirectorDef;
  const machinesOf = (
    d: DirectorDef,
    over: Record<string, Partial<MachineState>> = {},
  ): MachineState[] =>
    d.machines.map((m) => ({
      def: m,
      running: { cloud: 0, local: 0 },
      freeGb: 8,
      ...over[m.name],
    }));
  const task = (extra: Partial<ReadyTask> = {}): ReadyTask => ({
    spacedock: "s",
    root: "/r",
    id: "T1",
    title: "t1",
    priority: "normal",
    ...extra,
  });
  const login =
    (out: string[] = [], unchecked = false) =>
    (_m: string, cls: string): LoginResult =>
      out.includes(cls)
        ? {
            signedIn: false,
            detail: "check failed",
            at: "",
            ...(unchecked ? { unchecked: true as const } : {}),
          }
        : { signedIn: true, detail: "ok", at: "" };

  // Review point 1: a full queue is no question.
  test("a Task that only waits for a cap or a slot has no cause", () => {
    const d = def();
    const caps = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: { "claude-code": 15, antigravity: 5 },
      tasks: [task()],
      login: login(),
    });
    expect(caps.skips).toHaveLength(1);
    expect(caps.skips[0]?.cause).toBeUndefined();
    const full = { running: { cloud: 99, local: 0 }, freeGb: 1 };
    const slots = planStarts({
      def: d,
      machines: machinesOf(d, { mac: full, rog: full, pc: full }),
      classTotals: {},
      tasks: [task()],
      login: login(),
    });
    expect(slots.skips[0]?.cause).toBeUndefined();
    const model = parseCharter(
      noFallback().replace(
        "antigravity = 5\n",
        'antigravity = 5\n[director.model_caps]\n"claude-code.opus" = 1\n',
      ),
    ).director as DirectorDef;
    const capped = planStarts({
      def: model,
      machines: machinesOf(model),
      classTotals: { "claude-code": 1 },
      modelTotals: { "claude-code.opus": 1 },
      tasks: [task({ model: "opus", modelClass: "claude-code" })],
      login: login(),
    });
    expect(capped.skips[0]?.cause).toBeUndefined();
  });

  test("one machine signed out and the others full is still a queue", () => {
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: { "claude-code": 15, antigravity: 5 },
      tasks: [task()],
      login: (m, cls) =>
        m === "mac"
          ? { signedIn: false, detail: "out", at: "" }
          : login()(m, cls),
    });
    expect(r.skips[0]?.cause).toBeUndefined();
  });

  test("a first login check still on its way is no cause", () => {
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: [task()],
      login: login(["claude-code", "antigravity"], true),
    });
    expect(r.skips[0]?.cause).toBeUndefined();
  });

  test("the class signed out on every machine, a machine down, a class with no cap: each is a cause", () => {
    const d = def();
    const out = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: [task(), task({ id: "T2" })],
      login: login(["claude-code", "antigravity"]),
    });
    expect(out.skips.map((s) => s.cause)).toEqual([
      "login:antigravity+login:claude-code",
      "login:antigravity+login:claude-code",
    ]);
    const down = planStarts({
      def: d,
      machines: machinesOf(d, { rog: { unavailable: "is disconnected" } }),
      classTotals: {},
      tasks: [task({ machine: "rog" })],
      login: login(),
    });
    expect(down.skips[0]?.cause).toBe("machine:rog");
    const noCap = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: [task({ namesClass: "codex" })],
      login: login(),
    });
    expect(noCap.skips[0]?.cause).toBe("no-cap:codex");
    const nowhere = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: [task({ machine: "laptop" })],
      login: login(),
    });
    expect(nowhere.skips[0]?.cause).toBe("no-machine:laptop");
  });
});

describe("a placement the Director cannot make goes up to the Orchestrator", () => {
  let fleet: StandinFleet | undefined;
  afterEach(() => {
    fleet?.cleanup();
    fleet = undefined;
  });

  test("director_wait_minutes: 30 by default, set in the charter, a wrong value named", () => {
    expect(parseCharter(ownerCharter()).director?.director_wait_minutes).toBe(
      30,
    );
    expect(
      parseCharter(noFallback("\ndirector_wait_minutes = 5")).director
        ?.director_wait_minutes,
    ).toBe(5);
    let problems: string[] = [];
    try {
      parseCharter(noFallback('\ndirector_wait_minutes = "soon"'));
    } catch (e) {
      if (e instanceof CharterError) problems = e.problems;
    }
    expect(problems.join("\n")).toContain("director.director_wait_minutes");
  });

  test("fleetctl director set wait writes director_wait_minutes", () => {
    const after = applyDirectorEdit(ownerCharter(), {
      kind: "wait",
      minutes: 10,
    });
    expect(parseCharter(after).director?.director_wait_minutes).toBe(10);
  });

  // Review point 1: 40 ready Tasks behind full caps gave 22 questions in 31 minutes.
  test("ordinary queueing asks nothing: 40 ready Tasks behind full caps, no question however long", async () => {
    fleet = await makeStandinFleet({ tasks: 40, charter: noFallback() });
    fleet.deps.now = T0;
    const first = await fleet.pass();
    expect(first.started.length).toBeGreaterThan(0);
    expect(first.skips.length).toBeGreaterThan(20);
    for (const at of [31, 62, 240]) {
      fleet.deps.now = T0 + at * MIN;
      const r = await fleet.pass();
      expect(r.asked).toHaveLength(0);
    }
    expect(readQuestions(fleet.fleetHome)).toHaveLength(0);
    expect(readWaitingBook(fleet.fleetHome).tasks).toEqual({});
    expect(kinds(fleet.repo, DIRECTOR_ASKED_KIND)).toHaveLength(0);
  });

  test("the class signed out on every machine: one question for the Orchestrator after the wait, for all its Tasks, not one per Task or per pass", async () => {
    fleet = await makeStandinFleet({
      tasks: 5,
      charter: noFallback(),
      logins: allOut(),
    });
    fleet.terminals.push(firstMate("mac"));
    const told = () => listInbox(fleet?.repo ?? "", machineInbox("mac"));
    fleet.deps.now = T0;
    const first = await fleet.pass();
    expect(first.started).toHaveLength(0);
    expect(first.skips).toHaveLength(5);
    expect(first.asked).toHaveLength(0);
    expect(readQuestions(fleet.fleetHome)).toHaveLength(0);
    expect(readWaitingBook(fleet.fleetHome).tasks["standin#T1"]?.since).toBe(
      new Date(T0).toISOString(),
    );

    // Still inside the wait: nothing asked.
    fleet.deps.now = T0 + 29 * MIN;
    expect((await fleet.pass()).asked).toHaveLength(0);

    fleet.deps.now = T0 + 31 * MIN;
    const late = await fleet.pass();
    expect(late.asked).toHaveLength(1);
    expect(late.asked[0]?.tasks).toHaveLength(5);
    const q = readQuestions(fleet.fleetHome);
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({
      id: "DQ-mac-1",
      with: "orchestrator",
      state: "open",
      cause: "login:antigravity+login:claude-code",
    });
    expect(q[0]?.tasks.map((t) => t.task).sort()).toEqual([
      "T1",
      "T2",
      "T3",
      "T4",
      "T5",
    ]);
    expect(q[0]?.prompt).toContain("5 Tasks");
    expect(q[0]?.prompt).toContain("signed out");
    // The one inbox line of the whole episode: the First Mate on this machine is told of the question.
    expect(told()).toHaveLength(1);
    expect(told()[0]?.line).toContain("DQ-mac-1, held for the Orchestrator");
    expect(told()[0]?.line).toContain("fleetctl director answer DQ-mac-1");
    expect(q[0]?.told).toMatchObject({ machine: "mac", inbox: "mate-mac" });
    expect(kinds(fleet.repo, DIRECTOR_ASKED_KIND)).toHaveLength(1);

    // Pass after pass, also from a new process (a new runtime): still the one question, one wake.
    fleet.deps.now = T0 + 32 * MIN;
    expect((await fleet.pass()).asked).toHaveLength(0);
    const { createDirectorRuntime, runDirectorPass } = await import(
      "../src/director.ts"
    );
    fleet.deps.now = T0 + 90 * MIN;
    await runDirectorPass(createDirectorRuntime(), fleet.deps);
    expect(readQuestions(fleet.fleetHome)).toHaveLength(1);
    expect(told()).toHaveLength(1);

    // fleetctl status shows it as held for the Orchestrator, not as waiting on the owner.
    const status = readStatus(fleet.repo, { fleetHome: fleet.fleetHome });
    expect(status.waiting).toHaveLength(0);
    expect(status.held.map((h) => h.id)).toEqual(["DQ-mac-1"]);
    const text = renderStatus(status, new Date()).join("\n");
    expect(text).toContain("1 held for the Orchestrator");
    expect(text).toContain("HELD FOR THE ORCHESTRATOR DQ-mac-1");
    expect(text).not.toContain("WAITING ON YOU");
    expect(text).not.toContain("waiting on you");
  });

  // Second review: the clock was keyed on the whole cause, so a machine dropping off and back restarted the wait.
  test("four hours signed out with one machine dropping off and back every 20 minutes still asks, once", async () => {
    fleet = await makeStandinFleet({
      tasks: 2,
      charter: noFallback(),
      logins: allOut(),
    });
    fleet.terminals.push(firstMate("mac"));
    const rog = fleet.machines.find((m) => m.name === "rog");
    if (rog === undefined) throw new Error("no rog");
    let asked = 0;
    const causes = new Set<string>();
    for (let at = 0; at <= 240; at += 10) {
      (rog as { state: string }).state =
        Math.floor(at / 20) % 2 === 1 ? "disconnected" : "connected";
      fleet.deps.now = T0 + at * MIN;
      const r = await fleet.pass();
      asked += r.asked.length;
      for (const k of r.skips) if (k.cause !== undefined) causes.add(k.cause);
      // Asked once the Tasks had gone 30 minutes without a machine, whatever the cause was called meanwhile.
      if (at >= 30) expect(live(fleet.fleetHome)).toHaveLength(1);
      else expect(readQuestions(fleet.fleetHome)).toHaveLength(0);
    }
    // The cause did change under it: that is what used to restart the wait.
    expect(causes.size).toBe(2);
    expect(asked).toBe(1);
    expect(listInbox(fleet.repo, machineInbox("mac"))).toHaveLength(1);
    expect(readQuestions(fleet.fleetHome)).toHaveLength(1);
    expect(readWaitingBook(fleet.fleetHome).tasks["standin#T1"]?.since).toBe(
      new Date(T0).toISOString(),
    );
  });

  // Review point 1, second half: 22 more questions came after the answers.
  test("an answered question is not asked again while its cause lasts", async () => {
    fleet = await makeStandinFleet({
      tasks: 3,
      charter: noFallback(),
      logins: allOut(),
    });
    fleet.deps.now = T0;
    await fleet.pass();
    fleet.deps.now = T0 + 31 * MIN;
    await fleet.pass();
    const out: string[] = [];
    const io = {
      out: (l: string) => out.push(l),
      err: (l: string) => out.push(l),
      fleetHome: fleet.fleetHome,
    };
    expect(
      await runDirectorCommand(
        ["answer", "DQ-mac-1", "wait", "for", "the", "sign-in"],
        io,
      ),
    ).toBe(0);
    expect(readQuestions(fleet.fleetHome)[0]).toMatchObject({
      state: "answered",
      answer: { words: "wait for the sign-in", by: "orchestrator" },
    });
    for (const at of [62, 95, 300]) {
      fleet.deps.now = T0 + at * MIN;
      expect((await fleet.pass()).asked).toHaveLength(0);
    }
    expect(readQuestions(fleet.fleetHome)).toHaveLength(1);
    // Answered, it is no longer shown as held.
    expect(
      readStatus(fleet.repo, { fleetHome: fleet.fleetHome }).held,
    ).toHaveLength(0);
    out.length = 0;
    await runDirectorCommand(["questions"], io);
    expect(out.join("\n")).toContain("DQ-mac-1 [answered]");
    expect(await runDirectorCommand(["answer", "DQ-mac-9", "x"], io)).toBe(1);
  });

  // Review points 2 and 4: the question showed on the owner's Decisions page and put `hold.with` in the shared plan.
  test("the question is the Director's own: nothing in the plan, nothing on the owner's Decisions page", async () => {
    fleet = await makeStandinFleet({
      tasks: 2,
      charter: noFallback(),
      logins: allOut(),
    });
    const planFile = join(fleet.repo, ".fleet", "ledger", "plan.json");
    fleet.deps.now = T0;
    await fleet.pass();
    const before = (readPlan(fleet.repo)?.items ?? []).map((i) => i.id);
    fleet.deps.now = T0 + 31 * MIN;
    expect((await fleet.pass()).asked).toHaveLength(1);
    // What the Decisions page and the daily report read.
    expect(openHolds(fleet.repo)).toHaveLength(0);
    const plan = readPlan(fleet.repo);
    expect((plan?.items ?? []).map((i) => i.id)).toEqual(before);
    expect((plan?.items ?? []).some((i) => i.hold !== undefined)).toBe(false);
    expect(readFileSync(planFile, "utf8")).not.toContain('"with"');
    expect(existsSync(join(fleet.repo, ".fleet", "decisions"))).toBe(false);
  });

  // Review point 3: a Task started by hand kept its question open, and its done was refused.
  test("any start, by anyone, closes the question, and the Task can be finished", async () => {
    fleet = await makeStandinFleet({
      tasks: 1,
      charter: noFallback(),
      logins: allOut(),
    });
    fleet.deps.now = T0;
    await fleet.pass();
    fleet.deps.now = T0 + 31 * MIN;
    await fleet.pass();
    expect(live(fleet.fleetHome)).toHaveLength(1);
    // Somebody starts it by hand: a dispatch outside the Director puts it in progress.
    await setItem(fleet.repo, "T1", { status: "doing", assignee: "cmd-T1" });
    fleet.deps.now = T0 + 33 * MIN;
    const r = await fleet.pass();
    expect(r.closedQuestions).toEqual(["DQ-mac-1"]);
    expect(live(fleet.fleetHome)).toHaveLength(0);
    expect(readQuestions(fleet.fleetHome)[0]?.state).toBe("closed");
    expect(kinds(fleet.repo, DIRECTOR_QUESTION_CLOSED_KIND)).toHaveLength(1);
    expect(readWaitingBook(fleet.fleetHome).tasks).toEqual({});
    // Nothing gates its done.
    await fleet.finish("T1");
    expect(readPlan(fleet.repo)?.items.find((i) => i.id === "T1")?.status).toBe(
      "done",
    );
  });

  test("when the Director places the Tasks after all, the question is closed", async () => {
    fleet = await makeStandinFleet({
      tasks: 1,
      charter: noFallback(),
      logins: allOut(),
    });
    fleet.deps.now = T0;
    await fleet.pass();
    fleet.deps.now = T0 + 31 * MIN;
    await fleet.pass();
    expect(live(fleet.fleetHome)).toHaveLength(1);
    fleet.logins.mac = { "claude-code": true, antigravity: true };
    fleet.deps.now = T0 + 60 * MIN;
    const r = await fleet.pass();
    expect(r.started).toHaveLength(1);
    expect(r.closedQuestions).toEqual(["DQ-mac-1"]);
    expect(live(fleet.fleetHome)).toHaveLength(0);
  });

  /** A fleet with one Task no machine can take, asked about at 31 minutes. */
  const stuck = async (tasks = 1): Promise<StandinFleet> => {
    const f = await makeStandinFleet({
      tasks,
      charter: noFallback(),
      logins: allOut(),
    });
    fleet = f;
    return f;
  };
  const askAt31 = async (f: StandinFleet) => {
    f.deps.now = T0;
    await f.pass();
    f.deps.now = T0 + 31 * MIN;
    return f.pass();
  };

  // Third review, point 2: only a question makes an inbox line, and it goes by itself when the cause goes.
  test("the question's inbox line is cleared by the Director when the cause is gone", async () => {
    const f = await stuck();
    f.terminals.push(firstMate("mac"));
    await askAt31(f);
    expect(listInbox(f.repo, machineInbox("mac"))).toHaveLength(1);
    f.logins.mac = { "claude-code": true, antigravity: true };
    f.deps.now = T0 + 60 * MIN;
    const r = await f.pass();
    expect(r.closedQuestions).toEqual(["DQ-mac-1"]);
    // Nobody acknowledged it: the Director took its own line away.
    expect(listInbox(f.repo, machineInbox("mac"))).toHaveLength(0);
    expect(readQuestions(f.fleetHome)[0]?.told?.cleared).toBe(
      new Date(T0 + 60 * MIN).toISOString(),
    );
  });

  test("an answered question's inbox line is cleared too, while the question stays", async () => {
    const f = await stuck();
    f.terminals.push(firstMate("mac"));
    await askAt31(f);
    const io = { out: () => {}, err: () => {}, fleetHome: f.fleetHome };
    expect(await runDirectorCommand(["answer", "DQ-mac-1", "wait"], io)).toBe(
      0,
    );
    f.deps.now = T0 + 40 * MIN;
    await f.pass();
    expect(listInbox(f.repo, machineInbox("mac"))).toHaveLength(0);
    expect(live(f.fleetHome).map((q) => q.state)).toEqual(["answered"]);
  });

  // Third review, point 3: a lost questions.json gave DQ-mac-1 out a second time.
  test("a lost questions file takes the next number from the ledger: DQ-mac-1 is never used twice", async () => {
    const f = await stuck();
    await askAt31(f);
    expect(readQuestions(f.fleetHome).map((q) => q.id)).toEqual(["DQ-mac-1"]);
    rmSync(questionsPath(f.fleetHome));
    f.deps.now = T0 + 32 * MIN;
    const r = await f.pass();
    expect(r.asked.map((a) => a.id)).toEqual(["DQ-mac-2"]);
    expect(readQuestions(f.fleetHome).map((q) => q.id)).toEqual(["DQ-mac-2"]);
    // Written whole: no temporary file is left beside it.
    expect(
      readdirSync(join(f.fleetHome, "director")).filter((n) =>
        n.endsWith(".tmp"),
      ),
    ).toEqual([]);
  });

  // Third review, point 4: a plan that could not be read closed that project's questions.
  test("a pass that cannot read a plan leaves that project's question, its clock and its line as they are", async () => {
    const f = await stuck();
    f.terminals.push(firstMate("mac"));
    await askAt31(f);
    const planFile = join(f.repo, ".fleet", "ledger", "plan.json");
    const good = readFileSync(planFile, "utf8");
    const book = readWaitingBook(f.fleetHome);
    writeFileSync(planFile, "{ not a plan");
    f.deps.now = T0 + 40 * MIN;
    const r = await f.pass();
    expect(r.closedQuestions).toEqual([]);
    expect(live(f.fleetHome).map((q) => [q.id, q.state])).toEqual([
      ["DQ-mac-1", "open"],
    ]);
    expect(readWaitingBook(f.fleetHome)).toEqual(book);
    expect(listInbox(f.repo, machineInbox("mac"))).toHaveLength(1);
    expect(kinds(f.repo, DIRECTOR_QUESTION_CLOSED_KIND)).toHaveLength(0);
    // Readable again and still stuck: the same question, not a new one.
    writeFileSync(planFile, good);
    f.deps.now = T0 + 50 * MIN;
    expect((await f.pass()).asked).toHaveLength(0);
    expect(readQuestions(f.fleetHome).map((q) => q.id)).toEqual(["DQ-mac-1"]);
  });

  // Third review, point 5: a Director on a machine without a First Mate queued its question where nobody looked.
  test("with no First Mate on the Director's machine, the question goes to the machine that has one", async () => {
    const f = await stuck();
    f.terminals.push(firstMate("pc"));
    const sent: { machine: string; core?: string; line: string }[] = [];
    f.deps.tellFirstMate = async (target, q) => {
      sent.push({ ...target, line: questionLine(q) });
      return { root: "C:/there/standin", inbox: "mate-pc", num: 7 };
    };
    const cleared: Told[] = [];
    f.deps.clearTold = async (told) => void cleared.push(told as Told);
    await askAt31(f);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ machine: "pc", core: "pc" });
    expect(sent[0]?.line).toContain("DQ-mac-1");
    expect(readQuestions(f.fleetHome)[0]?.told).toMatchObject({
      machine: "pc",
      core: "pc",
      root: "C:/there/standin",
      inbox: "mate-pc",
      num: 7,
    });
    // Nothing is left on this machine, where no First Mate reads.
    expect(listInbox(f.repo, machineInbox("mac"))).toHaveLength(0);
    expect(listInbox(f.repo, machineInbox("pc"))).toHaveLength(0);
    expect(queuedWakes(f.fleetHome)).toEqual([]);
    // Told once, however many passes follow; cleared there when the cause goes.
    f.deps.now = T0 + 40 * MIN;
    await f.pass();
    expect(sent).toHaveLength(1);
    f.logins.mac = { "claude-code": true, antigravity: true };
    f.deps.now = T0 + 70 * MIN;
    await f.pass();
    expect(cleared.map((c) => [c.machine, c.inbox, c.num])).toEqual([
      ["pc", "mate-pc", 7],
    ]);
  });

  test("with no First Mate in reach the question is kept, and told on the first pass that finds one", async () => {
    const f = await stuck();
    const lines: string[] = [];
    f.deps.log = (l) => lines.push(l);
    const r = await askAt31(f);
    expect(r.asked).toHaveLength(1);
    // Kept, and said so: not queued where nobody looks.
    expect(readQuestions(f.fleetHome)[0]).toMatchObject({
      id: "DQ-mac-1",
      state: "open",
    });
    expect(readQuestions(f.fleetHome)[0]?.told).toBeUndefined();
    expect(lines.join("\n")).toContain("DQ-mac-1 is kept");
    const shown: string[] = [];
    const io = {
      out: (l: string) => shown.push(l),
      err: (l: string) => shown.push(l),
      fleetHome: f.fleetHome,
    };
    expect(await runDirectorCommand(["questions"], io)).toBe(0);
    expect(shown.join("\n")).toContain("not told yet");
    expect(listInbox(f.repo, machineInbox("mac"))).toHaveLength(0);
    expect(queuedWakes(f.fleetHome)).toEqual([]);
    // A First Mate on a machine that cannot be reached is not one in reach.
    f.terminals.push(firstMate("pc"));
    const pc = f.machines.find((m) => m.name === "pc");
    (pc as { state: string }).state = "disconnected";
    let tried = 0;
    f.deps.tellFirstMate = async () => {
      tried++;
      throw new Error("no answer");
    };
    f.deps.now = T0 + 40 * MIN;
    await f.pass();
    expect(tried).toBe(0);
    expect(readQuestions(f.fleetHome)[0]?.told).toBeUndefined();
    // Reached but the line could not be put: still kept.
    (pc as { state: string }).state = "connected";
    f.deps.now = T0 + 50 * MIN;
    await f.pass();
    expect(tried).toBe(1);
    expect(readQuestions(f.fleetHome)[0]?.told).toBeUndefined();
    // A First Mate starts here: now it is told, once.
    delete f.deps.tellFirstMate;
    f.terminals.push(firstMate("mac"));
    f.deps.now = T0 + 60 * MIN;
    await f.pass();
    f.deps.now = T0 + 70 * MIN;
    await f.pass();
    expect(listInbox(f.repo, machineInbox("mac"))).toHaveLength(1);
    expect(readQuestions(f.fleetHome)[0]?.told?.machine).toBe("mac");
  });

  test("the wait is the charter's: 5 minutes asks after 5", async () => {
    fleet = await makeStandinFleet({
      tasks: 1,
      charter: noFallback("\ndirector_wait_minutes = 5"),
      logins: allOut(),
    });
    fleet.deps.now = T0;
    await fleet.pass();
    fleet.deps.now = T0 + 6 * MIN;
    expect((await fleet.pass()).asked).toHaveLength(1);
  });

  test("fleetctl director plan names the machine each Task would go to and why", async () => {
    fleet = await makeStandinFleet({ tasks: 1 });
    fleet.terminals.push(firstMate("mac"));
    await fleet.pass(); // records the logins; starts T1
    const out: string[] = [];
    await fleet.finish("T1");
    const { addItem } = await import("../src/plan-store.ts");
    await addItem(fleet.repo, {
      level: "task",
      id: "T9",
      parent: "SH1",
      title: "Next one",
      desc: "Files: src/next.ts",
      status: "todo",
    });
    await markPrepared(fleet.repo);
    expect(
      await runDirectorCommand(["plan"], {
        out: (l: string) => out.push(l),
        err: (l: string) => out.push(l),
        fleetHome: fleet.fleetHome,
        deps: fleet.deps,
      }),
    ).toBe(0);
    expect(out.join("\n")).toMatch(
      /would start T9 on mac as claude-code: .*mac has 0 of its first 5/,
    );
    // The plan changed nothing.
    expect(kinds(fleet.repo, DIRECTOR_HANDED_KIND)).toHaveLength(1);
  });

  // Review point 7: a dry run must write nothing.
  test("fleetctl director plan says what it would ask the Orchestrator, and writes nothing", async () => {
    fleet = await makeStandinFleet({
      tasks: 1,
      charter: noFallback(),
      logins: allOut(),
    });
    const f = fleet;
    fleet.deps.now = T0;
    await fleet.pass();
    const dir = join(fleet.fleetHome, "director");
    const snapshot = () =>
      JSON.stringify([
        readdirSync(dir)
          .sort()
          .map((n) => [n, readFileSync(join(dir, n), "utf8")]),
        readLedger(ledgerPath(f.repo)).records.length,
        readFileSync(join(f.repo, ".fleet", "ledger", "plan.json"), "utf8"),
      ]);
    const before = snapshot();
    const out: string[] = [];
    const run = (now: number) =>
      runDirectorCommand(["plan"], {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        fleetHome: f.fleetHome,
        deps: { ...f.deps, now },
      });
    await run(T0 + 10 * MIN);
    expect(out.join("\n")).toContain(
      "waits T1 (no machine can take it as things are; 10 of 30 minutes before the Orchestrator is asked)",
    );
    out.length = 0;
    await run(T0 + 31 * MIN);
    expect(out.join("\n")).toContain("would ask the Orchestrator about T1");
    expect(snapshot()).toBe(before);
    expect(existsSync(questionsPath(fleet.fleetHome))).toBe(false);
    expect(
      JSON.parse(readFileSync(waitingBookPath(fleet.fleetHome), "utf8")).tasks[
        "standin#T1"
      ].since,
    ).toBe(new Date(T0).toISOString());

    // A dry run closes nothing either: a held question outlives a plan taken while its cause is gone.
    fleet.deps.now = T0 + 31 * MIN;
    await fleet.pass();
    const held = snapshot();
    fleet.logins.mac = { "claude-code": true, antigravity: true };
    // The login book still says signed out (a dry run checks no login), so the cause stands: nothing changes.
    await run(T0 + 40 * MIN);
    expect(snapshot()).toBe(held);
  });
});
