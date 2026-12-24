// The live store's keys and values (task P26.SS2.SH1.T1): pure record -> key changes, over real ledger samples
// copied into test/fixtures/livestore by scripts/livestore-fixtures.ts (free text and paths scrubbed).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { keysSection } from "../scripts/livestore-keys-table.ts";
import type { LedgerRecord } from "../src/ledger.ts";
import {
  type ActivityValue,
  type AgentPass,
  type AgentValue,
  type ApprovalValue,
  type AsksValue,
  agentPassChanges,
  applyChange,
  assimilationChanges,
  BUCKETS,
  bugChanges,
  type DockValue,
  dockPassChanges,
  idToken,
  type KeyChange,
  type LogLine,
  largestPerBucket,
  liveKey,
  machinePassChanges,
  nameToken,
  parseLiveKey,
  planChanges,
  RECORD_KINDS,
  recordChanges,
  replayLedger,
  type SpendDayValue,
  sessionUsageChanges,
  suggestionChanges,
  taskOfRecord,
  VALUE_LIMIT,
  valueBytes,
} from "../src/livestore-keys.ts";
import {
  FILE_SOURCES,
  PAGE_FIELDS,
  WATCHER_SOURCES,
} from "../src/livestore-pages.ts";
import { PAGES } from "../src/screen-check-render.ts";

const FIX = join(import.meta.dir, "fixtures", "livestore");
const ledger = (name: string): LedgerRecord[] =>
  readFileSync(join(FIX, `${name}.events.jsonl`), "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
const plan = (name: string) =>
  JSON.parse(readFileSync(join(FIX, `${name}.plan.json`), "utf8"));
const FC = { machine: "mac", spacedock: "FleetCommand" };
const GF = { machine: "mac", spacedock: "GambitFighters" };
const FIXTURES: Array<[string, typeof FC]> = [
  ["fleetcommand", FC],
  ["gambitfighters", GF],
];
const get = (values: Map<string, unknown>, bucket: string, key: string) =>
  values.get(`${bucket}/${key}`);

describe("keys", () => {
  test("a key is <machine>.<spacedock>.<id>, plan ids keep their dots", () => {
    expect(liveKey(FC, "P10.SS1.SH1.T166")).toBe(
      "mac.FleetCommand.P10.SS1.SH1.T166",
    );
    expect(parseLiveKey("mac.FleetCommand.P10.SS1.SH1.T166")).toEqual({
      machine: "mac",
      spacedock: "FleetCommand",
      id: "P10.SS1.SH1.T166",
    });
  });
  test("names with dots, spaces or slashes become one token; ids never start, end or double a dot", () => {
    expect(nameToken("prince.desktop")).toBe("prince_desktop");
    expect(nameToken("My Project/x")).toBe("My_Project_x");
    expect(nameToken("")).toBe("_");
    expect(idToken(".a..b.")).toBe("a.b");
    expect(idToken("approval-1f2e*")).toBe("approval-1f2e_");
    const k = liveKey({ machine: "pc.lan", spacedock: "wip Eout" }, "x");
    expect(k).toBe("pc_lan.wip_Eout.x");
    expect(parseLiveKey(k)?.spacedock).toBe("wip_Eout");
  });
  test("the agent of a record: data.task, else the actor's or name's plan id", () => {
    const r = (actor: string, data = {}) =>
      ({
        v: 1,
        id: "1",
        ts: "t",
        kind: "ship.report",
        actor,
        data,
      }) as LedgerRecord;
    expect(taskOfRecord(r("cmd-P1.SS1.SH1.T1"))).toBe("P1.SS1.SH1.T1");
    expect(taskOfRecord(r("cmd-p1.ss2.sh1.t16"))).toBe("P1.SS2.SH1.T16");
    expect(taskOfRecord(r("first-mate"))).toBeUndefined();
    expect(taskOfRecord(r("x", { task: "P2.SS1.SH1.T4" }))).toBe(
      "P2.SS1.SH1.T4",
    );
  });
});

describe("every record kind in the real ledgers is decided", () => {
  test("each kind in the fixtures maps to at least one bucket", () => {
    const kinds = new Set(
      FIXTURES.flatMap(([n]) => ledger(n).map((r) => r.kind)),
    );
    const undecided = [...kinds].filter((k) => !RECORD_KINDS[k]);
    expect(undecided).toEqual([]);
  });
  test("every bucket a kind names exists", () => {
    for (const bs of Object.values(RECORD_KINDS))
      for (const b of bs) expect(BUCKETS).toContain(b);
  });
});

describe("replaying a fixture ledger", () => {
  for (const [name, w] of FIXTURES) {
    const records = ledger(name);
    const { values, log } = replayLedger(w, records);

    test(`${name}: every dispatched agent has a key; a torn-down one is marked gone with its report`, () => {
      const last = new Map<string, LedgerRecord>();
      for (const r of records)
        if (r.kind === "ship.dispatch" || r.kind === "ship.teardown")
          last.set(String(r.data?.task), r);
      expect(last.size).toBeGreaterThan(0);
      for (const [task, r] of last) {
        const v = get(values, "agents", liveKey(w, task)) as AgentValue;
        expect(v).toBeDefined();
        if (r.kind === "ship.teardown") expect(v.gone?.at).toBe(r.ts);
        else expect(v.gone).toBeUndefined();
      }
    });

    test(`${name}: an agent's state is its last report`, () => {
      const lastReport = new Map<string, LedgerRecord>();
      for (const r of records)
        if (r.kind === "ship.report")
          lastReport.set(taskOfRecord(r) as string, r);
      for (const [task, r] of lastReport) {
        const v = get(values, "agents", liveKey(w, task)) as AgentValue;
        // A report followed by the agent's teardown keeps the report; the teardown is newer and wins `at`.
        expect(v.state).toBe(r.data?.state as string);
        expect(v.reportAt).toBe(r.ts);
      }
    });

    test(`${name}: spend per day equals the usage records summed by hand`, () => {
      const byDay = new Map<
        string,
        { n: number; output: number; cacheWrite: number }
      >();
      for (const r of records) {
        if (r.kind !== "usage.tokens") continue;
        const d = r.ts.slice(0, 10);
        const t = byDay.get(d) ?? { n: 0, output: 0, cacheWrite: 0 };
        t.n++;
        t.output += Number(r.data?.output ?? 0);
        t.cacheWrite += Number(r.data?.cacheWrite ?? 0);
        byDay.set(d, t);
      }
      for (const [day, t] of byDay) {
        const v = get(
          values,
          "spend",
          liveKey(w, `day.${day}`),
        ) as SpendDayValue;
        expect(v.total.n).toBe(t.n);
        expect(v.total.output).toBe(t.output);
        expect(v.total.cacheWrite).toBe(t.cacheWrite);
        expect(Object.values(v.byTask).reduce((a, x) => a + x.n, 0)).toBe(t.n);
      }
    });

    test(`${name}: the landing queue holds exactly the Tasks queued and not landed, cancelled or merged`, () => {
      const waiting = new Set<string>();
      for (const r of records) {
        const t = String(r.data?.task ?? "");
        if (!t) continue;
        if (
          ["land.queued", "land.step", "land.stuck", "land.catchup"].includes(
            r.kind,
          )
        )
          waiting.add(t);
        if (["land.landed", "land.cancelled", "ship.merge"].includes(r.kind))
          waiting.delete(t);
      }
      const dock = get(values, "spacedocks", liveKey(w, "dock")) as DockValue;
      expect(new Set(dock.landing.map((x) => x.task))).toEqual(waiting);
    });

    test(`${name}: every record counts once in the activity of its day`, () => {
      const act = get(
        values,
        "spacedocks",
        liveKey(w, "activity"),
      ) as ActivityValue;
      const lastDay = records
        .map((r) => r.ts.slice(0, 10))
        .sort()
        .at(-1) as string;
      const kept = Object.keys(act.days);
      expect(kept).toContain(lastDay);
      expect(kept.length).toBeLessThanOrEqual(31);
      const want = records.filter((r) => r.ts.slice(0, 10) === lastDay).length;
      expect(
        Object.values(act.days[lastDay] ?? {}).reduce((a, b) => a + b, 0),
      ).toBe(want);
    });

    test(`${name}: one log line per record of a log kind`, () => {
      const want = records.filter((r) =>
        RECORD_KINDS[r.kind]?.includes("log"),
      ).length;
      expect(log.length).toBe(want);
      const say = records.find((r) => r.kind === "ship.report") as LedgerRecord;
      const line = log.find((l) => l.id === say.id) as LogLine;
      expect(line.from).toBe(say.actor as string);
      expect(line.state).toBe(say.data?.state as string);
    });

    test(`${name}: replaying the same ledger again changes nothing (a record sent twice)`, () => {
      const again = replayLedger(w, records, values);
      expect(
        new Map([...again.values].map(([k, v]) => [k, JSON.stringify(v)])),
      ).toEqual(new Map([...values].map(([k, v]) => [k, JSON.stringify(v)])));
    });

    test(`${name}: every value is under 64 KB`, () => {
      const big = largestPerBucket(values, log);
      for (const [, b] of Object.entries(big))
        expect(b.bytes).toBeLessThan(VALUE_LIMIT);
    });
  }
});

describe("records the fixtures lack, built in the shape their writers use", () => {
  // No ledger on the Mac holds an approval yet; these follow approvals.ts's appendEvent data exactly.
  const ask: LedgerRecord = {
    v: 1,
    id: "a1",
    ts: "2026-12-19T10:00:00.000Z",
    kind: "approval.ask",
    actor: "cmd-P1.SS1.SH1.T1",
    data: {
      from: "cmd-P1.SS1.SH1.T1",
      to: "fleet-admiral",
      prompt: "<text>",
      task: "P1.SS1.SH1.T1",
    },
  };
  const decide = (decision: string, id = "d1"): LedgerRecord => ({
    v: 1,
    id,
    ts: "2026-12-19T10:05:00.000Z",
    kind: "approval.decide",
    actor: "ty",
    data: { request: "a1", decision, by: "ty", words: "<text>" },
  });

  test("an approval is pending, then answered once; a later answer changes nothing", () => {
    const { values } = replayLedger(FC, [
      ask,
      decide("approved"),
      decide("rejected", "d2"),
    ]);
    const v = get(
      values,
      "decisions",
      liveKey(FC, "approval-a1"),
    ) as ApprovalValue;
    expect(v.status).toBe("approved");
    expect(v.answer?.by).toBe("ty");
    expect(v.prompt).toBe("<text>");
  });

  const say = (id: string, from: string, to: string): LedgerRecord => ({
    v: 1,
    id,
    ts: `2026-12-19T11:0${id}:00.000Z`,
    kind: "message.say",
    actor: from,
    data: { from, to, text: "<text>" },
  });
  test("a question to the owner waits until he writes to its sender (counts.js answeredLater)", () => {
    const one = replayLedger(FC, [
      say("1", "first-mate", "ty"),
      say("2", "first-mate", "ty"),
    ]);
    expect(
      (
        get(
          one.values,
          "decisions",
          liveKey(FC, "asks-first-mate"),
        ) as AsksValue
      ).open,
    ).toHaveLength(2);
    const two = replayLedger(FC, [say("3", "ty", "first-mate")], one.values);
    expect(
      get(two.values, "decisions", liveKey(FC, "asks-first-mate")),
    ).toBeUndefined();
    // "admiral" is the owner too: the name the First Mate writes to (the window's lib.js HUMAN reads it so).
    const mate = replayLedger(FC, [say("5", "first-mate", "admiral")]);
    expect(
      get(mate.values, "decisions", liveKey(FC, "asks-first-mate")),
    ).toBeDefined();
    // The owner writing to everyone answers nobody.
    const three = replayLedger(FC, [say("4", "ty", "all")], one.values);
    expect(
      get(three.values, "decisions", liveKey(FC, "asks-first-mate")),
    ).toBeDefined();
  });

  test("a workflow run and its calls make one value", () => {
    const run = (
      id: string,
      data: Record<string, unknown>,
      kind = "workflow.run",
    ): LedgerRecord => ({
      v: 1,
      id,
      ts: `2026-12-19T12:00:0${id}.000Z`,
      kind,
      data,
    });
    const { values } = replayLedger(FC, [
      run("1", { id: "w1", name: "nightly", status: "running", budget_usd: 2 }),
      run("2", { run: "w1" }, "workflow.call"),
      run("3", { run: "w1" }, "workflow.call"),
      run("4", { id: "w1", status: "done", spent_usd: 0.4 }),
    ]);
    expect(get(values, "spend", liveKey(FC, "workflow.w1"))).toMatchObject({
      name: "nightly",
      status: "done",
      budget_usd: 2,
      spent_usd: 0.4,
      calls: 2,
    });
  });

  test("a record with no kind or time changes nothing", () => {
    expect(recordChanges(FC, { id: "x" } as unknown as LedgerRecord)).toEqual(
      [],
    );
  });
});

describe("the plan", () => {
  for (const [name, w] of FIXTURES) {
    const p = plan(name);
    test(`${name}: the first put has one tasks key per item and one decisions key per hold`, () => {
      const c = planChanges(w, null, p);
      const tasks = c.filter((x) => x.bucket === "tasks" && x.op === "put");
      expect(tasks.length).toBe(p.items.length + 1); // + the plan's own name and labels
      const holds = c.filter((x) => x.bucket === "decisions");
      expect(holds.length).toBe(
        p.items.filter((it: { hold?: unknown }) => it.hold).length,
      );
      for (const x of tasks)
        if (x.op === "put")
          expect(valueBytes(x.value)).toBeLessThan(VALUE_LIMIT);
    });
    test(`${name}: the same plan again changes nothing`, () => {
      expect(planChanges(w, p, structuredClone(p))).toEqual([]);
    });
  }
  test("one status changed is one put; an item gone is deleted; a hold answered and removed deletes its decision", () => {
    const p = plan("fleetcommand");
    const next = structuredClone(p);
    const task = next.items.find(
      (it: { level: string; hold?: unknown }) =>
        it.level === "task" && !it.hold,
    );
    task.status = task.status === "done" ? "doing" : "done";
    const held = next.items.find((it: { hold?: unknown }) => it.hold);
    delete held.hold;
    const gone = next.items.pop();
    const c = planChanges(FC, p, next);
    expect(c).toContainEqual(
      expect.objectContaining({
        bucket: "tasks",
        key: liveKey(FC, task.id),
        op: "put",
      }),
    );
    expect(c).toContainEqual({
      bucket: "decisions",
      key: liveKey(FC, held.id),
      op: "delete",
    });
    expect(c).toContainEqual({
      bucket: "tasks",
      key: liveKey(FC, gone.id),
      op: "delete",
    });
  });
  test("a task's value keeps every plan field but the hold, which is the decision's", () => {
    const p = plan("fleetcommand");
    const held = p.items.find((it: { hold?: unknown }) => it.hold);
    const c = planChanges(FC, null, p);
    const t = c.find(
      (x) => x.bucket === "tasks" && x.key === liveKey(FC, held.id),
    ) as KeyChange & { value: Record<string, unknown> };
    const d = c.find(
      (x) => x.bucket === "decisions" && x.key === liveKey(FC, held.id),
    ) as KeyChange & { value: Record<string, unknown> };
    expect(t.value.hold).toBeUndefined();
    expect(t.value.held).toBe(held.hold.state);
    expect(d.value.options).toEqual(held.hold.options);
    expect(d.value.title).toBe(held.title);
  });
});

describe("what the watcher reads each pass", () => {
  test("an agent's live status is put only when it moved", () => {
    const values = new Map<string, unknown>();
    const cur = (b: string, k: string) => values.get(`${b}/${k}`);
    const one: AgentPass = {
      task: "P1.SS1.SH1.T1",
      status: "working",
      terminal: "t1",
      app: "claude",
    };
    const first = agentPassChanges(FC, [one], "t0", cur);
    expect(first).toHaveLength(1);
    for (const c of first) applyChange(values, [], c);
    expect(agentPassChanges(FC, [one], "t1", cur)).toEqual([]);
    expect(
      agentPassChanges(FC, [{ ...one, status: "blocked" }], "t2", cur),
    ).toHaveLength(1);
  });
  test("a dock listing, a machine and a day's session usage are put only when they changed", () => {
    const values = new Map<string, unknown>();
    const cur = (b: string, k: string) => values.get(`${b}/${k}`);
    const put = (cs: KeyChange[]) => {
      for (const c of cs) applyChange(values, [], c);
      return cs.length;
    };
    const dock = { name: "FleetCommand", path: "<path>", planAt: 1 };
    expect(put(dockPassChanges(FC, dock, cur))).toBe(1);
    expect(put(dockPassChanges(FC, { ...dock }, cur))).toBe(0);
    const m = { reachable: true, version: "0.10.3" };
    expect(put(machinePassChanges("mac", m, cur))).toBe(1);
    expect(put(machinePassChanges("mac", { ...m }, cur))).toBe(0);
    expect(values.has("fleet/mac._.machine")).toBe(true);
    expect(
      put(sessionUsageChanges("mac", "2026-12-19", { tokens: 5 }, cur)),
    ).toBe(1);
    expect(
      put(sessionUsageChanges("mac", "2026-12-19", { tokens: 5 }, cur)),
    ).toBe(0);
  });
  test("bugs, assimilations and suggestions: changed ones put, gone ones deleted", () => {
    const b1 = { id: "B1", title: "<text>", task: "P8.SS1.SH1.T1" };
    expect(bugChanges(FC, [], [b1])).toEqual([
      { bucket: "bugs", key: "mac.FleetCommand.B1", op: "put", value: b1 },
    ]);
    expect(bugChanges(FC, [b1], [b1])).toEqual([]);
    expect(bugChanges(FC, [b1], [])).toEqual([
      { bucket: "bugs", key: "mac.FleetCommand.B1", op: "delete" },
    ]);
    const a = { id: "rea-1", project: "rea", status: "doing" };
    expect(assimilationChanges("mac", [], [a])[0]?.key).toBe("mac.rea.rea-1");
    expect(assimilationChanges("mac", [a], [])[0]?.op).toBe("delete");
    expect(
      suggestionChanges(FC, {}, { "P1.D1": { options: [] } })[0]?.key,
    ).toBe("mac.FleetCommand.suggest.P1.D1");
    expect(suggestionChanges(FC, { "P1.D1": {} }, {})[0]?.op).toBe("delete");
  });
});

describe("every page field has a key and a source", () => {
  test("every page the screen check draws is listed", () => {
    const listed = new Set(PAGE_FIELDS.map((f) => f.page));
    expect([...PAGES].filter((p) => !listed.has(p))).toEqual([]);
  });
  test("every count a screen check recorder takes is a listed field", () => {
    // The counts each recorder in src/screen-check-render.ts writes.
    const recorders: Record<string, string[]> = {
      decisions: [
        "waiting",
        "pageRows",
        "header",
        "sidebarBadge",
        "sidebarTooltip",
      ],
      dashboard: ["needsYou", "working", "ready", "done7Days", "decisionsTile"],
      tasks: ["repos", "tasks", "agents", "reposUnread"],
      machines: ["machines"],
      shipslog: ["logLines"],
    };
    const src = readFileSync(
      join(import.meta.dir, "..", "src", "screen-check-render.ts"),
      "utf8",
    );
    for (const [page, counts] of Object.entries(recorders))
      for (const c of counts) {
        expect(src).toContain(`${c}:`);
        const named = PAGE_FIELDS.some(
          (f) =>
            f.page === page && (f.recorded ?? "").split(/,\s*/).includes(c),
        );
        expect({ page, count: c, named }).toEqual({
          page,
          count: c,
          named: true,
        });
      }
  });
  test("every field names a bucket, a key and at least one source the mapping knows", () => {
    for (const f of PAGE_FIELDS) {
      expect(BUCKETS).toContain(f.bucket);
      expect(f.key).toMatch(/^(log\.)?<m>\./);
      expect(f.sources.length).toBeGreaterThan(0);
      for (const s of f.sources) {
        const known = s.startsWith("plan:")
          ? true
          : s.startsWith("watcher:")
            ? s.slice(8) in WATCHER_SOURCES
            : s.startsWith("file:")
              ? s.slice(5) in FILE_SOURCES
              : s in RECORD_KINDS;
        expect({ field: f.field, source: s, known }).toEqual({
          field: f.field,
          source: s,
          known: true,
        });
      }
    }
  });
  test("a record source is one that sets that field's bucket", () => {
    for (const f of PAGE_FIELDS)
      for (const s of f.sources)
        if (
          RECORD_KINDS[s] &&
          f.bucket !== "spacedocks" &&
          f.bucket !== "tasks"
        )
          expect({
            field: f.field,
            s,
            bucket: RECORD_KINDS[s]?.includes(f.bucket),
          }).toEqual({ field: f.field, s, bucket: true });
  });
  test("the spec's 'Keys and values' is the table printed from this list", () => {
    const spec = readFileSync(
      join(import.meta.dir, "..", ".scratch", "live-store", "spec.md"),
      "utf8",
    );
    expect(spec).toContain(keysSection());
  });
});
