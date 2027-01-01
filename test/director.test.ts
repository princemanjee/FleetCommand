// The Director (task P10.SS1.SH1.T165): starts ready Tasks within the charter's caps, Mac first.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  makeStandinFleet,
  ownerCharter,
  type StandinFleet,
} from "../scripts/director-standin.ts";
import { CLASS_LABEL } from "../src/adapters.ts";
import { CharterError, parseCharter } from "../src/charter.ts";
import {
  byPriority,
  checkLoginsHere,
  checkLoginsOn,
  countRunning,
  dispatchArgv,
  type LoginCheckError,
  type LoginResult,
  type MachineState,
  machineStates,
  planStarts,
  type ReadyTask,
  readLoginBook,
  readyForDirector,
  spacedockRootOn,
  writeLoginBook,
} from "../src/director.ts";
import type { DirectorDef } from "../src/director-charter.ts";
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

/** The owner's charter with extra lines: model caps (after the caps), a primary, machine keys. */
const charterWith = (o: {
  modelCaps?: string;
  primary?: string;
  rogLocalAllowed?: boolean;
}): DirectorDef => {
  let text = ownerCharter();
  if (o.primary !== undefined)
    text = text.replace(
      "login_check_minutes = 15",
      `login_check_minutes = 15\nprimary = "${o.primary}"`,
    );
  if (o.modelCaps !== undefined)
    text = text.replace(
      "antigravity = 5\n",
      `antigravity = 5\n[director.model_caps]\n${o.modelCaps}\n`,
    );
  if (o.rogLocalAllowed !== undefined)
    text = text.replace(
      'max_local = 1\n\n[[director.machines]]\nname = "pc"',
      `max_local = 1\nlocal_allowed = ${o.rogLocalAllowed}\n\n[[director.machines]]\nname = "pc"`,
    );
  const d = parseCharter(text).director;
  if (d === undefined) throw new Error("no [director]");
  return d;
};

describe("model caps, local_allowed and the main computer", () => {
  const opus = { model: "opus", modelClass: "claude-code" };

  test("the owner's model caps parse", () => {
    const d = charterWith({
      modelCaps: `"claude-code.fable" = 3
"claude-code.opus" = 5
"claude-code.sonnet" = 7
"claude-code.haiku" = 9
"antigravity.carbon" = 1
"antigravity.neon" = 3
"antigravity.hydrogen" = 5`,
    });
    expect(d.model_caps["claude-code.opus"]).toBe(5);
    expect(d.model_caps["antigravity.hydrogen"]).toBe(5);
  });

  test("a model cap above its class cap is refused, with the key named", () => {
    let problems: string[] = [];
    try {
      charterWith({ modelCaps: '"claude-code.opus" = 16' });
    } catch (e) {
      if (e instanceof CharterError) problems = e.problems;
    }
    expect(problems.join("\n")).toContain(
      'director.model_caps."claude-code.opus"',
    );
    expect(problems.join("\n")).toContain("claude-code cap");
  });

  test("a model cap key with no class is refused", () => {
    let problems: string[] = [];
    try {
      charterWith({ modelCaps: "opus = 2" });
    } catch (e) {
      if (e instanceof CharterError) problems = e.problems;
    }
    expect(problems.join("\n")).toContain('director.model_caps."opus"');
  });

  test("a primary that is not a listed machine is refused", () => {
    expect(() => charterWith({ primary: "laptop" })).toThrow(
      /director.primary/,
    );
  });

  test("with opus capped at 5 and 5 Opus agents running, the next Opus Task is not started, and says why", () => {
    const d = charterWith({ modelCaps: '"claude-code.opus" = 5' });
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: { "claude-code": 5 },
      modelTotals: { "claude-code.opus": 5 },
      tasks: [
        ...tasks(1, opus),
        ...tasks(1, { id: "S1", model: "sonnet", modelClass: "claude-code" }),
      ],
      login: signed(),
    });
    expect(r.skips.map((s) => s.task.id)).toEqual(["T1"]);
    expect(r.skips[0]?.why).toContain(
      "claude-code.opus is at its model cap (5 of 5)",
    );
    // Sonnet has no cap here, so it still starts.
    expect(r.starts.map((s) => s.task.id)).toEqual(["S1"]);
  });

  test("starts count toward the model cap inside one pass", () => {
    const d = charterWith({ modelCaps: '"claude-code.opus" = 2' });
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: tasks(4, opus),
      login: signed(),
    });
    // Two Opus start; the other two wait (they are not moved to Antigravity).
    expect(r.starts).toHaveLength(2);
    expect(r.starts.every((s) => s.class === "claude-code")).toBe(true);
    expect(r.skips.map((s) => s.task.id)).toEqual(["T3", "T4"]);
  });

  test("countRunning counts agents per model cap, by the model label or a full model name", () => {
    const d = charterWith({ modelCaps: '"claude-code.opus" = 5' });
    const term = (i: number, model: string): Terminal =>
      ({
        address: `t${i}`,
        state: "working",
        labels: {
          [CLASS_LABEL]: "claude-code",
          [LABEL_ROLE]: "commander",
          "fleet.model": model,
        },
      }) as unknown as Terminal;
    const r = countRunning(
      [term(1, "opus"), term(2, "claude-opus-4-1"), term(3, "sonnet")],
      d,
      "mac",
    );
    expect(r.modelTotals).toEqual({ "claude-code.opus": 2 });
  });

  test("a machine with local_allowed = false gets no local agent", () => {
    const d = charterWith({ rogLocalAllowed: false });
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: tasks(20),
      login: signed(),
    });
    expect(fill(r.starts)["rog local"]).toBeUndefined();
    expect(fill(r.starts)["rog cloud"]).toBe("3");
    expect(fill(r.starts)["pc local"]).toBe("1");
    expect(r.skips.at(-1)?.why).toContain("rog has local_allowed = false");
  });

  test("with primary = pc, a Task that would go to the PC goes to the ROG", () => {
    const d = charterWith({ primary: "pc" });
    // The Mac is full: the next Task would go to the ROG, and the PC (main computer) gets none.
    const ms = machinesOf(d, {
      mac: { running: { cloud: 5, local: 3 } },
      rog: { running: { cloud: 3, local: 1 } },
    });
    const r = planStarts({
      def: d,
      machines: ms,
      classTotals: {},
      tasks: tasks(2),
      login: signed(),
    });
    expect(r.starts).toHaveLength(0);
    expect(r.skips[0]?.why).toContain(
      "pc is the owner's main computer; its share goes to rog",
    );
    // The ROG has room again: the PC's Task goes there.
    const r2 = planStarts({
      def: d,
      machines: machinesOf(d, { mac: { running: { cloud: 5, local: 3 } } }),
      classTotals: {},
      tasks: tasks(6),
      login: signed(),
    });
    expect(r2.starts.every((s) => s.machine === "rog")).toBe(true);
    expect(r2.starts).toHaveLength(4);
  });

  test("with primary = rog, its share goes to the PC; with primary = mac, the Mac gets none", () => {
    const d = charterWith({ primary: "rog" });
    const r = planStarts({
      def: d,
      machines: machinesOf(d, { mac: { running: { cloud: 5, local: 3 } } }),
      classTotals: {},
      tasks: tasks(8),
      login: signed(),
    });
    expect(r.starts.every((s) => s.machine === "pc")).toBe(true);
    const m = planStarts({
      def: charterWith({ primary: "mac" }),
      machines: machinesOf(charterWith({ primary: "mac" })),
      classTotals: {},
      tasks: tasks(2),
      login: signed(),
    });
    expect(m.starts.every((s) => s.machine !== "mac")).toBe(true);
    expect(m.starts[0]?.machine).toBe("rog");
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

  test("Start work NOW goes before what is authorized: the latest press first, one press in the plan's order", () => {
    const early = "2026-12-31T10:00:00.000Z";
    const late = "2026-12-31T11:00:00.000Z";
    const t = [
      { ...tasks(1)[0], id: "A", priority: "urgent" },
      { ...tasks(1)[0], id: "B", priority: "urgent", authorized: true },
      {
        ...tasks(1)[0],
        id: "C",
        priority: "urgent",
        authorized: true,
        first: { at: early, place: 1 },
      },
      {
        ...tasks(1)[0],
        id: "D",
        priority: "urgent",
        authorized: true,
        first: { at: late, place: 9 },
      },
      {
        ...tasks(1)[0],
        id: "E",
        priority: "low",
        authorized: true,
        first: { at: late, place: 8 },
      },
    ] as ReadyTask[];
    expect(byPriority(t).map((x) => x.id)).toEqual(["E", "D", "C", "B", "A"]);
  });
});

describe("a template's route ladder (task P29.SS4.SH1.T1)", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "fc-director-route-")));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".fleet", "agents"), { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: root });
  const template = (slug: string, extra: string) =>
    writeFileSync(
      join(root, ".fleet", "agents", `${slug}.toml`),
      `slug = "${slug}"
rank = "commander"
role = "R."
class = "claude-code"
model = "opus"
effort = "medium"
skills = ["stand-in"]
${extra}
[tools]
allow = ["Read", "Edit"]
mcp = []

[done]
steps = "Report."
`,
    );
  template("plain", "");
  template("laddered", 'routes = ["claude-code:sonnet", "claude-code:haiku"]');

  const ready = (agent: string, extra: Record<string, unknown> = {}) =>
    readyForDirector(
      {
        items: [
          {
            id: "T1",
            level: "task",
            parent: null,
            title: "t",
            desc: "",
            status: "todo",
            after: [],
            priority: "normal",
            agent,
            ...extra,
          },
        ],
      } as unknown as Parameters<typeof readyForDirector>[0],
      "s",
      root,
      () => false,
    );

  test("a template with no routes is read exactly as before", () => {
    const [t] = ready("plain");
    expect(t).toMatchObject({ model: "opus", modelClass: "claude-code" });
    expect(t?.namesClass).toBeUndefined();
    expect(t?.askedModel).toBeUndefined();
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: {},
      tasks: ready("plain"),
      login: signed(),
    });
    expect(r.starts[0]).toMatchObject({ class: "claude-code" });
    expect(r.starts[0]?.model).toBeUndefined();
  });

  test("a laddered template asks for its step's class and model", () => {
    expect(ready("laddered")[0]).toMatchObject({
      model: "sonnet",
      modelClass: "claude-code",
      namesClass: "claude-code",
      askedModel: "sonnet",
    });
  });

  test("a prepared model is used on the template's own class, not the step's", () => {
    template("elsewhere", 'routes = ["opencode:omniroute/qwen3-coder"]');
    const [t] = ready("elsewhere", { prepared: { model: "sonnet" } });
    expect(t).toMatchObject({
      model: "sonnet",
      modelClass: "claude-code",
      namesClass: "claude-code",
      askedModel: "sonnet",
    });
  });

  test("a step whose class is at its cap waits, and takes no other class", () => {
    const d = def();
    const r = planStarts({
      def: d,
      machines: machinesOf(d),
      classTotals: { "claude-code": d.caps["claude-code"] as number },
      tasks: ready("laddered"),
      login: signed(),
    });
    expect(r.starts).toEqual([]);
    expect(r.skips[0]?.why).toContain("claude-code at its cap");
  });
});

describe("a builder's or reviewer's Task never takes the local fallback (T44)", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "fc-director-build-")));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  spawnSync("git", ["init", "-q"], { cwd: root });

  const ready = (extra: Record<string, unknown> = {}) =>
    readyForDirector(
      {
        items: [
          {
            id: "T1",
            level: "task",
            parent: null,
            title: "t",
            desc: "",
            status: "todo",
            after: [],
            priority: "normal",
            ...extra,
          },
        ],
      } as unknown as Parameters<typeof readyForDirector>[0],
      "s",
      root,
      () => false,
    );

  /** The Mac over its cloud minimum with no local agent, as on 1 Jan 08:28; the other machines full. */
  const plan = (list: ReadyTask[], freeGb: number) => {
    const d = def();
    return planStarts({
      def: d,
      machines: machinesOf(d, {
        mac: { running: { cloud: 11, local: 0 }, freeGb },
        rog: { running: { cloud: 3, local: 1 } },
        pc: { running: { cloud: 5, local: 1 } },
      }),
      classTotals: {},
      tasks: list,
      login: signed(),
    });
  };

  const kinds: [string, Record<string, unknown>][] = [
    ["a builder's", { agent: "builder" }],
    ["a reviewer's", { agent: "security-review" }],
    ["an unassigned build", {}],
    ["a back-end agent's", { agent: "back-end" }],
  ];
  for (const [who, extra] of kinds) {
    test(`${who} Task starts on Claude when memory allows and waits when it does not`, () => {
      expect(plan(ready(extra), 64).starts[0]).toMatchObject({
        machine: "mac",
        class: "claude-code",
        slot: "cloud",
      });
      const waits = plan(ready(extra), 8);
      expect(waits.starts).toEqual([]);
      expect(waits.skips[0]?.why).toContain("mac has 8.0 GB free, under 16");
      expect(waits.skips[0]?.why).toContain(
        "never takes the local fallback route",
      );
      expect(waits.skips[0]?.cause).toBeUndefined();
    });
  }

  test("a Task that names the local class keeps it", () => {
    const list = ready({ agent: "builder", detail: { class: "opencode" } });
    expect(plan(list, 8).starts[0]).toMatchObject({
      class: "opencode",
      slot: "local",
    });
  });

  test("a scout Task that is no review still takes the fallback route", () => {
    expect(plan(ready({ agent: "code-search" }), 64).starts[0]).toMatchObject({
      class: "opencode",
      slot: "local",
    });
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

  test("a start on another machine runs that machine's fleetctl with the root it registered", () => {
    expect(() =>
      dispatchArgv(
        {
          core: "rog",
          start: {
            task: tasks(1)[0] as ReadyTask,
            machine: "rog",
            class: "opencode",
            slot: "local",
            why: "x",
          },
        },
        "/nowhere",
      ),
    ).toThrow("a start on rog needs the folder rog registered for s");
    const argv = dispatchArgv(
      {
        core: "rog",
        root: "C:\\Code\\GitHub\\s",
        start: {
          task: tasks(1)[0] as ReadyTask,
          machine: "rog",
          class: "opencode",
          model: "omniroute/qwen3-coder",
          slot: "local",
          why: "x",
        },
      },
      "/nowhere",
    );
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
  });
});

describe("a Director pass in a throwaway home", () => {
  let fleet: StandinFleet | undefined;
  afterEach(() => {
    fleet?.cleanup();
    fleet = undefined;
  });

  test("fills the machines, notes each start, and starts the next Task when one finishes", async () => {
    fleet = await makeStandinFleet({ scouts: true });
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

  test("skips a degraded machine and a signed-out class", async () => {
    fleet = await makeStandinFleet({
      scouts: true,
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
    fleet = await makeStandinFleet({ tasks: 20, scouts: true });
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
    fleet = await makeStandinFleet({ tasks: 4, scouts: true });
    fleet.deps.checkHere = async () => {
      throw new Error("no answer");
    };
    fleet.deps.checkOn = async () => ({ error: "no answer" });
    const r = await fleet.pass().catch(() => undefined);
    expect(r?.started ?? []).toHaveLength(0);
    expect(fleet.starts).toHaveLength(0);
  });

  test("a machine whose store has no antigravity sign-in gets one chat line a day and no AGY work (T185, T229)", async () => {
    fleet = await makeStandinFleet({ tasks: 2 });
    const lines: string[] = [];
    fleet.deps.postOwner = async (l: string) => {
      lines.push(l);
    };
    const out = {
      signedIn: false,
      state: "signed-out",
      detail: "no Antigravity sign-in in the login Keychain",
      at: "",
    };
    fleet.deps.checkHere = async () => ({
      "claude-code": { signedIn: true, detail: "ok", at: "" },
      antigravity: out,
    });
    fleet.deps.checkOn = async () => ({
      "claude-code": { signedIn: true, detail: "ok", at: "" },
      antigravity: out,
    });
    const r = await fleet.pass();
    expect(r.started.some((s) => s.class === "antigravity")).toBe(false);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => l.includes("run agy in a terminal"))).toBe(true);
    expect(lines.some((l) => l.includes("--code"))).toBe(false);
    const first = lines.length;
    await fleet.pass();
    expect(lines.length).toBe(first);
  });

  test("an older fleetctl's file-only 'not signed in' posts no line and holds no AGY work back (T229)", async () => {
    fleet = await makeStandinFleet({ tasks: 2 });
    const lines: string[] = [];
    fleet.deps.postOwner = async (l: string) => {
      lines.push(l);
    };
    const old = {
      signedIn: false,
      detail: "not signed in (no worker sign-in file; agy was not started)",
      at: "",
    };
    fleet.deps.checkHere = async () => ({
      "claude-code": { signedIn: true, detail: "ok", at: "" },
      antigravity: old,
    });
    fleet.deps.checkOn = async () => ({
      "claude-code": { signedIn: true, detail: "ok", at: "" },
      antigravity: old,
    });
    await fleet.pass();
    expect(lines).toEqual([]);
    const book = readLoginBook(fleet.fleetHome);
    const machines = Object.values(book.machines);
    expect(machines.length).toBeGreaterThan(0);
    for (const m of machines)
      expect(m.antigravity).toMatchObject({ signedIn: true, state: "unknown" });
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
    fleet = await makeStandinFleet({ tasks: 2, scouts: true });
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

// Task P10.SS1.SH1.T169: a start on another machine uses the folder that machine registered.
describe("a start on another machine uses that machine's registered project folder", () => {
  let fleet: StandinFleet | undefined;
  afterEach(() => {
    fleet?.cleanup();
    fleet = undefined;
  });

  const lsOut = (entries: Record<string, unknown>[]) =>
    JSON.stringify(entries, null, 2);

  test("spacedockRootOn reads the path from the machine's own spacedock ls", async () => {
    const seen: string[][] = [];
    const r = await spacedockRootOn("rog", "FleetCommand", async (argv) => {
      seen.push(argv);
      return {
        code: 0,
        out: lsOut([
          { name: "other", path: "C:\\Code\\other", exists: true },
          {
            name: "FleetCommand",
            path: "C:\\Code\\GitHub\\FleetCommand",
            portable: "~/Code/GitHub/FleetCommand",
            exists: true,
          },
        ]),
      };
    });
    expect(r).toEqual({ root: "C:\\Code\\GitHub\\FleetCommand" });
    const argv = seen[0] as string[];
    const at = argv.indexOf("--fleet");
    expect(argv.slice(at)).toEqual([
      "--fleet",
      "rog",
      "spacedock",
      "ls",
      "--json",
    ]);
  });

  test("the name matches whatever its case, and output around the list is ignored", async () => {
    const r = await spacedockRootOn("rog", "fleetcommand", async () => ({
      code: 0,
      out: `a warning line\n${lsOut([{ name: "FleetCommand", path: "C:\\Code\\GitHub\\FleetCommand", exists: true }])}\n`,
    }));
    expect(r).toEqual({ root: "C:\\Code\\GitHub\\FleetCommand" });
  });

  test("a project the machine has not registered is a plain error, never a guessed path", async () => {
    const r = await spacedockRootOn("rog", "FleetCommand", async () => ({
      code: 0,
      out: lsOut([{ name: "other", path: "C:\\Code\\other", exists: true }]),
    }));
    expect(r).toEqual({
      error:
        "rog has no project named FleetCommand registered (fleetctl --fleet rog spacedock ls)",
    });
  });

  test("a registered folder that is missing there is a plain error", async () => {
    const r = await spacedockRootOn("rog", "FleetCommand", async () => ({
      code: 0,
      out: lsOut([{ name: "FleetCommand", path: "C:\\gone", exists: false }]),
    }));
    expect(r).toEqual({
      error:
        "rog has FleetCommand registered at C:\\gone, but that folder is missing there",
    });
  });

  test("no answer from the machine is a plain error", async () => {
    const r = await spacedockRootOn("rog", "FleetCommand", async () => ({
      code: null,
      out: "",
    }));
    expect(r).toEqual({
      error:
        "could not read rog's projects: fleetctl --fleet rog spacedock ls ended with a time-out",
    });
  });

  test("dispatchArgv uses the folder the machine gave, as it gave it", () => {
    const argv = dispatchArgv(
      {
        core: "rog",
        root: "C:\\Code\\GitHub\\FleetCommand",
        start: {
          task: tasks(1)[0] as ReadyTask,
          machine: "rog",
          class: "claude-code",
          slot: "cloud",
          why: "x",
        },
      },
      "/nowhere",
    );
    expect(argv[argv.indexOf("--root") + 1]).toBe(
      "C:\\Code\\GitHub\\FleetCommand",
    );
  });

  test("a pass starts on a stand-in Windows machine with its project on C:", async () => {
    fleet = await makeStandinFleet({
      tasks: 20,
      remoteRoots: {
        rog: "C:\\Code\\GitHub\\standin",
        pc: "D:\\work\\standin",
      },
    });
    const r = await fleet.pass();
    expect(r.failed).toHaveLength(0);
    const rog = fleet.starts.filter((s) => s.core === "rog");
    const pc = fleet.starts.filter((s) => s.core === "pc");
    expect(rog.length).toBeGreaterThan(0);
    expect(pc.length).toBeGreaterThan(0);
    for (const s of rog) {
      expect(s.root).toBe("C:\\Code\\GitHub\\standin");
      const argv = dispatchArgv(s, fleet.fleetHome);
      expect(argv[argv.indexOf("--root") + 1]).toBe(
        "C:\\Code\\GitHub\\standin",
      );
      expect(argv.join(" ")).not.toContain("~/");
    }
    for (const s of pc) expect(s.root).toBe("D:\\work\\standin");
    // Starts here keep this machine's folder.
    for (const s of fleet.starts.filter((x) => x.core === undefined))
      expect(s.root).toBeUndefined();
  });

  test("a machine that has not registered the project gets a failed start that says so", async () => {
    fleet = await makeStandinFleet({
      tasks: 20,
      remoteRoots: { pc: "D:\\work\\standin" },
    });
    const r = await fleet.pass();
    const rog = r.failed.filter((f) => f.start.machine === "rog");
    expect(rog.length).toBeGreaterThan(0);
    expect(rog[0]?.error).toBe(
      "rog has no project named standin registered (fleetctl --fleet rog spacedock ls)",
    );
    expect(fleet.starts.some((s) => s.core === "rog")).toBe(false);
  });

  test("checkLoginsOn names an older build without director login-check plainly", async () => {
    for (const out of [
      "Usage: fleetctl director plan [--json] | director pass [--json]",
      "fleetctl: unknown command director\nUsage: fleetctl <command>",
    ]) {
      const r = await checkLoginsOn("rog", async () => ({ code: 1, out }));
      expect(r).toEqual({
        error:
          "runs an older fleetctl without 'director login-check'; update fleetctl there",
        olderBuild: true,
      });
    }
  });

  test("a machine on an older build gets nothing, with that as the plain reason", async () => {
    fleet = await makeStandinFleet({ tasks: 20 });
    const ok = { signedIn: true, detail: "x", at: "" };
    const older: LoginCheckError = {
      error:
        "runs an older fleetctl without 'director login-check'; update fleetctl there",
      olderBuild: true,
    };
    const fine: Record<string, LoginResult> = {
      "claude-code": ok,
      antigravity: ok,
    };
    fleet.deps.checkOn = async (core) => (core === "rog" ? older : fine);
    const r = await fleet.pass();
    expect(fleet.starts.some((s) => s.core === "rog")).toBe(false);
    expect(r.machines.find((m) => m.def.name === "rog")?.unavailable).toBe(
      "runs an older fleetctl without 'director login-check'; update fleetctl there",
    );
  });
});

// Task P10.SS1.SH1.T173: the login check finds claude where dispatch finds it (bug B21). A Mac
// core started by launchd has PATH /usr/bin:/bin:/usr/sbin:/sbin, so a bare `claude` is missed.
describe("checkLoginsHere finds claude the way dispatch does", () => {
  const at = () => new Date("2026-12-19T15:40:00Z");
  const loginPath = "/opt/owner/.local/bin:/opt/homebrew/bin:/usr/bin:/bin";

  test("runs the resolved claude, with the owner's PATH, and reads it signed in", async () => {
    const calls: { argv: string[]; env?: Record<string, string> }[] = [];
    const run = async (
      argv: string[],
      _t: number,
      opts?: { env?: Record<string, string> },
    ) => {
      calls.push({ argv, ...(opts?.env ? { env: opts.env } : {}) });
      if (argv[0] === "/opt/owner/.local/bin/claude")
        return { code: 0, out: '{"loggedIn":true,"authMethod":"claude.ai"}' };
      if (argv.includes("antigravity"))
        return { code: 0, out: '{"signedIn":true,"detail":"ok"}' };
      return { code: 127, out: "spawn claude ENOENT" };
    };
    const find = (p: string) => ({
      path: p === "claude" ? "/opt/owner/.local/bin/claude" : null,
      pathEnv: loginPath,
    });
    const r = await checkLoginsHere(run, at, find);
    expect(r["claude-code"]?.signedIn).toBe(true);
    const c = calls.find((x) => x.argv.includes("auth"));
    expect(c?.argv).toEqual([
      "/opt/owner/.local/bin/claude",
      "auth",
      "status",
      "--json",
    ]);
    expect(c?.env?.PATH).toBe(loginPath);
  });

  test("says signed out only when dispatch would not find claude either", async () => {
    const calls: string[][] = [];
    const run = async (argv: string[]) => {
      calls.push(argv);
      if (argv.includes("antigravity"))
        return { code: 0, out: '{"signedIn":false,"detail":"no"}' };
      return { code: 127, out: "spawn claude ENOENT" };
    };
    const find = () => ({ path: null, pathEnv: loginPath });
    const r = await checkLoginsHere(run, at, find);
    expect(r["claude-code"]?.signedIn).toBe(false);
    expect(r["claude-code"]?.detail).toContain(
      "the claude program was not found",
    );
    expect(r["claude-code"]?.detail).toContain("/opt/owner/.local/bin");
    expect(calls.some((a) => a.includes("auth"))).toBe(false);
  });
});
