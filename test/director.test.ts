// The Director (task P10.SS1.SH1.T165): starts ready Tasks within the charter's caps, Mac first.
import { afterEach, describe, expect, test } from "bun:test";
import { CLASS_LABEL } from "../src/adapters.ts";
import { CharterError, parseCharter } from "../src/charter.ts";
import type { DirectorDef } from "../src/director-charter.ts";
import {
  byPriority,
  checkLoginsOn,
  countRunning,
  dispatchArgv,
  folderOn,
  type LoginResult,
  type MachineState,
  machineStates,
  planStarts,
  type ReadyTask,
  remoteAnswerProblem,
  writeLoginBook,
} from "../src/director.ts";
import { runDirectorCommand } from "../src/director-cli.ts";
import { LABEL_ROLE, LABEL_SPACEDOCK, LABEL_TASK } from "../src/dispatch.ts";
import type { MachineView, Terminal } from "../src/herdr/types.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { ROUTE_LABEL } from "../src/local-route.ts";
import { readPlan } from "../src/plan-store.ts";
import {
  SUPERVISOR_SKIPPED_KIND,
  SUPERVISOR_STARTED_KIND,
} from "../src/supervisor-log.ts";
import {
  makeStandinFleet,
  ownerCharter,
  type StandinFleet,
} from "../scripts/director-standin.ts";

const def = (): DirectorDef => {
  const d = parseCharter(ownerCharter()).director;
  if (d === undefined) throw new Error("no [director]");
  return d;
};

const tasks = (n: number, extra: Partial<ReadyTask> = {}): ReadyTask[] =>
  Array.from({ length: n }, (_, i) => ({
    spacedock: "s",
    root: "/r",
    id: `T${i + 1}`,
    title: `t${i + 1}`,
    priority: "normal",
    ...extra,
  }));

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

const signed =
  (out: Record<string, string[]> = {}) =>
  (machine: string, cls: string): LoginResult | undefined =>
    (out[machine] ?? []).includes(cls)
      ? { signedIn: false, detail: "check failed", at: "" }
      : { signedIn: true, detail: "ok", at: "" };

const fill = (starts: { machine: string; slot: string; class: string }[]) => {
  const out: Record<string, string> = {};
  for (const s of starts) {
    const k = `${s.machine} ${s.slot}`;
    out[k] = String(Number(out[k] ?? 0) + 1);
  }
  return out;
};

describe("charter [director]", () => {
  test("the owner's numbers parse, in order", () => {
    const d = def();
    expect(d.start).toBe(true);
    expect(d.caps).toEqual({ "claude-code": 15, antigravity: 5 });
    expect(d.classes).toEqual(["claude-code", "antigravity"]);
    expect(d.fallback).toEqual({
      class: "opencode",
      model: "omniroute/qwen3-coder",
    });
    expect(d.machines.map((m) => m.name)).toEqual(["mac", "rog", "pc"]);
    expect(d.machines[0]).toMatchObject({
      min_cloud: 5,
      min_local: 3,
      min_free_gb: 16,
    });
    expect(d.machines[0]?.max_cloud).toBeUndefined();
    expect(d.machines[1]).toMatchObject({ max_cloud: 3, max_local: 1 });
    expect(d.machines[2]).toMatchObject({ max_cloud: 5, max_local: 1 });
  });

  test("a charter without [director] has none (the Director starts nothing)", () => {
    expect(parseCharter("schema_version = 1\n").director).toBeUndefined();
  });

  test("wrong values are named", () => {
    const bad = `schema_version = 1
[director]
classes = ["claude-code", "nope"]
extra = 1
[director.caps]
claude-code = -1
[[director.machines]]
name = "rog"
min_cloud = 4
max_cloud = 3
`;
    let problems: string[] = [];
    try {
      parseCharter(bad);
    } catch (e) {
      if (e instanceof CharterError) problems = e.problems;
    }
    expect(problems.join("\n")).toContain("director.classes");
    expect(problems.join("\n")).toContain("director.extra: unknown key");
    expect(problems.join("\n")).toContain("director.caps.claude-code");
    expect(problems.join("\n")).toContain("director.machines[0].max_cloud");
  });

  test("caps and machines are required: no numbers come from code", () => {
    expect(() =>
      parseCharter("schema_version = 1\n[director]\nstart = true\n"),
    ).toThrow(/director.caps.*\n?.*|director.machines/);
  });
});

describe("planStarts", () => {
  test("20 ready Tasks fill Mac 5+3, then ROG 3+1, then PC 5+1; two wait", () => {
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: tasks(20),
      login: signed(),
    });
    expect(r.starts).toHaveLength(18);
    expect(r.starts.slice(0, 8).every((s) => s.machine === "mac")).toBe(true);
    expect(r.starts.slice(8, 12).every((s) => s.machine === "rog")).toBe(true);
    expect(r.starts.slice(12).every((s) => s.machine === "pc")).toBe(true);
    expect(fill(r.starts)).toEqual({
      "mac cloud": "5",
      "mac local": "3",
      "rog cloud": "3",
      "rog local": "1",
      "pc cloud": "5",
      "pc local": "1",
    });
    expect(
      r.starts
        .filter((s) => s.slot === "local")
        .every(
          (s) => s.class === "opencode" && s.model === "omniroute/qwen3-coder",
        ),
    ).toBe(true);
    expect(r.skips.map((s) => s.task.id)).toEqual(["T19", "T20"]);
    expect(r.skips[0]?.why).toContain("mac has 8.0 GB free, under 16");
  });

  test("each start says why", () => {
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: tasks(9),
      login: signed(),
    });
    expect(r.starts[0]?.why).toContain("mac has 0 of its first 5 cloud");
    expect(r.starts[0]?.why).toContain("claude-code 1 of 15");
    expect(r.starts[8]?.why).toContain("rog has 0 of its 3 cloud");
    expect(r.starts[8]?.why).toContain("passed over: mac cloud full (5 of 5)");
  });

  test("the Claude cap counts every machine together", () => {
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: { "claude-code": 12 },
      tasks: tasks(20),
      login: signed(),
    });
    const claude = r.starts.filter((s) => s.class === "claude-code");
    expect(claude).toHaveLength(3);
    // Once Claude is at its cap, Antigravity takes the cloud slots up to its own cap.
    expect(r.starts.filter((s) => s.class === "antigravity")).toHaveLength(5);
  });

  test("a degraded machine gets nothing new", () => {
    const d = def();
    const ms = machinesOf(d, {
      rog: { unavailable: "is marked degraded: fan" },
    });
    const r = planStarts({
      def: d,
      machines: ms,
      classTotals: {},
      tasks: tasks(20),
      login: signed(),
    });
    expect(r.starts.some((s) => s.machine === "rog")).toBe(false);
    expect(r.skips[0]?.why).toContain("rog is marked degraded: fan");
  });

  test("a signed-out class is skipped there and the next route is used", () => {
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: tasks(20),
      login: signed({
        mac: ["claude-code", "antigravity"],
        rog: ["antigravity"],
        pc: ["antigravity"],
      }),
    });
    const mac = r.starts.filter((s) => s.machine === "mac");
    // The Mac's cloud routes are both signed out: its Tasks run on the local model through OmniRoute.
    expect(mac.map((s) => s.class)).toEqual([
      "opencode",
      "opencode",
      "opencode",
    ]);
    expect(mac[0]?.why).toContain(
      "claude-code signed out on mac (check failed)",
    );
    expect(r.starts.filter((s) => s.class === "antigravity")).toHaveLength(0);
  });

  test("a Task that names its class is never routed round a refusal", () => {
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: tasks(1, { namesClass: "claude-code" }),
      login: signed({ mac: ["claude-code"] }),
    });
    expect(r.starts[0]).toMatchObject({ machine: "rog", class: "claude-code" });
    const nowhere = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: tasks(1, { namesClass: "antigravity" }),
      login: signed({
        mac: ["antigravity"],
        rog: ["antigravity"],
        pc: ["antigravity"],
      }),
    });
    expect(nowhere.starts).toHaveLength(0);
    expect(nowhere.skips[0]?.why).toContain("antigravity signed out on mac");
    expect(nowhere.skips[0]?.why).toContain("antigravity signed out on pc");
  });

  test("a Task naming a class with no cap waits", () => {
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: tasks(1, { namesClass: "codex" }),
      login: signed(),
    });
    expect(r.skips[0]?.why).toContain("names codex, which has no cap");
  });

  test("a Task naming a machine runs there only", () => {
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: tasks(1, { machine: "pc" }),
      login: signed(),
    });
    expect(r.starts[0]?.machine).toBe("pc");
  });

  test("the Mac has no max: with memory free it takes one more per pass once ROG and PC are full", () => {
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d, { mac: { freeGb: 40 } }),
      classTotals: {},
      tasks: tasks(20),
      login: signed(),
    });
    expect(r.starts).toHaveLength(19);
    expect(r.starts[18]).toMatchObject({ machine: "mac", slot: "cloud" });
    expect(r.starts[18]?.why).toContain("past its minimum with 40.0 GB free");
  });

  test("running agents count against their machine's slots", () => {
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d, { mac: { running: { cloud: 5, local: 1 } } }),
      classTotals: { "claude-code": 5 },
      tasks: tasks(3),
      login: signed(),
    });
    expect(r.starts.map((s) => `${s.machine} ${s.slot}`)).toEqual([
      "mac local",
      "mac local",
      "rog cloud",
    ]);
  });

  test("byPriority puts urgent first and keeps plan order within a priority", () => {
    const t = [
      { ...tasks(1)[0], id: "A", priority: "normal" },
      { ...tasks(1)[0], id: "B", priority: "urgent" },
      { ...tasks(1)[0], id: "C", priority: "normal" },
      { ...tasks(1)[0], id: "D", priority: "high" },
    ] as ReadyTask[];
    expect(byPriority(t).map((x) => x.id)).toEqual(["B", "D", "A", "C"]);
  });
});

describe("what runs now", () => {
  const term = (
    address: string,
    labels: Record<string, string>,
    state = "live",
  ) => ({ address, labels, state }) as unknown as Terminal;

  test("terminals count per machine and per class; finished and non-agent ones do not fill slots", () => {
    const d = def();
    const ts = [
      term("t1", { [CLASS_LABEL]: "claude-code", [LABEL_ROLE]: "commander" }),
      term("t2", {
        [CLASS_LABEL]: "opencode",
        [LABEL_ROLE]: "commander",
        [ROUTE_LABEL]: "starfleet",
      }),
      term("rog/t3", {
        [CLASS_LABEL]: "claude-code",
        [LABEL_ROLE]: "commander",
      }),
      term("rog/t4", {
        [CLASS_LABEL]: "codex",
        [LABEL_ROLE]: "commander",
        [ROUTE_LABEL]: "local",
      }),
      term(
        "pc/t5",
        { [CLASS_LABEL]: "claude-code", [LABEL_ROLE]: "commander" },
        "finished",
      ),
      term("t6", { [CLASS_LABEL]: "claude-code", [LABEL_ROLE]: "first-mate" }),
    ];
    const r = countRunning(ts, d, "mac");
    expect(r.perMachine.get("mac")).toEqual({ cloud: 1, local: 1 });
    expect(r.perMachine.get("rog")).toEqual({ cloud: 1, local: 1 });
    expect(r.perMachine.get("pc")).toEqual({ cloud: 0, local: 0 });
    // The First Mate counts against the Claude cap; the finished one does not.
    expect(r.classTotals["claude-code"]).toBe(3);
  });

  test("a machine herdr-core does not list as connected gets nothing new", () => {
    const d = def();
    const core = [
      { name: "rog", state: "unreachable", why: "no answer" },
    ] as unknown as MachineView[];
    const ms = machineStates(d, core, new Map(), "mac", new Map([["mac", 20]]));
    expect(ms[0]?.unavailable).toBeUndefined();
    expect(ms[0]?.freeGb).toBe(20);
    expect(ms[1]?.unavailable).toBe("is unreachable (no answer)");
    expect(ms[2]?.unavailable).toBe("is not in herdr-core's machine list");
  });

  test("a start on another machine runs that machine's fleetctl with the folder it registered", () => {
    const argv = dispatchArgv({
      core: "rog",
      root: "C:\\Code\\GitHub\\FleetCommand",
      start: {
        task: tasks(1)[0] as ReadyTask,
        machine: "rog",
        class: "opencode",
        model: "omniroute/qwen3-coder",
        slot: "local",
        why: "x",
      },
    });
    const at = argv.indexOf("--fleet");
    expect(argv.slice(at, at + 4)).toEqual([
      "--fleet",
      "rog",
      "dispatch",
      "T1",
    ]);
    expect(argv).toContain("--class");
    expect(argv.slice(argv.indexOf("--model"))[1]).toBe(
      "omniroute/qwen3-coder",
    );
    expect(argv).toContain("--no-window");
    expect(argv.slice(argv.indexOf("--root"))[1]).toBe(
      "C:\\Code\\GitHub\\FleetCommand",
    );
    expect(argv.join(" ")).not.toContain("~/");
  });
});

describe("the folder on another machine", () => {
  const task = {
    spacedock: "FleetCommand",
    root: "/srv/code/FleetCommand",
  };
  test("the copy with the same git remote wins, wherever it lives", () => {
    const docks = [
      {
        name: "FleetCommand",
        path: "C:\\old\\FleetCommand",
        remote: "github.com/someone/fork",
      },
      {
        name: "fc",
        path: "C:\\Code\\GitHub\\FleetCommand",
        remote: "git@github.com:princemanjee/FleetCommand.git",
      },
    ];
    expect(folderOn(task, docks, "github.com/princemanjee/fleetcommand")).toBe(
      "C:\\Code\\GitHub\\FleetCommand",
    );
  });
  test("else the copy of the same name; a gone copy or none is undefined", () => {
    expect(
      folderOn(task, [{ name: "fleetcommand", path: "D:\\FleetCommand" }], ""),
    ).toBe("D:\\FleetCommand");
    expect(
      folderOn(
        task,
        [{ name: "FleetCommand", path: "D:\\x", exists: false }],
        "",
      ),
    ).toBeUndefined();
    expect(folderOn(task, [], "github.com/a/b")).toBeUndefined();
  });
  test("older builds and silent machines are said plainly", () => {
    expect(
      remoteAnswerProblem("spacedock ls", {
        code: 1,
        out: "Usage: fleetctl <command> [options]",
      }),
    ).toBe(
      "runs an older fleetctl without `spacedock ls`; upgrade it there to give it work",
    );
    expect(
      remoteAnswerProblem("director memory", { code: null, out: "" }),
    ).toBe("did not answer `fleetctl director memory` in time");
  });
});

describe("a Director pass in a throwaway home", () => {
  let fleet: StandinFleet | undefined;
  afterEach(() => {
    fleet?.cleanup();
    fleet = undefined;
  });

  test("fills the machines, notes each start, and starts the next Task when one finishes", async () => {
    fleet = await makeStandinFleet();
    const r = await fleet.pass();
    expect(r.started).toHaveLength(18);
    expect(fleet.starts.filter((s) => s.core === undefined)).toHaveLength(8);
    expect(fleet.starts.filter((s) => s.core === "rog")).toHaveLength(4);
    expect(fleet.starts.filter((s) => s.core === "pc")).toHaveLength(6);
    const records = readLedger(ledgerPath(fleet.repo)).records;
    const started = records.filter((x) => x.kind === SUPERVISOR_STARTED_KIND);
    expect(started).toHaveLength(18);
    expect(started[0]?.actor).toBe("director");
    expect(String(started[0]?.data?.why)).toMatch(
      /^started on mac as claude-code: urgent and ready/,
    );
    const skipped = records.filter((x) => x.kind === SUPERVISOR_SKIPPED_KIND);
    expect(skipped).toHaveLength(2);

    // A second pass with nothing changed starts nothing and notes no skip again.
    const again = await fleet.pass();
    expect(again.started).toHaveLength(0);
    expect(
      readLedger(ledgerPath(fleet.repo)).records.filter(
        (x) => x.kind === SUPERVISOR_SKIPPED_KIND,
      ),
    ).toHaveLength(2);

    const onPc = fleet.starts.find((s) => s.core === "pc");
    await fleet.finish(onPc?.start.task.id as string);
    const next = await fleet.pass();
    expect(next.started).toHaveLength(1);
    expect(next.started[0]?.machine).toBe("pc");
    const plan = readPlan(fleet.repo);
    expect(
      plan?.items.filter((i) => i.level === "task" && i.status === "doing"),
    ).toHaveLength(18);
  });

  test("each start shows in the Ship's Log as a supervisor entry that says started and why", async () => {
    fleet = await makeStandinFleet({ tasks: 1 });
    await fleet.pass();
    const { readShipsLog } = await import("../src/ships-log.ts");
    const log = readShipsLog(fleet.repo);
    const e = log.entries.find(
      (x) => x.kind === "supervisor" && x.action === "started",
    );
    expect(e?.task).toBe("T1");
    expect(e?.text).toContain("started on mac as claude-code");
  });

  test("a start on the Windows ROG uses the folder the ROG registered, never ~/<name>", async () => {
    fleet = await makeStandinFleet();
    await fleet.pass();
    const onRog = fleet.starts.filter((s) => s.core === "rog");
    expect(onRog).toHaveLength(4);
    for (const s of onRog) {
      expect(s.root).toBe("C:\\Code\\GitHub\\standin");
      expect(dispatchArgv(s).join(" ")).not.toContain("~/");
    }
    expect(fleet.starts.filter((s) => s.core === "pc")[0]?.root).toBe(
      "W:\\Code\\GitHub\\standin",
    );
  });

  test("a project the target machine has not registered is a plain failed start, not a guessed path", async () => {
    fleet = await makeStandinFleet();
    fleet.registered.rog = [
      {
        name: "OtherProject",
        path: "C:\\Code\\GitHub\\OtherProject",
        exists: true,
      },
    ];
    const r = await fleet.pass();
    expect(fleet.starts.some((s) => s.core === "rog")).toBe(false);
    const onRog = r.failed.filter((f) => f.start.machine === "rog");
    expect(onRog.length).toBeGreaterThan(0);
    expect(onRog[0]?.error).toBe(
      "standin is not a registered project on rog (fleetctl --fleet rog spacedock ls); register it there to give it work",
    );
    const notes = readLedger(ledgerPath(fleet.repo)).records.filter(
      (x) => x.kind === SUPERVISOR_SKIPPED_KIND,
    );
    expect(
      notes.some((n) =>
        String(n.data?.why).includes("not a registered project on rog"),
      ),
    ).toBe(true);
  });

  test("a machine on an older build without director login-check gets a plain skip reason", async () => {
    fleet = await makeStandinFleet();
    const stand = fleet.deps.checkOn;
    // The PC's fleetctl predates the command: it prints its usage list, as an old build does.
    fleet.deps.checkOn = async (core) =>
      core === "pc"
        ? checkLoginsOn(core, async () => ({
            code: 1,
            out: "Usage: fleetctl <command> [options]\n\nCommands:\n  dispatch ...",
          }))
        : (stand as NonNullable<typeof stand>)(core);
    const r = await fleet.pass();
    expect(r.started.some((s) => s.machine === "pc")).toBe(false);
    const pc = r.machines.find((m) => m.def.name === "pc");
    expect(pc?.unavailable).toBe(
      "runs an older fleetctl without `director login-check`; upgrade it there to give it work",
    );
    expect(r.skips[0]?.why).toContain(
      "pc runs an older fleetctl without `director login-check`",
    );
    // Mac and ROG still fill.
    expect(r.started.filter((s) => s.machine === "mac")).toHaveLength(8);
    expect(r.started.filter((s) => s.machine === "rog")).toHaveLength(4);
  });

  test("skips a degraded machine and a signed-out class", async () => {
    fleet = await makeStandinFleet({
      degraded: "fan",
      logins: {
        mac: { "claude-code": false, antigravity: true },
        rog: { "claude-code": true, antigravity: false },
        pc: { "claude-code": true, antigravity: false },
      },
    });
    const r = await fleet.pass();
    expect(r.started.some((s) => s.machine === "rog")).toBe(false);
    const mac = r.started.filter((s) => s.machine === "mac");
    expect(mac.filter((s) => s.class === "antigravity")).toHaveLength(5);
    expect(mac.filter((s) => s.class === "opencode")).toHaveLength(3);
    expect(mac.some((s) => s.class === "claude-code")).toBe(false);
    expect(
      r.started.filter((s) => s.machine === "pc" && s.class === "antigravity"),
    ).toHaveLength(0);
  });

  test("run from the PC, the Mac is filled first and its free memory is read there", async () => {
    fleet = await makeStandinFleet({ tasks: 20 });
    // The First Mate (and so the Director) on the PC: the Mac is another machine in the core.
    fleet.deps.self = "pc";
    fleet.machines.push({
      host: "mac",
      id: "mac",
      name: "mac",
      state: "connected",
      target: "mac",
      version: "stand-in",
    });
    const asked: string[] = [];
    fleet.deps.freeGbOn = async (core) => {
      asked.push(core);
      return 40;
    };
    fleet.deps.freeGb = async () => {
      throw new Error("the PC's own memory is not the Mac's");
    };
    const r = await fleet.pass();
    expect(asked).toEqual(["mac"]);
    expect(r.started.slice(0, 8).every((s) => s.machine === "mac")).toBe(true);
    expect(fleet.starts.slice(0, 8).every((s) => s.core === "mac")).toBe(true);
    expect(fleet.starts.filter((s) => s.core === undefined)).toHaveLength(6);
    // ROG and PC full, the Mac has 40 GB free: one more there.
    expect(r.started).toHaveLength(19);
    expect(r.started[18]?.machine).toBe("mac");
  });

  test("a machine whose logins were never checked gets nothing, not even the local route", async () => {
    fleet = await makeStandinFleet({ tasks: 4 });
    fleet.deps.checkHere = async () => {
      throw new Error("no answer");
    };
    fleet.deps.checkOn = async () => ({ error: "no answer" });
    const r = await fleet.pass().catch(() => undefined);
    expect(r?.started ?? []).toHaveLength(0);
    expect(fleet.starts).toHaveLength(0);
  });

  test("a Task naming its machine by Sector name runs there", async () => {
    const d = parseCharter(
      ownerCharter().replace('name = "mac"', 'name = "mac"\ncore = "macos"'),
    ).director as DirectorDef;
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: tasks(1, { machine: "macos" }),
      login: signed(),
    });
    expect(r.starts[0]?.machine).toBe("mac");
  });

  test("a class whose login has not been checked yet is not started", async () => {
    fleet = await makeStandinFleet({ tasks: 2 });
    fleet.deps.checkHere = async () => ({});
    fleet.deps.checkOn = async () => ({ error: "no answer" });
    const r = await fleet.pass();
    // Only the local route (no login check) can start.
    expect(r.started.every((s) => s.slot === "local")).toBe(true);
    expect(r.started[0]?.why).toContain(
      "claude-code on mac waits for its first login check",
    );
  });

  test("a failed start is noted and left alone for a while", async () => {
    fleet = await makeStandinFleet({ tasks: 1 });
    fleet.deps.startTask = async () => ({
      ok: false,
      error: "the berth is taken",
    });
    const r = await fleet.pass();
    expect(r.failed).toHaveLength(1);
    const again = await fleet.pass();
    expect(again.failed).toHaveLength(0);
    expect(again.started).toHaveLength(0);
    const notes = readLedger(ledgerPath(fleet.repo)).records.filter(
      (x) => x.kind === SUPERVISOR_SKIPPED_KIND,
    );
    expect(String(notes[0]?.data?.why)).toContain("the berth is taken");
  });

  test("assigned, held and already-running Tasks are not started", async () => {
    fleet = await makeStandinFleet({ tasks: 3 });
    const { setItem } = await import("../src/plan-store.ts");
    await setItem(fleet.repo, "T1", { assignee: "someone" });
    fleet.terminals.push({
      address: "t99",
      labels: {
        [CLASS_LABEL]: "claude-code",
        [LABEL_ROLE]: "commander",
        [LABEL_SPACEDOCK]: "standin",
        [LABEL_TASK]: "T2",
      },
      state: "live",
    } as unknown as Terminal);
    const r = await fleet.pass();
    expect(r.started.map((s) => s.task.id)).toEqual(["T3"]);
  });

  test("fleetctl director plan shows what would start without starting it", async () => {
    fleet = await makeStandinFleet({ tasks: 2 });
    // The plan reads only the logins already recorded: with none, every machine waits.
    const waiting: string[] = [];
    await runDirectorCommand(["plan"], {
      out: (l) => waiting.push(l),
      err: (l) => waiting.push(l),
      fleetHome: fleet.fleetHome,
      deps: { ...fleet.deps },
    });
    expect(waiting.join("\n")).toContain("mac waits for its first login check");
    // The watcher's checks recorded them.
    const ok = { signedIn: true, detail: "ok", at: "now" };
    writeLoginBook(fleet.fleetHome, {
      machines: Object.fromEntries(
        ["mac", "rog", "pc"].map((m) => [
          m,
          { "claude-code": ok, antigravity: ok },
        ]),
      ),
    });
    const out: string[] = [];
    const code = await runDirectorCommand(["plan"], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      fleetHome: fleet.fleetHome,
      deps: { ...fleet.deps },
    });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("would start");
    expect(fleet.starts).toHaveLength(0);
  });
});
