// The Director as a layer (task P28.SS1.SH1.T2, decision D34): each start is handed to that machine's
// First Mate (a `director.handed` record and one inbox line), and a Task no machine can take for
// longer than `director_wait_minutes` is held as one question for the Orchestrator.
import { afterEach, describe, expect, test } from "bun:test";
import {
  makeStandinFleet,
  ownerCharter,
  type StandinFleet,
} from "../scripts/director-standin.ts";
import { machineInbox } from "../src/chain.ts";
import { CharterError, parseCharter } from "../src/charter.ts";
import { runDirectorCommand } from "../src/director-cli.ts";
import {
  DIRECTOR_HANDED_KIND,
  DIRECTOR_QUESTION_SOURCE,
  readWaitingBook,
} from "../src/director-handoff.ts";
import { applyDirectorEdit } from "../src/director-set.ts";
import { answerHold, openHolds } from "../src/hold.ts";
import { listInbox } from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { readPlan } from "../src/plan-store.ts";
import { readStatus, renderStatus } from "../src/status.ts";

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

const questions = (repo: string) =>
  (readPlan(repo)?.items ?? []).filter(
    (i) => i.hold?.source === DIRECTOR_QUESTION_SOURCE,
  );

describe("the Director hands each machine's First Mate its work", () => {
  let fleet: StandinFleet | undefined;
  afterEach(() => {
    fleet?.cleanup();
    fleet = undefined;
  });

  test("a start writes director.handed with the machine, the Task and the reason, and one inbox line", async () => {
    fleet = await makeStandinFleet({ tasks: 1 });
    const r = await fleet.pass();
    expect(r.started).toHaveLength(1);
    const handed = readLedger(ledgerPath(fleet.repo)).records.filter(
      (x) => x.kind === DIRECTOR_HANDED_KIND,
    );
    expect(handed).toHaveLength(1);
    expect(handed[0]?.actor).toBe("director");
    expect(handed[0]?.data).toMatchObject({
      machine: "mac",
      task: "T1",
      class: "claude-code",
      inbox: "mate-mac",
    });
    expect(String(handed[0]?.data?.why)).toContain("mac has 0 of its first 5");
    const lines = listInbox(fleet.repo, machineInbox("mac"));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.line).toContain("T1");
    expect(lines[0]?.line).toContain("mac");
    // A second pass with nothing new hands nothing again.
    await fleet.pass();
    expect(listInbox(fleet.repo, machineInbox("mac"))).toHaveLength(1);
  });

  test("every machine's First Mate gets a line for each Task placed there, and no other", async () => {
    fleet = await makeStandinFleet();
    const r = await fleet.pass();
    for (const m of ["mac", "rog", "pc"]) {
      const want = r.started
        .filter((s) => s.machine === m)
        .map((s) => s.task.id);
      const got = listInbox(fleet.repo, machineInbox(m));
      expect(got).toHaveLength(want.length);
      for (const id of want)
        expect(got.some((g) => g.line.includes(`${id} `))).toBe(true);
    }
    expect(
      readLedger(ledgerPath(fleet.repo)).records.filter(
        (x) => x.kind === DIRECTOR_HANDED_KIND,
      ),
    ).toHaveLength(r.started.length);
  });

  test("a failed start hands nothing", async () => {
    fleet = await makeStandinFleet({ tasks: 1 });
    fleet.deps.startTask = async () => ({ ok: false, error: "no" });
    await fleet.pass();
    expect(listInbox(fleet.repo, machineInbox("mac"))).toHaveLength(0);
    expect(
      readLedger(ledgerPath(fleet.repo)).records.filter(
        (x) => x.kind === DIRECTOR_HANDED_KIND,
      ),
    ).toHaveLength(0);
  });

  test("machineInbox is a name fleetctl inbox takes", () => {
    expect(machineInbox("Mac")).toBe("mate-mac");
    expect(machineInbox("my mac.local")).toBe("mate-my-mac-local");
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

  test("the class signed out on every machine: one question for the Orchestrator after the wait, not one per pass", async () => {
    fleet = await makeStandinFleet({
      tasks: 1,
      charter: noFallback(),
      logins: allOut(),
    });
    fleet.deps.now = T0;
    const first = await fleet.pass();
    expect(first.started).toHaveLength(0);
    expect(first.skips).toHaveLength(1);
    expect(first.asked).toHaveLength(0);
    expect(questions(fleet.repo)).toHaveLength(0);
    expect(readWaitingBook(fleet.fleetHome).tasks["standin#T1"]?.since).toBe(
      new Date(T0).toISOString(),
    );

    // Still inside the wait: nothing asked.
    fleet.deps.now = T0 + 29 * MIN;
    expect((await fleet.pass()).asked).toHaveLength(0);

    fleet.deps.now = T0 + 31 * MIN;
    const late = await fleet.pass();
    expect(late.asked).toHaveLength(1);
    expect(late.asked[0]).toMatchObject({ task: "T1", spacedock: "standin" });
    const q = questions(fleet.repo);
    expect(q).toHaveLength(1);
    expect(q[0]?.hold).toMatchObject({
      origin: "T1",
      with: "orchestrator",
      state: "open",
    });
    expect(q[0]?.hold?.prompt).toContain("T1");
    expect(q[0]?.hold?.prompt).toContain("signed out");

    // Pass after pass, also from a new process (a new runtime): still the one question.
    fleet.deps.now = T0 + 32 * MIN;
    expect((await fleet.pass()).asked).toHaveLength(0);
    const { createDirectorRuntime, runDirectorPass } = await import(
      "../src/director.ts"
    );
    fleet.deps.now = T0 + 90 * MIN;
    await runDirectorPass(createDirectorRuntime(), fleet.deps);
    expect(questions(fleet.repo)).toHaveLength(1);

    // fleetctl status shows it as held for the Orchestrator, not as waiting on the owner.
    const status = readStatus(fleet.repo);
    const text = renderStatus(status, new Date()).join("\n");
    expect(text).toContain("1 held for the Orchestrator");
    expect(text).toContain(`HELD FOR THE ORCHESTRATOR ${q[0]?.id}`);
    expect(text).not.toContain("WAITING ON YOU");
    expect(openHolds(fleet.repo)[0]?.with).toBe("orchestrator");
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

  test("every cap full past the wait is a question too; the Task that started has none", async () => {
    fleet = await makeStandinFleet({
      tasks: 2,
      charter: noFallback()
        .replace(
          'classes = ["claude-code", "antigravity"]',
          'classes = ["claude-code"]',
        )
        .replace("claude-code = 15", "claude-code = 1"),
    });
    fleet.deps.now = T0;
    const first = await fleet.pass();
    expect(first.started).toHaveLength(1);
    expect(first.skips).toHaveLength(1);
    fleet.deps.now = T0 + 31 * MIN;
    const late = await fleet.pass();
    expect(late.asked).toHaveLength(1);
    const q = questions(fleet.repo);
    expect(q).toHaveLength(1);
    expect(q[0]?.hold?.origin).toBe(first.skips[0]?.task.id);
    expect(q[0]?.hold?.prompt).toContain("at its cap (1 of 1)");
  });

  test("when the Task is placed after all, its question is closed as not needed", async () => {
    fleet = await makeStandinFleet({
      tasks: 1,
      charter: noFallback(),
      logins: allOut(),
    });
    fleet.deps.now = T0;
    await fleet.pass();
    fleet.deps.now = T0 + 31 * MIN;
    await fleet.pass();
    expect(questions(fleet.repo)[0]?.hold?.state).toBe("open");
    fleet.logins.mac = { "claude-code": true, antigravity: true };
    fleet.deps.now = T0 + 60 * MIN;
    const r = await fleet.pass();
    expect(r.started).toHaveLength(1);
    const q = questions(fleet.repo);
    expect(q).toHaveLength(1);
    expect(q[0]?.hold?.state).toBe("answered");
    expect(q[0]?.hold?.answer?.words).toContain("started T1 on mac");
    expect(
      readWaitingBook(fleet.fleetHome).tasks["standin#T1"],
    ).toBeUndefined();
  });

  test("an answered question is asked again only after another full wait", async () => {
    fleet = await makeStandinFleet({
      tasks: 1,
      charter: noFallback(),
      logins: allOut(),
    });
    fleet.deps.now = T0;
    await fleet.pass();
    fleet.deps.now = T0 + 31 * MIN;
    await fleet.pass();
    const q = questions(fleet.repo)[0];
    const done = await answerHold(fleet.repo, {
      id: q?.id as string,
      option: "custom",
      words: "wait for the sign-in",
      by: "first-mate",
    });
    const answeredAt = Date.parse(done.hold?.answer?.at as string);
    fleet.deps.now = answeredAt + 10 * MIN;
    expect((await fleet.pass()).asked).toHaveLength(0);
    fleet.deps.now = answeredAt + 31 * MIN;
    expect((await fleet.pass()).asked).toHaveLength(1);
    expect(questions(fleet.repo)).toHaveLength(2);
  });

  test("fleetctl director plan names the machine each Task would go to and why, and what it would ask", async () => {
    fleet = await makeStandinFleet({ tasks: 1 });
    await fleet.pass(); // records the logins; starts T1
    const out: string[] = [];
    const io = {
      out: (l: string) => out.push(l),
      err: (l: string) => out.push(l),
      fleetHome: fleet.fleetHome,
    };
    await fleet.finish("T1");
    const { addItem } = await import("../src/plan-store.ts");
    await addItem(fleet.repo, {
      level: "task",
      id: "T9",
      parent: "SH1",
      title: "Next one",
      status: "todo",
    });
    expect(
      await runDirectorCommand(["plan"], { ...io, deps: fleet.deps }),
    ).toBe(0);
    const text = out.join("\n");
    expect(text).toMatch(
      /would start T9 on mac as claude-code, handing it to mac's First Mate \(inbox mate-mac\): .*mac has 0 of its first 5/,
    );
    // The plan changed nothing.
    expect(listInbox(fleet.repo, machineInbox("mac"))).toHaveLength(1);
  });

  test("fleetctl director plan says what it would ask the Orchestrator, and asks nothing", async () => {
    fleet = await makeStandinFleet({
      tasks: 1,
      charter: noFallback(),
      logins: allOut(),
    });
    fleet.deps.now = T0;
    await fleet.pass();
    const out: string[] = [];
    const run = (now: number) =>
      runDirectorCommand(["plan"], {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        fleetHome: (fleet as StandinFleet).fleetHome,
        deps: { ...(fleet as StandinFleet).deps, now },
      });
    await run(T0 + 10 * MIN);
    expect(out.join("\n")).toContain(
      "waits T1 (10 of 30 minutes before the Orchestrator is asked)",
    );
    out.length = 0;
    await run(T0 + 31 * MIN);
    expect(out.join("\n")).toContain("would ask the Orchestrator about T1");
    expect(questions(fleet.repo)).toHaveLength(0);
  });
});
