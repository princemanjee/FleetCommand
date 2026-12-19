// Task P10.SS1.SH1.T84: the detail of a task or work item. The run's agent, harness, worktree, branch, start, finish,
// tokens, models, tools and tests come from the ledger and the agent's chat transcript; recorded values are never
// replaced by mined ones; `fleetctl plan mine` fills the history and `fleetctl plan detail` shows it.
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
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { thisSector } from "../src/fleet-home.ts";
import {
  antigravityIndex,
  asRecorded,
  fromAntigravity,
  isAntigravityHome,
  finishedRun,
  fromLedger,
  fromTokenRecords,
  fromTranscripts,
  harnessName,
  mineHistory,
  RECORDED,
  recordDetail,
  testResultIn,
  transcriptDirName,
  withDetail,
} from "../src/item-detail.ts";
import type { LedgerRecord } from "../src/ledger.ts";
import { parseTranscriptRoots } from "../src/plan-detail-cli.ts";
import {
  acceptItem,
  findItem,
  type Plan,
  type PlanItem,
  planPath,
  requirePlan,
} from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-itemdetail-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const TASK = "P1.SS1.SH1.T1";
const BERTH = "W:\\Code\\Github\\Demo\\.fleet\\spacedock\\cmd-P1.SS1.SH1.T1";
const rec = (
  kind: string,
  ts: string,
  data: Record<string, unknown>,
  actor?: string,
): LedgerRecord => ({
  v: 1,
  id: `${kind}-${ts}`,
  ts,
  kind,
  ...(actor === undefined ? {} : { actor }),
  data,
});
const LEDGER: LedgerRecord[] = [
  rec("ship.dispatch", "2026-12-10T10:00:00.000Z", {
    task: TASK,
    class: "claude-code",
    name: "cmd-p1.ss1.sh1.t1",
    berth: BERTH,
    branch: `fleet/cmd/${TASK}`,
    terminal: "t1",
  }),
  rec(
    "ship.report",
    "2026-12-10T10:30:00.000Z",
    { state: "working", line: "reading" },
    `cmd-${TASK}`,
  ),
  rec(
    "ship.report",
    "2026-12-10T11:37:00.000Z",
    { state: "done", line: "delivered it; check: 3,427 pass, 0 fail" },
    `cmd-${TASK}`,
  ),
  rec("land.step", "2026-12-10T12:00:00.000Z", {
    task: TASK,
    step: "after:0",
    ok: true,
    detail: "bun run check: exit 0",
  }),
  rec("ship.merge", "2026-12-10T12:01:00.000Z", {
    task: TASK,
    to: "abcdef1234567890",
  }),
  rec("ship.dispatch", "2026-12-10T09:00:00.000Z", {
    task: "P1.SS1.SH1.T9",
    class: "antigravity",
    name: "cmd-other",
  }),
];

// A Claude Code transcript as its lines read: one reply streamed over two lines (the same message id and usage,
// counted once), a test command and its result, a sidechain reply on another model.
function transcript(): string {
  const a = (
    id: string,
    model: string,
    content: object[],
    ts: string,
    usage = {
      input_tokens: 10,
      output_tokens: 100,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 50,
    },
  ) =>
    JSON.stringify({
      type: "assistant",
      timestamp: ts,
      version: "2.1.348",
      message: { id, model, role: "assistant", content, usage },
    });
  const u = (content: object[] | string, ts: string) =>
    JSON.stringify({
      type: "user",
      timestamp: ts,
      message: { role: "user", content },
    });
  return [
    JSON.stringify({ type: "mode", mode: "normal" }),
    u("the brief", "2026-12-10T10:00:05.000Z"),
    a(
      "m1",
      "claude-opus-5-5",
      [{ type: "thinking", thinking: "" }],
      "2026-12-10T10:00:10.000Z",
    ),
    a(
      "m1",
      "claude-opus-5-5",
      [
        {
          type: "tool_use",
          id: "tu1",
          name: "Bash",
          input: { command: "bun run check" },
        },
      ],
      "2026-12-10T10:00:11.000Z",
    ),
    u(
      [
        {
          type: "tool_result",
          tool_use_id: "tu1",
          content: " 3427 pass\n 0 fail\nRan 3427 tests",
        },
      ],
      "2026-12-10T11:30:00.000Z",
    ),
    a(
      "m2",
      "claude-haiku-5-5",
      [{ type: "tool_use", id: "tu2", name: "Read", input: {} }],
      "2026-12-10T11:31:00.000Z",
    ),
    a(
      "m3",
      "claude-opus-5-5",
      [{ type: "tool_use", id: "tu3", name: "Bash", input: { command: "ls" } }],
      "2026-12-10T11:36:00.000Z",
    ),
    "not json",
    "",
  ].join("\n");
}

describe("the ledger and transcripts give the run's detail", () => {
  test("harness names, the transcript folder name and test results in text", () => {
    expect(harnessName("claude-code")).toBe("Claude Code");
    expect(harnessName("antigravity")).toBe("Antigravity");
    expect(harnessName("opencode", "omniroute")).toBe("OpenCode via OmniRoute");
    expect(harnessName(undefined)).toBeUndefined();
    expect(transcriptDirName(BERTH)).toBe(
      "W--Code-Github-Demo--fleet-spacedock-cmd-P1-SS1-SH1-T1",
    );
    expect(testResultIn("check: 3,427 pass, 2 fail")).toBe("3427 pass, 2 fail");
    expect(testResultIn("12 passed")).toBe("12 pass, 0 fail");
    expect(testResultIn("nothing here")).toBeUndefined();
  });

  test("fromLedger: the dispatch, the done report, the merge and the landing checks", () => {
    const f = fromLedger(TASK, LEDGER, "windows");
    expect(f.values).toMatchObject({
      agent: "cmd-p1.ss1.sh1.t1",
      agent_class: "claude-code",
      harness: "Claude Code",
      worktree: BERTH,
      branch: `fleet/cmd/${TASK}`,
      started: "2026-12-10T10:00:00.000Z",
      finished: "2026-12-10T11:37:00.000Z",
      tests: ["3427 pass, 0 fail (from the done report)"],
      landed: "2026-12-10T12:01:00.000Z",
      merge_commit: "abcdef1234567890",
      landing_checks: ["pass: bun run check: exit 0"],
      machine: "windows",
    });
    expect(f.sources.finished).toBe(
      "ledger:ship.report-2026-12-10T11:37:00.000Z",
    );
    // Another task's records are not this one's.
    expect(fromLedger("P1.SS1.SH1.T9", LEDGER).values.harness).toBe(
      "Antigravity",
    );
  });

  test("fromTranscripts: models, tokens counted once per reply, tools by use, times and the last test", () => {
    const f = fromTranscripts(
      [{ path: "/t/a.jsonl", text: transcript() }],
      "mac",
    );
    expect(f.values.models).toEqual(["claude-opus-5-5", "claude-haiku-5-5"]);
    // m1 (two lines, one reply), m2, m3: three replies of 1160 tokens.
    expect(f.values.replies).toBe(3);
    expect(f.values.tokens).toBe(3 * 1160);
    expect(f.values.tokens_output).toBe(300);
    expect(f.values.tokens_cache_read).toBe(3000);
    expect(f.values.tools).toEqual(["Bash (2)", "Read (1)"]);
    expect(f.values.tests).toEqual(["bun run check: 3427 pass, 0 fail"]);
    expect(f.values.started).toBe("2026-12-10T10:00:05.000Z");
    expect(f.values.last_activity).toBe("2026-12-10T11:36:00.000Z");
    expect(f.values.harness).toBe("Claude Code");
    expect(f.values.harness_version).toBe("2.1.348");
    expect(f.values.machine).toBe("mac");
    // The test result names the transcript line it came from.
    expect(f.sources.tests).toBe("transcript:/t/a.jsonl#5");
    expect(fromTranscripts([{ path: "x", text: "" }]).values).toEqual({});
  });

  test("withDetail: mining fills only what is missing; a recording replaces; a dispatch clears the last run's end", () => {
    const item: PlanItem = {
      id: TASK,
      level: "task",
      parent: "P1.SS1.SH1",
      title: "t",
      status: "doing",
      desc: "",
      detail: { agent: "recorded-agent", tokens: 5 },
      detail_sources: { agent: RECORDED, tokens: RECORDED },
    };
    const mined = {
      values: { agent: "mined-agent", models: ["m"] },
      sources: { agent: "ledger:x", models: "transcript:/a#1" },
    };
    const kept = withDetail(item, mined, false);
    expect(kept.filled).toEqual(["models"]);
    expect(kept.item.detail?.agent).toBe("recorded-agent");
    expect(kept.item.detail_sources?.models).toBe("transcript:/a#1");
    const replaced = withDetail(item, asRecorded(mined), true, ["tokens"]);
    expect(replaced.item.detail).toEqual({
      agent: "mined-agent",
      models: ["m"],
    });
    expect(replaced.item.detail_sources).toEqual({
      agent: RECORDED,
      models: RECORDED,
    });
    expect(withDetail(item, { values: {}, sources: {} }, true).item).toBe(item);
  });

  test("transcript roots: dir@machine, a Windows drive, and this machine's by default", () => {
    expect(
      parseTranscriptRoots("C:\\t\\projects@windows,/m/p@mac", "x"),
    ).toEqual([
      { dir: "C:\\t\\projects", machine: "windows" },
      { dir: "/m/p", machine: "mac" },
    ]);
    expect(parseTranscriptRoots("C:\\t", "here")).toEqual([
      { dir: "C:\\t", machine: "here" },
    ]);
    expect(parseTranscriptRoots(undefined, "here")[0]?.machine).toBe("here");
  });
});

// ---------------------------------------------------------------- in a real spacedock

const planOf = (items: PlanItem[]): Plan => ({
  title: "Demo",
  project: "Demo",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items,
});
function spacedock(name: string): string {
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  commission(dir, { fleetHome: join(base, `${name}-home`) });
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  const lv = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ): PlanItem => ({
    id,
    level,
    parent,
    title: id,
    status: "doing",
    desc: "",
  });
  writeFileSync(
    planPath(dir),
    `${JSON.stringify(
      planOf([
        lv("P1", "epic", null),
        lv("P1.SS1", "feature", "P1"),
        lv("P1.SS1.SH1", "sprint", "P1.SS1"),
        {
          id: TASK,
          level: "task",
          parent: "P1.SS1.SH1",
          title: "Build it",
          status: "done",
          desc: "",
          ref: 1,
          after: [],
          priority: "normal",
        },
        {
          id: `${TASK}.TG1`,
          level: "item",
          parent: TASK,
          title: "A work item",
          status: "done",
          desc: "",
        },
        {
          id: "P1.SS1.SH1.T2",
          level: "task",
          parent: "P1.SS1.SH1",
          title: "Never dispatched",
          status: "todo",
          desc: "",
          ref: 2,
          after: [],
          priority: "normal",
        },
      ]),
      null,
      1,
    )}\n`,
  );
  writeFileSync(
    join(dir, ".fleet", "ledger", "events.jsonl"),
    `${LEDGER.map((r) => JSON.stringify(r)).join("\n")}\n`,
  );
  return dir;
}
function projects(name: string): string {
  const dir = join(base, name, transcriptDirName(BERTH), "sub");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "s1.jsonl"), transcript());
  return join(base, name);
}

describe("recording and mining into the plan", () => {
  test("mineHistory fills a dispatched task from the ledger and its transcript; a second run changes nothing", async () => {
    const dir = spacedock("mine");
    const roots = [{ dir: projects("mine-projects"), machine: "windows" }];
    const r = await mineHistory(dir, LEDGER, roots, {});
    expect(Object.keys(r.filled)).toEqual([TASK]);
    expect(r.noTranscript).toEqual([]);
    const t = findItem(requirePlan(dir), TASK);
    expect(t.detail).toMatchObject({
      agent: "cmd-p1.ss1.sh1.t1",
      harness: "Claude Code",
      models: ["claude-opus-5-5", "claude-haiku-5-5"],
      tokens: 3480,
      started: "2026-12-10T10:00:00.000Z",
      finished: "2026-12-10T11:37:00.000Z",
      tests: ["3427 pass, 0 fail (from the done report)"],
      machine: "windows",
    });
    expect(t.detail_sources?.tokens).toContain("transcript:");
    expect(t.detail_sources?.started).toContain("ledger:");
    expect(findItem(requirePlan(dir), "P1.SS1.SH1.T2").detail).toBeUndefined();
    const before = readFileSync(planPath(dir), "utf8");
    const again = await mineHistory(dir, LEDGER, roots, {});
    expect(again.filled).toEqual({});
    expect(readFileSync(planPath(dir), "utf8")).toBe(before);
  });

  test("a recorded value stays when mining runs later; with no transcript the ledger alone fills it", async () => {
    const dir = spacedock("recorded");
    await recordDetail(
      dir,
      TASK,
      asRecorded({ values: { agent: "live-agent" }, sources: {} }),
      {},
    );
    const r = await mineHistory(
      dir,
      LEDGER,
      [{ dir: join(base, "none"), machine: "x" }],
      {},
    );
    expect(r.noTranscript).toEqual([TASK]);
    const t = findItem(requirePlan(dir), TASK);
    expect(t.detail?.agent).toBe("live-agent");
    expect(t.detail_sources?.agent).toBe(RECORDED);
    expect(t.detail?.finished).toBe("2026-12-10T11:37:00.000Z");
    expect(t.detail?.tokens).toBeUndefined();
  });

  test("finishedRun: a done report records its time, outcome and the transcript's tokens, but not the start", () => {
    const done = LEDGER[2] as LedgerRecord;
    const f = finishedRun(done, {
      dir: projects("finish-projects"),
      folder: BERTH,
    });
    expect(f.values.finished).toBe(done.ts);
    expect(f.values.tokens).toBe(3480);
    expect(f.values.started).toBeUndefined();
    expect(f.values.tests).toEqual([
      "bun run check: 3427 pass, 0 fail",
      "3427 pass, 0 fail (from the done report)",
    ]);
  });

  test("fleetctl plan mine --dry-run writes nothing; plan mine fills; plan detail shows each value and its source", async () => {
    const dir = spacedock("cli");
    const tr = projects("cli-projects");
    const before = readFileSync(planPath(dir), "utf8");
    const dry = await run(
      "plan",
      "mine",
      "--dry-run",
      "--root",
      dir,
      "--transcripts",
      `${tr}@windows`,
    );
    expect(dry.code).toBe(0);
    expect(dry.out).toContain("would fill the detail of 1 task");
    expect(readFileSync(planPath(dir), "utf8")).toBe(before);
    const real = await run(
      "plan",
      "mine",
      "--root",
      dir,
      "--transcripts",
      `${tr}@windows`,
      "--json",
    );
    expect(real.code).toBe(0);
    expect(Object.keys(JSON.parse(real.out).filled)).toEqual([TASK]);
    const shown = await run("plan", "detail", TASK, "--root", dir);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain("harness: Claude Code  (ledger:");
    expect(shown.out).toContain("tokens: 3480  (transcript:");
    const json = JSON.parse(
      (await run("plan", "detail", TASK, "--root", dir, "--json")).out,
    );
    // The machine is the ledger's (the better witness): a dispatch with none recorded ran on the machine whose
    // ledger holds it, this one, not the transcripts' "@windows" (task P10.SS1.SH1.T106: it failed off Windows).
    expect(json.detail.machine).toBe(thisSector());
    const missing = await run(
      "plan",
      "mine",
      "--root",
      dir,
      "--transcripts",
      join(base, "nowhere"),
    );
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("no transcript folder");
  });
});

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("Antigravity transcripts (task P10.SS1.SH1.T84)", () => {
  const agyLines = (task: string) =>
    [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-11-28T03:54:53Z",
        content: `<USER_REQUEST>\nCommander's brief: ${task} (build)\n`,
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-11-28T03:55:00Z",
        model: "gemini-3.8-flash-high",
        input_tokens: 100,
        cache_read_tokens: 1000,
        output_tokens: 10,
        tool_calls: [
          {
            name: "run_command",
            args: { CommandLine: "bun test test/x.test.ts" },
          },
        ],
      },
      {
        step_index: 2,
        type: "RUN_COMMAND",
        created_at: "2026-11-28T03:56:00Z",
        content: " 12 pass\n 1 fail",
      },
      {
        step_index: 3,
        type: "PLANNER_RESPONSE",
        created_at: "2026-11-28T04:10:00Z",
        model: "gemini-3.8-flash-high",
        input_tokens: 50,
        cache_read_tokens: 500,
        output_tokens: 5,
        tool_calls: [{ name: "view_file", args: {} }],
      },
    ]
      .map((o) => JSON.stringify(o))
      .join("\n");

  test("fromAntigravity: model, tokens per step, tools, times and the test result", () => {
    const f = fromAntigravity(
      [{ path: "/a/t.jsonl", text: agyLines("P1.SS1.SH1.T9") }],
      "windows",
    );
    expect(f.values).toMatchObject({
      harness: "Antigravity",
      models: ["gemini-3.8-flash-high"],
      tokens: 1665,
      tokens_input: 150,
      tokens_output: 15,
      tokens_cache_read: 1500,
      replies: 2,
      tools: ["run_command (1)", "view_file (1)"],
      started: "2026-11-28T03:54:53Z",
      last_activity: "2026-11-28T04:10:00Z",
      tests: ["bun test: 12 pass, 1 fail"],
      machine: "windows",
    });
  });

  test("an Antigravity home is indexed by the task its brief names, and mining reads it", async () => {
    const home = join(base, "agy-home");
    const logs = join(home, "brain", "conv-1", ".system_generated", "logs");
    mkdirSync(logs, { recursive: true });
    writeFileSync(
      join(logs, "transcript_full.jsonl"),
      agyLines("P1.SS1.SH1.T9"),
    );
    expect(isAntigravityHome(home)).toBe(true);
    expect([...antigravityIndex(home).keys()]).toEqual(["P1.SS1.SH1.T9"]);
    const dir = spacedock("agy");
    const plan = requirePlan(dir);
    plan.items.push({
      id: "P1.SS1.SH1.T9",
      level: "task",
      parent: "P1.SS1.SH1",
      title: "Antigravity work",
      status: "done",
      desc: "",
      ref: 9,
      after: [],
      priority: "normal",
    });
    writeFileSync(planPath(dir), `${JSON.stringify(plan, null, 1)}\n`);
    const r = await mineHistory(
      dir,
      LEDGER,
      [{ dir: home, machine: "windows" }],
      {},
      { only: "P1.SS1.SH1.T9" },
    );
    expect(r.noTranscript).toEqual([]);
    const t = findItem(requirePlan(dir), "P1.SS1.SH1.T9");
    expect(t.detail?.harness).toBe("Antigravity");
    expect(t.detail?.models).toEqual(["gemini-3.8-flash-high"]);
    expect(t.detail?.tokens).toBe(1665);
  });
});

describe("work items under done Tasks are closed (task P10.SS1.SH1.T84, supervisor 16 Dec)", () => {
  const openItem = (dir: string) => {
    const plan = requirePlan(dir);
    for (const i of plan.items) if (i.level === "item") i.status = "todo";
    for (const i of plan.items) if (i.id === TASK) i.status = "done";
    plan.items.push({
      id: "P1.SS1.SH1.T2.TG1",
      level: "item",
      parent: "P1.SS1.SH1.T2",
      title: "open item of an open task",
      status: "backlog",
      desc: "",
    });
    writeFileSync(planPath(dir), `${JSON.stringify(plan, null, 1)}\n`);
  };

  test("plan close-items closes open work items of done Tasks only; --dry-run writes nothing; a second run closes none", async () => {
    const dir = spacedock("close-items");
    openItem(dir);
    const before = readFileSync(planPath(dir), "utf8");
    const dry = await run(
      "plan",
      "close-items",
      "--dry-run",
      "--root",
      dir,
      "--json",
    );
    expect(JSON.parse(dry.out)).toEqual({
      dryRun: true,
      closed: [`${TASK}.TG1`],
    });
    expect(readFileSync(planPath(dir), "utf8")).toBe(before);
    const real = await run("plan", "close-items", "--root", dir);
    expect(real.code).toBe(0);
    expect(real.out).toBe(`closed 1 work item under done Tasks: ${TASK}.TG1`);
    const p = requirePlan(dir);
    expect(findItem(p, `${TASK}.TG1`).status).toBe("done");
    expect(findItem(p, `${TASK}.TG1`).completed).toBeDefined();
    expect(findItem(p, "P1.SS1.SH1.T2.TG1").status).toBe("backlog");
    const after = readFileSync(planPath(dir), "utf8");
    const again = await run("plan", "close-items", "--root", dir);
    expect(again.out).toBe("closed 0 work items under done Tasks");
    expect(readFileSync(planPath(dir), "utf8")).toBe(after);
  });

  test("accepting a Task (it is done) closes its open work items; other Tasks' items stay", async () => {
    const dir = spacedock("task-done");
    openItem(dir);
    // The owner's acceptance is what makes a Task done (task accept runs only outside an agent's copy).
    await acceptItem(dir, "P1.SS1.SH1.T2", "checked", {});
    const r = await run("plan", "done", "P1.SS1.SH1.T2", "--root", dir);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const p = requirePlan(dir);
    expect(findItem(p, "P1.SS1.SH1.T2.TG1").status).toBe("done");
    // The earlier done Task's item was not touched by this write (only the newly done Task closes its items).
    expect(findItem(p, `${TASK}.TG1`).status).toBe("todo");
  });
});

describe("usage.tokens records are read first (task P20.SS2.SH1.T2)", () => {
  const tok = (
    n: number,
    d: { input: number; cached: number; cacheWrite: number; output: number },
  ) =>
    rec("usage.tokens", `2026-12-10T10:0${n}:00.000Z`, {
      task: TASK,
      session: "s-claude-code",
      class: "claude-code",
      model: "m",
      turn: n,
      ...d,
      source: "claude-code",
    });
  const records = [
    tok(1, { input: 10, cached: 1000, cacheWrite: 50, output: 100 }),
    tok(2, { input: 5, cached: 0, cacheWrite: 0, output: 40 }),
  ];

  test("fromTokenRecords sources every field ledger:usage.tokens; a Task with no records gets nothing", () => {
    const f = fromTokenRecords(TASK, records);
    expect(f.values).toMatchObject({
      tokens: 1205,
      tokens_input: 15,
      tokens_output: 140,
      tokens_cache_read: 1000,
      tokens_cache_write: 50,
      replies: 2,
    });
    for (const k of Object.keys(f.values))
      expect(f.sources[k]).toBe("ledger:usage.tokens");
    expect(fromTokenRecords("P9.SS9.SH9.T9", records).values).toEqual({});
  });

  test("finishedRun and asRecorded keep the records' tokens over the transcript's", () => {
    const done = LEDGER.filter(
      (r) => r.kind === "ship.report",
    )[1] as LedgerRecord;
    const f = asRecorded(finishedRun(done, undefined, records));
    expect(f.values.tokens).toBe(1205);
    expect(f.sources.tokens).toBe("ledger:usage.tokens");
    expect(f.sources.finished).toBe(RECORDED);
  });

  test("plan detail shows tokens with source ledger:usage.tokens and fleetctl usage --task totals match the records", async () => {
    const dir = spacedock("tokens");
    const file = join(dir, ".fleet", "ledger", "events.jsonl");
    writeFileSync(
      file,
      `${[...LEDGER, ...records].map((r) => JSON.stringify(r)).join("\n")}\n`,
    );
    const shown = await run("plan", "detail", TASK, "--root", dir);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain("tokens: 1205  (ledger:usage.tokens)");
    const json = JSON.parse(
      (await run("plan", "detail", TASK, "--root", dir, "--json")).out,
    );
    expect(json.detail_sources.tokens).toBe("ledger:usage.tokens");
    const u = await run("usage", "--task", TASK, "--repo", dir, "--json");
    expect(u.code).toBe(0);
    expect(JSON.parse(u.out)).toMatchObject({
      task: TASK,
      source: "ledger:usage.tokens",
      records: 2,
      input: 15,
      cached: 1000,
      cacheWrite: 50,
      output: 140,
      tokens: 1205,
    });
    const none = await run(
      "usage",
      "--task",
      "P1.SS1.SH1.T2",
      "--repo",
      dir,
      "--json",
    );
    expect(none.code).toBe(1);
    expect(JSON.parse(none.out).tokens).toBe(0);
  });
});
