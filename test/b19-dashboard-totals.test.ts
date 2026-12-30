// P10.SS1.SH1.T23, bug B19: "why do the two machines show different totals on the dashboard". The Dashboard was
// rendered through the stub harness as each machine sees it (2 Dec 2026, real data, no window); 11 of its 13
// figures differed. The causes, each with a test here that fails without its fix:
// 1. The fleet selector's choice is saved on each machine. The PC's was "This fleet", the Mac's "All fleets", and
//    the Dashboard (which has no selector) followed it: ~$994 this week on the PC, ~$1,124 on the Mac.
// 2. While the first fleet listing was being read, a second caller got a list naming this fleet only, so for the
//    first 30 seconds "All fleets" was this machine alone (the Mac: ~$0.57 today of ~$69).
// 3. The failure log is on one machine; the other showed a dash for Dollars wasted.
// 4. A project cloned on both machines has two plan files; each machine counted its own copy of a task first
//    (8 blocked on the PC, 13 on the Mac).
// 5. A machine reads another machine's ledger as its last 300 records only, so an older message needed the
//    Fleet Admiral on its own machine alone (Needs you 20 and 19), and the Activity chart counted fewer events.
// The same command in PowerShell and zsh: bun test test/b19-dashboard-totals.test.ts
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { LedgerRecord } from "../src/ledger.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { eventsForScreen } from "../src/screen-helpers.ts";
import {
  planWrittenAt,
  SNAPSHOT_OLDER_DAYS,
  snapshotParts,
} from "../src/screen-snapshot.ts";
import {
  type ExecResult,
  resetSharedStore,
  setExecHandler,
  setHomes,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, dir, f)).href);

// ------------------------------------------------------------ two machines, one fleet
type Side = "pc" | "mac";
const NAME: Record<Side, string> = {
  pc: "prince-desktop",
  mac: "macstudios-mac-studio",
};
const zero = { requests: 0, input: 0, output: 0, cost_usd: 0 };
const ok = (v: unknown): ExecResult => ({
  code: 0,
  stdout: JSON.stringify(v),
  stderr: "",
});
const fail = (text: string): ExecResult => ({
  code: 1,
  stdout: "",
  stderr: text,
});

/**
 * What each machine's fleetctl answers, and a fake fleetctl for the machine `viewer`: a plain command is the
 * viewer's own, `--fleet <name>` the other machine's, exactly as the two real machines answer each other.
 */
function fleetOf(viewer: Side, day: string, calls: string[] = []) {
  const usage: Record<Side, unknown> = {
    pc: {
      days: [
        {
          day,
          agents: {
            claude: { input: 400, output: 600, cacheRead: 9000, costUsd: 68 },
          },
        },
      ],
    },
    mac: {
      days: [
        {
          day,
          agents: {
            claude: { input: 100, output: 100, cacheRead: 800, costUsd: 2 },
          },
        },
      ],
    },
  };
  const panel = {
    day,
    total: zero,
    week: { since: day, until: day, total: zero },
    month: { since: day, until: day, total: zero },
    by: { spacedock: [], ship: [], rank: [], task: [] },
    ships: [],
    agents: [],
  };
  const history = (cost: number, since: string) => ({
    since,
    until: day,
    total: { tokens: 1000, cost_usd: cost },
    sources: [{ id: "session-logs:claude", label: "logs", counted: true }],
  });
  const log = {
    total: 4268.9,
    logTotal: 4268.9,
    count: 445,
    costed: 400,
    newest: { date: "2026-12-02 04:39", amount: 3 },
    entries: [],
    file: "W:/log/FAILURE-LOG.md",
  };
  const answer: Record<Side, (a: string[]) => ExecResult> = {
    pc: (a) =>
      a[0] === "spend" && a[1] === "panel"
        ? ok(panel)
        : a[0] === "spend"
          ? ok(history(4900, "2023-09-18"))
          : a[0] === "usage"
            ? ok(usage.pc)
            : a[0] === "waste"
              ? ok(log)
              : fail("not answered"),
    mac: (a) =>
      a[0] === "spend" && a[1] === "panel"
        ? // The Mac's keychain cannot be read from a program with no window (task P10.SS1.SH1.T5).
          fail(
            "fleetctl spend panel: User interaction is not allowed. (code: -25308)",
          )
        : a[0] === "spend"
          ? ok(history(3800, "2026-10-11"))
          : a[0] === "usage"
            ? ok(usage.mac)
            : a[0] === "waste"
              ? ok({
                  total: 0,
                  count: 0,
                  costed: 0,
                  newest: null,
                  entries: [],
                  file: null,
                  note: "no failure log on this machine",
                })
              : fail("not answered"),
  };
  const other: Side = viewer === "pc" ? "mac" : "pc";
  return async (_command: string, args: string[] = []) => {
    let a = args.map(String);
    let who: Side = viewer;
    // FleetView names the other fleet before the command or after its words.
    const at = a.indexOf("--fleet");
    if (at >= 0) {
      if (a[at + 1] !== NAME[other]) return fail(`no fleet ${a[at + 1]}`);
      who = other;
      a = [...a.slice(0, at), ...a.slice(at + 2)];
    }
    calls.push(`${who}: ${a.join(" ")}`);
    if (a[0] === "fleet" && a[1] === "ls")
      return who === viewer
        ? ok({
            fleets: [
              { name: "local", local: true, reachable: true, compatible: true },
              {
                name: NAME[other],
                local: false,
                reachable: true,
                compatible: true,
              },
            ],
            unreachable: [],
          })
        : fail("not asked of the other machine");
    if (a[0] === "spacedock" && a[1] === "ls") return ok([]);
    return answer[who](a);
  };
}

// What the mod keeps between draws lives on globalThis: emptied, so one process can be each machine in turn.
function forget(fleetsel: Mod) {
  const g = globalThis as unknown as Record<
    string,
    Record<string, unknown> | undefined
  >;
  for (const k of [
    "__fvSpend",
    "__fvSpendAll",
    "__fvSpendHist",
    "__fvSpendHistAll",
  ])
    if (g[k])
      Object.assign(g[k], {
        panel: null,
        hist: null,
        err: null,
        at: 0,
        loading: 0,
        sel: null,
        logs: null,
        logsWeek: null,
        logsMonth: null,
        outside: null,
        outsideWeek: null,
        outsideMonth: null,
        outsideKey: null,
        outsideAt: 0,
        outsideRaw: null,
        fleets: null,
        unread: null,
        missing: null,
      });
  if (g.__fvFleetList)
    Object.assign(g.__fvFleetList, {
      at: 0,
      busy: 0,
      flight: null,
      choices: fleetsel.fleetChoices(null),
    });
  if (g.__fvWaste)
    Object.assign(g.__fvWaste, {
      rep: null,
      err: null,
      at: 0,
      next: 0,
      fails: 0,
      mark: null,
      statAt: 0,
      busy: 0,
    });
}
// A cx whose spawned reads can be waited for.
function context() {
  const pending: Promise<unknown>[] = [];
  const cx = {
    spawn: (fn: (c: unknown) => Promise<unknown>) => {
      pending.push(Promise.resolve(fn(cx)).catch(() => {}));
    },
    notify() {},
  };
  const settle = async () => {
    while (pending.length) await pending.shift();
  };
  return { cx, settle };
}

describe("B19: the Dashboard's totals are the same on the PC and the Mac (P10.SS1.SH1.T23)", () => {
  let spend: Mod;
  let fleetsel: Mod;
  let waste: Mod;
  let dash: Mod;
  let day: string;
  beforeAll(async () => {
    resetSharedStore();
    fleetsel = await load("fleetsel.js");
    spend = await load("spendview.js");
    waste = await load("waste.js");
    dash = await load("dashboard.js");
    day = spend.localDay();
  });
  afterAll(() => {
    resetSharedStore();
    forget(fleetsel);
    setHomes({ home: null });
  });

  // The machine `viewer`, with the fleet selector's choice as that machine had it on 2 Dec 2026: "This fleet" on
  // the PC, none on the Mac (which is "All fleets"). Since bug B27 a one-fleet choice lasts one session, so the PC's
  // is chosen in this session here.
  const become = (viewer: Side, calls: string[] = []) => {
    resetSharedStore();
    forget(fleetsel);
    spend.forgetKeptMoney(); // another machine's window
    if (viewer === "pc") fleetsel.setSelectedFleet("local");
    // The mod names this machine by its system when no fleet name is known, so each side gets its own home folder;
    // otherwise the "PC" read its own log as the host's ("log on Mac" on the Mac; task P10.SS1.SH1.T106).
    setHomes({ home: viewer === "pc" ? "C:\\Users\\p" : "/Users/p" });
    setExecHandler(fleetOf(viewer, day, calls));
  };
  const moneyOf = async (viewer: Side) => {
    become(viewer);
    const { cx, settle } = context();
    spend.ensureSpend(cx, true);
    await settle();
    spend.ensureHistory(cx, true);
    await settle();
    return spend.moneyLine() as string;
  };

  it("cause 1: the money is the whole fleet's on both, whatever fleet selector each machine saved", async () => {
    const pc = await moneyOf("pc");
    const mac = await moneyOf("mac");
    // $68 on the PC and $2 on the Mac that day; $4,900 and $3,800 since the first record.
    expect(pc).toBe(
      "~$70.00 TODAY · ~$70.00 THIS WEEK · ~$70.00 THIS MONTH · ~$8700 SINCE 18 SEP 2023",
    );
    expect(mac).toBe(pc);
  });

  it("cause 1: the Spend page, which has the selector on it, still follows the selector", async () => {
    become("pc");
    const { cx, settle } = context();
    spend.ensureSpend(cx);
    await settle();
    expect(spend.spendTile().value).toBe("~$68.00");
    expect(spend.spendTile().sub).toContain("Mac not counted");
  });

  it("cause 1: Tokens today counts every reachable fleet with the selector on This fleet", async () => {
    become("pc");
    const choices = await fleetsel.loadFleetChoices();
    expect(fleetsel.targetFleets(fleetsel.selectedFleet(), choices)).toEqual([
      "local",
    ]);
    expect([...dash.usageFleets(choices)].sort()).toEqual(
      ["local", NAME.mac].sort(),
    );
  });

  it("cause 2: a second caller during the first fleet listing waits for it", async () => {
    become("mac");
    const [first, second] = await Promise.all([
      fleetsel.loadFleetChoices(),
      fleetsel.loadFleetChoices(),
    ]);
    const names = (c: Array<{ value: string }>) => c.map((x) => x.value);
    // Task P10.SS1.SH1.T93: one order of fleets, by name ("This fleet" when no machine name is known), then all.
    expect(names(first)).toEqual([NAME.pc, "local", "all"]);
    expect(names(second)).toEqual([NAME.pc, "local", "all"]);
  });

  it("cause 2: the Dashboard's first spend read on the Mac covers both machines", async () => {
    become("mac");
    const { cx, settle } = context();
    // The Dashboard asks for the fleets twice in one draw: for the tokens, then for the spend.
    const tokens = fleetsel.loadFleetChoices();
    spend.ensureSpend(cx, true);
    await tokens;
    await settle();
    expect(spend.spendTile(spend.wholeSpend()).value).toBe("~$70.00");
  });

  it("cause 3: a machine with no failure log shows the log of the machine that has it", async () => {
    const tileOf = async (viewer: Side) => {
      become(viewer);
      const { cx, settle } = context();
      waste.ensureWaste(cx);
      await settle();
      return waste.wasteTile() as { value: string; sub: string };
    };
    const pc = await tileOf("pc");
    const mac = await tileOf("mac");
    expect(pc.value).toBe("$4,268.90");
    expect(mac.value).toBe(pc.value);
    // Both say whose log it is, the PC too (task P10.SS1.SH1.T93: the same tile on every machine).
    expect(pc.sub).toBe(
      "445 failures · newest 2026-12-02 04:39 $3.00 · log on PC",
    );
    expect(mac.sub).toBe(pc.sub);
  });

  it("cause 3: a machine that has the log asks no other machine, and a log elsewhere is read each minute", async () => {
    const calls: string[] = [];
    become("pc", calls);
    const { cx, settle } = context();
    waste.ensureWaste(cx);
    await settle();
    expect(calls.filter((c) => c.endsWith("waste --json"))).toEqual([
      "pc: waste --json",
    ]);
    expect(
      waste.nextWasteRead(1000, { ok: true, fails: 0, remote: true }),
    ).toBe(1000 + waste.WASTE_REMOTE_EVERY);
  });
});

describe("B19: one copy of a task counts, the same one on both machines (P10.SS1.SH1.T23)", () => {
  let lib: Mod;
  beforeAll(async () => {
    resetSharedStore();
    lib = await load("lib.js");
  });
  // wipEout on 2 Dec 2026: the PC's plan was written that morning, the Mac's on 25 Nov.
  const pcTasks = [
    { id: "E4.T2", title: "Static build", status: "todo" },
    {
      id: "E4.T5",
      title: "Privacy policy",
      status: "done",
      completed: "2026-12-02T02:26:55.833Z",
    },
    { id: "E4.T6", title: "Test devices", status: "blocked" },
  ];
  const macTasks = [
    { id: "E4.T2", title: "Static build", status: "blocked" },
    { id: "E4.T5", title: "Privacy policy", status: "blocked" },
    { id: "P1.T2", title: "Captain calls", status: "blocked" },
  ];
  const copies = (viewer: Side, planAt: boolean) => {
    const copy = (owner: Side, tasks: unknown[], at: string) => ({
      slug: `${owner === viewer ? "local" : NAME[owner]}:wipEout`,
      fleet: owner === viewer ? "local" : NAME[owner],
      name: "wipEout",
      tasks,
      planAt: planAt ? at : null,
    });
    const pc = copy("pc", pcTasks, "2026-12-02T07:29:00.000Z");
    const mac = copy("mac", macTasks, "2026-11-25T08:59:00.000Z");
    // Each machine lists its own spacedocks first.
    return viewer === "pc" ? [pc, mac] : [mac, pc];
  };
  const counted = (projects: unknown[]) => {
    const s = lib.taskSets(projects);
    const ids = (list: Array<{ x: { id: string } }>) =>
      list.map((i) => i.x.id).sort();
    return { open: s.open, blocked: ids(s.blocked), todo: ids(s.todo) };
  };

  it("cause 4: the copy whose plan was written last counts, whichever machine lists first", () => {
    const want = { open: 3, blocked: ["E4.T6", "P1.T2"], todo: ["E4.T2"] };
    expect(counted(copies("pc", true))).toEqual(want);
    expect(counted(copies("mac", true))).toEqual(want);
  });

  it("cause 4: with no plan time (an older fleetctl) the two machines still count the same copy", () => {
    const pc = counted(copies("pc", false));
    expect(counted(copies("mac", false))).toEqual(pc);
    // The task finished on 2 Dec is done, not blocked.
    expect(pc.blocked).not.toContain("E4.T5");
  });

  it("cause 4: the copy that counts says which machines hold the task and which one it came from", () => {
    const by = lib.taskCopies(copies("mac", true));
    const t5 = [...by.values()].find(
      (c: { x: { id: string } }) => c.x.id === "E4.T5",
    );
    expect(t5.x.status).toBe("done");
    expect(t5.p.slug).toBe(`${NAME.pc}:wipEout`);
    expect(t5.holders.sort()).toEqual(["local", NAME.pc].sort());
  });

  it("cause 5: another machine's older record, cut to a time and a kind, is marked so no list shows it", () => {
    const [e] = lib.mapLedgerEvents([
      { ts: "2026-11-20T10:00:00.000Z", kind: "ship.report", brief: true },
    ]);
    expect(e.brief).toBe(true);
    expect(e.ts).toBe("2026-11-20T10:00:00.000Z");
    expect(e.to).toBe("all");
  });
});

describe("B19: what one machine gives another of its ledger and its plan (P10.SS1.SH1.T23)", () => {
  const now = Date.parse("2026-12-02T12:00:00.000Z");
  const rec = (i: number, ts: string, kind: string): LedgerRecord =>
    ({
      v: 1,
      id: `r${i}`,
      ts,
      kind,
      actor: "x",
      data: { text: `t${i}` },
    }) as LedgerRecord;
  const ledger = [
    rec(0, "2026-09-01T00:00:00.000Z", "message.say"), // old mail: kept whole
    rec(1, "2026-09-01T00:00:01.000Z", "ship.report"), // old, not mail: left out
    rec(2, "2026-11-27T22:37:24.652Z", "message.say"), // the PC's unanswered message of 27 Nov
    rec(3, "2026-11-27T22:37:36.185Z", "ship.report"), // within 31 days: a time and a kind
    rec(4, "2026-11-28T00:00:00.000Z", "approval.ask"),
    rec(5, "2026-12-01T00:00:00.000Z", "ship.report"),
    rec(6, "2026-12-02T00:00:00.000Z", "ship.status"),
  ];

  it("cause 5: before the last records come the older mail, whole, and a time and kind for the rest", () => {
    expect(eventsForScreen(ledger, 2, 31, now)).toEqual([
      ledger[0],
      ledger[2],
      { ts: "2026-11-27T22:37:36.185Z", kind: "ship.report", brief: true },
      ledger[4],
      ledger[5],
      ledger[6],
    ]);
  });

  it("cause 5: with no older days asked for, the answer is the last records as before", () => {
    expect(eventsForScreen(ledger, 2, 0, now)).toEqual([ledger[5], ledger[6]]);
    expect(eventsForScreen(ledger, 100, 31, now)).toEqual(ledger);
    expect(eventsForScreen(ledger, 0, 31, now)).toEqual([]);
  });

  it("cause 5: a spacedock's snapshot asks for them", () => {
    const events = snapshotParts("/repo", "x", true).find(
      ([k]) => k === "events",
    );
    expect(events?.[1].slice(-2)).toEqual([
      "--older-days",
      String(SNAPSHOT_OLDER_DAYS),
    ]);
  });

  it("cause 4: a snapshot says when the plan file was last written", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "b19-plan-")));
    try {
      expect(planWrittenAt(root)).toBeNull();
      mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
      writeFileSync(join(root, ".fleet", "ledger", "plan.json"), "{}");
      const at = planWrittenAt(root);
      expect(at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(Math.abs(Date.parse(String(at)) - Date.now())).toBeLessThan(60000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
