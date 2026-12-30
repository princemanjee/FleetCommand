// Task P30.SS2.SH1.T18: one press of Start work is enough. A Task added after the press has the go, a machine named by its
// system is placed, a Task that lacks its file list is told again and named with its waiting time, and a Task can be
// withdrawn.
import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  makeStandinFleet,
  ownerCharter,
  STANDIN_SPACEDOCK,
  type StandinFleet,
} from "../scripts/director-standin.ts";
import type { launchAgent } from "../src/adapters.ts";
import { runDirectorPass } from "../src/director.ts";
import { bringFirstMateBack } from "../src/first-mate-back.ts";
import type { HcClient } from "../src/herdr/client.ts";
import { ORCHESTRATOR_BACK, orchestratorLabels } from "../src/orchestrator.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { addHold } from "../src/hold.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  addItem,
  authorizeItems,
  findItem,
  type PlanItem,
  requirePlan,
  setItem,
  updatePlan,
  validatePlan,
} from "../src/plan-store.ts";
import { waitingLines } from "../src/stuck.ts";
import { runTeardownCommand } from "../src/teardown-cli.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";

const OFF = ownerCharter().replace("start = true", "start = false");
const READY = (file: string) =>
  `Build it. Try it: 1. Look at it.\nFiles: ${file}`;

let fleet: StandinFleet | undefined;
afterEach(() => {
  fleet?.cleanup();
  fleet = undefined;
});

async function off(n = 1): Promise<StandinFleet> {
  fleet = await makeStandinFleet({ tasks: n, charter: OFF, prepared: false });
  for (let i = 1; i <= n; i++)
    await setItem(fleet.repo, `T${i}`, { desc: READY(`src/t${i}.ts`) });
  return fleet;
}
const item = (f: StandinFleet, id: string): PlanItem =>
  findItem(requirePlan(f.repo), id);
const started = (f: StandinFleet) => f.starts.map((s) => s.start.task.id);
const add = (f: StandinFleet, id: string, more: Record<string, unknown> = {}) =>
  addItem(f.repo, {
    level: "task",
    id,
    parent: "SH1",
    title: `Added ${id}`,
    desc: READY(`src/${id}.ts`),
    ...more,
  });
async function command(f: StandinFleet, args: string[], role?: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand("task", [...args, "--root", f.repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: f.repo,
    callerRole: async () => role,
    env: {},
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("a Task added after the press", () => {
  for (const top of ["P1", "SS1", "SH1"])
    test(`has the go of ${top} by itself, and starts`, async () => {
      const f = await off();
      await authorizeItems(f.repo, top, true);
      await add(f, "T9");
      expect(item(f, "T9").authorized?.off).toBeUndefined();
      expect(item(f, "T9").authorized?.at).toBeDefined();
      await f.pass();
      expect(started(f).sort()).toEqual(["T1", "T9"]);
      expect(validatePlan(requirePlan(f.repo))).toEqual([]);
    });

  test("has none once the go is taken off, even with every Task at work", async () => {
    const f = await off();
    await authorizeItems(f.repo, "P1", true);
    await f.pass();
    await authorizeItems(f.repo, "P1", false);
    await add(f, "T9");
    expect(item(f, "T9").authorized).toBeUndefined();
  });

  test("gets it in the Director's pass when it came in without one, as from an older build", async () => {
    const f = await off();
    await authorizeItems(f.repo, "SH1", true);
    await add(f, "T9");
    await updatePlan(f.repo, {}, (current) => {
      if (current === undefined) throw new Error("no plan");
      // Under a Ship with no go for the write, as a plan carried in from elsewhere.
      const items = current.items.map((i) => {
        if (i.id === "T9") {
          const { authorized: _, ...rest } = i;
          return { ...rest, parent: "SH1" };
        }
        return i;
      });
      return { plan: { ...current, items }, result: null };
    });
    await f.pass();
    expect(item(f, "T9").authorized?.at).toBeDefined();
    expect(started(f)).toContain("T9");
  });

  test("a single Task taken back stays back", async () => {
    const f = await off(2);
    await authorizeItems(f.repo, "SH1", true);
    await authorizeItems(f.repo, "T2", false);
    await add(f, "T9");
    expect(item(f, "T2").authorized?.off).toBe(true);
  });

  test("a done Task opened again needs a new press", async () => {
    const f = await off();
    await authorizeItems(f.repo, "SH1", true);
    await setItem(f.repo, "T0", { status: "todo" });
    expect(item(f, "T0").authorized?.off).toBe(true);
  });
});

/** A plan as P30's was: presses left marks on the Tasks and no go anywhere. */
async function pressedBefore(
  f: StandinFleet,
  marks: Record<string, { at: string; off?: true }>,
): Promise<void> {
  await updatePlan(f.repo, {}, (current) => {
    if (current === undefined) throw new Error("no plan");
    const items = current.items.map(({ go: _, ...i }) =>
      marks[i.id] === undefined ? i : { ...i, authorized: marks[i.id] },
    );
    return { plan: { ...current, items }, result: null };
  });
}

describe("a press made before the item kept it", () => {
  const first = "2026-12-28T12:55:06.568Z";
  const second = "2026-12-28T21:19:45.812Z";
  /** A second Space Station, so a press on the Planet spans two. */
  async function twoStations(): Promise<StandinFleet> {
    const f = await off(4);
    await addItem(f.repo, {
      level: "feature",
      id: "SS2",
      parent: "P1",
      title: "Other station",
    });
    await addItem(f.repo, {
      level: "sprint",
      id: "SH2",
      parent: "SS2",
      title: "Other ship",
    });
    await add(f, "T9", { parent: "SH2" });
    return f;
  }

  test("is taken by the lowest item that holds its Tasks, and a new Task has the go", async () => {
    const f = await twoStations();
    await pressedBefore(f, {
      T1: { at: first },
      T9: { at: first },
      T2: { at: second },
      T3: { at: second },
      T4: { at: "2026-12-29T11:46:33.636Z" },
    });
    await add(f, "T10", { parent: "SH2" });
    expect(item(f, "T10").authorized).toBeUndefined();
    await f.pass();
    expect(item(f, "P1").go).toEqual({ at: first });
    expect(item(f, "SH1").go).toEqual({ at: second });
    expect(item(f, "T10").authorized?.at).toBe(first);
    // Once: the plan stands still on the next pass.
    const before = JSON.stringify(requirePlan(f.repo).items.map((i) => i.go));
    await f.pass();
    expect(JSON.stringify(requirePlan(f.repo).items.map((i) => i.go))).toBe(
      before,
    );
  });

  test("is not taken where it was taken back later", async () => {
    const f = await twoStations();
    await setItem(f.repo, "T1", { status: "doing" });
    await setItem(f.repo, "T9", { status: "doing" });
    await pressedBefore(f, {
      T1: { at: first },
      T9: { at: first },
      T2: { at: second, off: true },
      T3: { at: second, off: true },
    });
    await f.pass();
    expect(item(f, "P1").go).toBeUndefined();
    await add(f, "T10");
    await f.pass();
    expect(item(f, "T10").authorized?.off ?? true).toBe(true);
  });
});

describe("a second press", () => {
  test("changes nothing and says what each Task waits for", async () => {
    const f = await off(2);
    await setItem(f.repo, "T2", { after: ["T1"] });
    await command(f, ["authorize", "SH1"]);
    await f.pass();
    const before = JSON.stringify(requirePlan(f.repo));
    const r = await command(f, ["authorize", "SH1"]);
    expect(r.code).toBe(0);
    expect(JSON.stringify(requirePlan(f.repo))).toBe(before);
    expect(r.out).toContain("no change");
    expect(r.out).toContain('T2 "Stand-in task 2": waits for T1');
  });
});

describe("a machine named by its system", () => {
  for (const [word, names] of [
    ["macos", ["mac"]],
    ["windows", ["rog", "pc"]],
  ] as const)
    test(`${word} is a charter machine with that system`, async () => {
      const f = await off();
      f.deps.systemOf = async (core) =>
        core === "windows" || core === "rog" ? "windows" : "macos";
      await setItem(f.repo, "T1", { machine: word });
      await authorizeItems(f.repo, "T1", true);
      await f.pass();
      expect(started(f)).toEqual(["T1"]);
      expect(names as readonly string[]).toContain(
        f.starts[0]?.start.machine as string,
      );
    });

  test("a name that is neither is still unknown", async () => {
    const f = await off();
    await setItem(f.repo, "T1", { machine: "laptop" });
    await authorizeItems(f.repo, "T1", true);
    await f.pass();
    expect(item(f, "T1").authorized?.waits).toContain(
      "the charter does not name",
    );
  });
});

describe("a Task without its file list", () => {
  test("is told again every 30 minutes and named with its waiting time", async () => {
    const f = await off();
    await setItem(f.repo, "T1", { desc: "Build it." });
    await authorizeItems(f.repo, "T1", true);
    const t0 = Date.now();
    const pass = async (minutes: number) => {
      f.deps.now = t0 + minutes * 60_000;
      await runDirectorPass(f.runtime, f.deps);
    };
    const wakes = () => listPending(wakeQueuePaths(f.fleetHome)).length;
    await pass(0);
    await pass(29);
    expect(wakes()).toBe(1);
    await pass(31);
    await pass(45);
    expect(wakes()).toBe(2);
    expect(item(f, "T1").authorized?.waits).toContain("waiting 30 min");
    await pass(61);
    expect(wakes()).toBe(3);
    expect(item(f, "T1").authorized?.waits).toContain("waiting 1 h");
    const lines = waitingLines(requirePlan(f.repo), t0 + 75 * 60_000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('T1 "Stand-in task 1"');
    expect(lines[0]).toContain("waiting 1 h 15 min");
  });
});

test("fleetctl recover names an authorized Task that has not started", async () => {
  const f = await off();
  await authorizeItems(f.repo, "T1", true);
  // A core with no terminal and no machine.
  const core = {
    request: (method: string) =>
      Promise.resolve(
        method === "hello"
          ? { generation: 1, core: {}, features: [], methods: [] }
          : { terminals: [], machines: [] },
      ),
    close: () => {},
  } as unknown as HcSession;
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTeardownCommand("recover", ["--repo", f.repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home: f.fleetHome,
    connect: async () => core,
  });
  expect(err).toEqual([]);
  expect(code).toBe(0);
  expect(out.join("\n")).toContain(
    'T1 "Stand-in task 1": waits for the Director, which has not started it yet (waiting 0 min)',
  );
});

describe("the Orchestrator is told", () => {
  const T0 = Date.parse("2026-12-29T12:00:00Z");
  test("after 30 minutes, not again for the same reason until 30 more", async () => {
    const f = await off();
    await setItem(f.repo, "T1", { desc: "Build it." });
    await authorizeItems(f.repo, "T1", true);
    const lines: string[] = [];
    f.deps.tellOrchestrator = async (l) => {
      lines.push(l);
    };
    const pass = async (minutes: number) => {
      f.deps.now = T0 + minutes * 60_000;
      await runDirectorPass(f.runtime, f.deps);
      return lines.filter((l) => l.startsWith("Authorized work cannot start"));
    };
    await pass(0);
    expect(await pass(29)).toHaveLength(0);
    expect(await pass(31)).toHaveLength(1);
    expect(await pass(50)).toHaveLength(1);
    const two = await pass(62);
    expect(two).toHaveLength(2);
    expect(two[1]).toContain('T1 "Stand-in task 1"');
    expect(two[1]).toContain("its file list and try-it steps");
  });

  test("through its team chat, when nothing stands in for it", async () => {
    const f = await off();
    await setItem(f.repo, "T1", { desc: "Build it." });
    await authorizeItems(f.repo, "T1", true);
    for (const minutes of [0, 31]) {
      f.deps.now = T0 + minutes * 60_000;
      await runDirectorPass(f.runtime, f.deps);
    }
    const told = JSON.parse(
      readFileSync(
        join(f.fleetHome, "director", "orchestrator-told.json"),
        "utf8",
      ),
    );
    // Written only once a line was delivered.
    expect(told.tasks[`${STANDIN_SPACEDOCK}#T1`]?.at ?? told.tasks).toBe(
      new Date(T0 + 31 * 60_000).toISOString(),
    );
  });

  test("when fewer run than could while authorized Tasks wait", async () => {
    const f = await off(2);
    await setItem(f.repo, "T2", { after: ["T1"] });
    await authorizeItems(f.repo, "SH1", true);
    const lines: string[] = [];
    f.deps.tellOrchestrator = async (l) => {
      lines.push(l);
    };
    f.deps.now = T0;
    await runDirectorPass(f.runtime, f.deps);
    f.deps.now = T0 + 60_000;
    await runDirectorPass(f.runtime, f.deps);
    const fewer = lines.filter((l) => l.startsWith("Fewer agents run"));
    expect(fewer).toHaveLength(1);
    expect(fewer[0]).toContain("1 authorized Task waits");
    expect(fewer[0]).toContain('T2: T1 "Stand-in task 1"');
  });

  test("pairs each waiting reason with its own Task id and only resends within 30 min when a Task joins", async () => {
    const f = await off(3);
    await setItem(f.repo, "T2", { after: ["T1"] });
    await setItem(f.repo, "T3", { after: ["T1"] });
    await authorizeItems(f.repo, "T2", true);
    const lines: string[] = [];
    f.deps.tellOrchestrator = async (l) => {
      lines.push(l);
    };
    const fewer = () => lines.filter((l) => l.startsWith("Fewer agents run"));

    f.deps.now = T0;
    await runDirectorPass(f.runtime, f.deps);
    expect(fewer()).toHaveLength(1);
    expect(fewer()[0]).toContain('T2: T1 "Stand-in task 1"');

    // Changing T2's reason wording within 30 min does NOT resend the alert.
    await setItem(f.repo, "T2", { status: "blocked" }, { byHand: true });
    f.deps.now = T0 + 5 * 60_000;
    await runDirectorPass(f.runtime, f.deps);
    expect(fewer()).toHaveLength(1);
    await setItem(f.repo, "T2", {
      status: "todo",
      after: [],
      desc: "Build it.",
    });
    f.deps.now = T0 + 7 * 60_000;
    await runDirectorPass(f.runtime, f.deps);
    expect(fewer()).toHaveLength(1);

    // Another Task joining the waiting set within 30 min DOES resend, naming each with its own id.
    await authorizeItems(f.repo, "T3", true);
    f.deps.now = T0 + 10 * 60_000;
    await runDirectorPass(f.runtime, f.deps);
    expect(fewer()).toHaveLength(2);
    expect(fewer()[1]).toContain("2 authorized Tasks wait");
    expect(fewer()[1]).toContain("T2: its file list and try-it steps");
    expect(fewer()[1]).toContain('T3: T1 "Stand-in task 1"');
  });
});

describe("an Orchestrator whose program has ended", () => {
  test("is started again from the shell that still says it runs", async () => {
    const f = await off();
    const shell = ["/bin/zsh", "-l"];
    let terminals: Record<string, unknown>[] = [
      {
        address: "t1",
        argv: shell,
        cwd: f.repo,
        foreground: { argv: shell, cwd: f.repo, name: "zsh", pid: 7 },
        pid: 7,
        labels: { ...orchestratorLabels(), "fleet.class": "claude-code" },
        state: "live",
        status: { state: "working" },
      },
    ];
    const client = {
      call: async (method: string, params: { terminal?: string }) => {
        const at = terminals.find((t) => t.address === params.terminal);
        if (method === "terminal.list") return { terminals };
        if (method === "terminal.get" || method === "terminal.keep") return at;
        terminals = terminals.filter((t) => t !== at);
        return {};
      },
    } as unknown as Pick<HcClient, "call">;
    const names: string[] = [];
    const launch = (async (
      ...[, cls, opts]: Parameters<typeof launchAgent>
    ) => {
      names.push(opts?.name ?? "");
      return { address: "t2", class: cls.name, terminal: {}, answered: [] };
    }) as unknown as typeof launchAgent;
    const r = await bringFirstMateBack(client, f.fleetHome, {
      who: ORCHESTRATOR_BACK,
      children: () => [],
      launch,
      home: f.fleetHome,
    });
    expect(r.did).toBe("started");
    expect(names).toEqual(["orchestrator"]);
  });
});

describe("fleetctl task withdraw", () => {
  test("closes the Task, keeps its branch, ends its open questions", async () => {
    const f = await off(2);
    execFileSync("git", ["branch", "fleet/T1"], { cwd: f.repo });
    await updatePlan(f.repo, {}, (current) => {
      if (current === undefined) throw new Error("no plan");
      const r = addHold(current, {
        origin: "T1",
        prompt: "Which way?",
        options: ["a", "b"],
        reasons: "a is simpler",
      });
      return { plan: r.plan, result: null };
    });
    const r = await command(f, ["withdraw", "T1", "not wanted"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const t = item(f, "T1");
    expect(t.status).toBe("done");
    expect(t.withdrawn?.why).toBe("not wanted");
    expect(t.accepted).toBeUndefined();
    const holds = requirePlan(f.repo).items.filter(
      (i) => i.hold?.origin === "T1",
    );
    expect(holds.map((h) => h.hold?.state)).toEqual(["answered"]);
    expect(
      execFileSync("git", ["branch", "--list", "fleet/T1"], {
        cwd: f.repo,
      }).toString(),
    ).toContain("fleet/T1");
    const again = await command(f, ["withdraw", "T1", "not wanted"]);
    expect(again.out).toContain("no change");
  });

  test("an agent may not, a done Task is refused, and a reason is needed", async () => {
    const f = await off();
    expect((await command(f, ["withdraw", "T1", "x"], "commander")).code).toBe(
      1,
    );
    expect((await command(f, ["withdraw", "T0", "x"])).err).toContain("done");
    expect((await command(f, ["withdraw", "T1", " "])).code).toBe(1);
  });

  test("opened again it is no longer withdrawn", async () => {
    const f = await off();
    await command(f, ["withdraw", "T1", "no"]);
    await setItem(f.repo, "T1", { status: "todo" });
    expect(item(f, "T1").withdrawn).toBeUndefined();
  });

  test("no other write marks a Task withdrawn", async () => {
    const f = await off();
    await expect(
      updatePlan(f.repo, {}, (current) => {
        if (current === undefined) throw new Error("no plan");
        return {
          plan: {
            ...current,
            items: current.items.map((i) =>
              i.id === "T1"
                ? {
                    ...i,
                    status: "done" as const,
                    withdrawn: { why: "x", at: new Date().toISOString() },
                  }
                : i,
            ),
          },
          result: null,
        };
      }),
    ).rejects.toThrow("task withdraw");
  });
});
