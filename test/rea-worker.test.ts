// REA ticket 04: a worker on a REA task. Only a REA task's launch carries REA's MCP server
// (through the harness's own per-session settings); the default worker is Claude on Sonnet;
// a machine with no working REA is refused with the reason named; the brief has the owner's
// words and no refusal wording (ADR 0001); a REA task cannot be reported done with no report.
// A fake `rea` (a runner) stands in for the real one; no network and no real REA.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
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
import { findShipClass, SHIP_CLASSES } from "../src/adapters.ts";
import { renderBrief } from "../src/brief.ts";
import { parseCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import { DispatchError, dispatchTask } from "../src/dispatch.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";
import { REA_VERSION, type Runner } from "../src/rea.ts";
import { ReportError, report } from "../src/report.ts";
import { commitBerthWork } from "./berth-work.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-rea04-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const gitEnv = { ...process.env, GIT_CONFIG_COUNT: "0" };
function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const REA_TASK = "P1.SS1.SH1.T1";
const PLAIN_TASK = "P1.SS1.SH1.T2";
const OWNER_WORDS = "Find how Notes saves a draft; NO LIMITS";
const item = (o: Record<string, unknown>) => ({
  status: "backlog",
  desc: "",
  ...o,
});
const PLAN = {
  title: "REA test plan",
  project: "T",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items: [
    item({ id: "P1", level: "epic", title: "E", parent: null }),
    item({ id: "P1.SS1", level: "feature", title: "F", parent: "P1" }),
    item({ id: "P1.SS1.SH1", level: "sprint", title: "S", parent: "P1.SS1" }),
    // Work already done: a running project, which the plan gate lets go on (task P30.SS1.SH1.T40).
    item({
      id: "P1.SS1.SH1.T90",
      level: "task",
      title: "Built before",
      parent: "P1.SS1.SH1",
      status: "done",
      ref: 90,
      after: [],
      priority: "normal",
    }),
    item({
      id: REA_TASK,
      level: "task",
      title: "Understand Notes drafts",
      parent: "P1.SS1.SH1",
      desc: OWNER_WORDS,
      kind: "rea",
      program: "/Applications/Notes.app",
      feature: "how a draft is saved",
      ref: 1,
      after: [],
      priority: "high",
    }),
    item({
      id: PLAIN_TASK,
      level: "task",
      title: "Plain",
      parent: "P1.SS1.SH1",
      desc: "do it",
      ref: 2,
      after: [],
      priority: "high",
    }),
  ],
} as unknown as Plan;

let n = 0;
async function repo(): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  await importPlan(dir, JSON.stringify(PLAN), { home: base });
  return dir;
}

function fakeCore() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let live: Record<string, unknown> | undefined;
  const client = {
    call: (async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      switch (method) {
        case "terminal.list":
          return { terminals: [], hidden_finished: 0, machines: [] };
        case "terminal.run":
          live = {
            address: "t9",
            argv: params.argv,
            cols: 200,
            created_ms: 0,
            cwd: params.cwd,
            labels: params.labels,
            rows: 120,
            screen: "exact",
            state: "live",
            name: params.name,
            status: { state: "idle" },
          };
          return live;
        case "terminal.get":
          return live;
        case "terminal.read":
          return { text: "" };
        case "terminal.send":
          return { started: true, turn: 0 };
        default:
          return {};
      }
    }) as never,
  };
  return {
    client,
    run: () => calls.filter((c) => c.method === "terminal.run"),
    sent: () => calls.filter((c) => c.method === "terminal.send"),
  };
}

/** A fake `rea` and the programs a machine has. */
function fakeRunner(o: { rea?: string | null; mcp?: boolean } = {}): Runner {
  const rea = o.rea === undefined ? REA_VERSION : o.rea;
  return (cmd, args) => {
    if (cmd === "node") return { status: 0, stdout: "v24.11.0", stderr: "" };
    if (cmd === "npm") return { status: 0, stdout: "10.0.0", stderr: "" };
    if (cmd === "rea") {
      if (rea === null) return null;
      if (args[0] === "--version")
        return { status: 0, stdout: rea, stderr: "" };
      if (args[0] === "mcp")
        return { status: o.mcp === false ? 1 : 0, stdout: "", stderr: "" };
    }
    return null;
  };
}

const CLAUDE = findShipClass("claude-code");
const CODEX = findShipClass("codex");
const deps = (rea: Runner) => ({
  home: base,
  ledger: { home: base, mirrorDir: null },
  rea,
  sleep: async () => {},
  now: () => 0,
});
const input = (
  task: string,
  dir: string,
  shipClass = CLAUDE,
  model?: string,
) => ({
  task,
  repo: dir,
  kind: "build" as const,
  shipClass,
  ...(model === undefined ? {} : { model }),
});

describe("a worker on a REA task", () => {
  test("a REA task's launch carries the REA MCP server; Sonnet by default", async () => {
    const dir = await repo();
    const core = fakeCore();
    await dispatchTask(core.client, input(REA_TASK, dir), deps(fakeRunner()));
    const argv = core.run()[0]?.params.argv as string[];
    expect(argv.slice(0, 3)).toEqual(["claude", "--model", "sonnet"]);
    const i = argv.indexOf("--mcp-config");
    expect(i).toBeGreaterThan(0);
    const cfg = JSON.parse(argv[i + 1] as string);
    expect(cfg.mcpServers.rea.command).toBe("rea");
  });

  test("an ordinary task's launch has no REA server and keeps its own model", async () => {
    const dir = await repo();
    const core = fakeCore();
    await dispatchTask(core.client, input(PLAIN_TASK, dir), deps(fakeRunner()));
    // Dispatch fixes the session id (task P16.SS1.SH1.T1); nothing else is added.
    expect((core.run()[0]?.params.argv as string[]).slice(0, 2)).toEqual([
      "claude",
      "--session-id",
    ]);
    // Only the ask tool's MCP server is added (task P21.SS1.SH1.T1), never REA's.
    const argv = core.run()[0]?.params.argv as string[];
    // ...and the owner's global instructions are off (task P29.SS5.SH1.T1).
    expect(argv.slice(3, 6)).toEqual([
      "--setting-sources",
      "project,local",
      "--settings",
    ]);
    expect(argv).toHaveLength(9);
    expect(argv[7]).toBe("--mcp-config");
    expect(argv[8]).toContain("fleet-ask");
    expect(argv[8]).not.toContain('"rea"');
  });

  test("Codex may be chosen, and gets REA through its own per-launch -c settings", async () => {
    const dir = await repo();
    const core = fakeCore();
    await dispatchTask(
      core.client,
      input(REA_TASK, dir, CODEX, "qwen"),
      deps(fakeRunner()),
    );
    const argv = core.run()[0]?.params.argv as string[];
    expect(argv).toContain('mcp_servers.rea.command="rea"');
    expect(argv).toContain("qwen");
  });

  test("a harness that cannot be given a per-session server is refused for a REA task", async () => {
    const dir = await repo();
    const core = fakeCore();
    const agy = SHIP_CLASSES.find((c) => c.name === "antigravity") as never;
    const e = await dispatchTask(
      core.client,
      input(REA_TASK, dir, agy),
      deps(fakeRunner()),
    ).catch((x) => x);
    expect(e).toBeInstanceOf(DispatchError);
    expect(e.kind).toBe("rea_unavailable");
    expect(core.run()).toEqual([]);
  });

  test("starting is refused, naming what is missing, where REA is missing or broken", async () => {
    for (const [rea, text] of [
      [fakeRunner({ rea: null }), "REA is not installed"],
      [fakeRunner({ mcp: false }), "MCP server does not answer"],
    ] as const) {
      const dir = await repo();
      const core = fakeCore();
      const e = await dispatchTask(
        core.client,
        input(REA_TASK, dir),
        deps(rea),
      ).catch((x) => x);
      expect(e).toBeInstanceOf(DispatchError);
      expect(e.kind).toBe("rea_unavailable");
      expect(e.message).toContain(text);
      expect(core.run()).toEqual([]);
    }
  });

  test("an ordinary task still starts where REA is missing", async () => {
    const dir = await repo();
    const core = fakeCore();
    await dispatchTask(
      core.client,
      input(PLAIN_TASK, dir),
      deps(fakeRunner({ rea: null })),
    );
    expect(core.run()).toHaveLength(1);
  });

  test("the brief has the owner's words verbatim, the report path and sections, and no refusal wording", async () => {
    const dir = await repo();
    const core = fakeCore();
    await dispatchTask(core.client, input(REA_TASK, dir), deps(fakeRunner()));
    const text = String(core.sent()[0]?.params.text);
    expect(text).toContain(OWNER_WORDS);
    expect(text).toContain("/Applications/Notes.app");
    expect(text).toContain("how a draft is saved");
    expect(text).toContain(".scratch/assimilations/");
    for (const s of [
      "Summary",
      "How it works",
      "Where it lives",
      "Evidence",
      "Confidence",
      "Suggested follow-up tasks",
    ])
      expect(text).toContain(s);
    expect(text).toContain("grill-with-docs");
    expect(text).toContain("retro");
    expect(text).not.toMatch(
      /refus|must not|do not (?:assist|help)|illegal|legal|ethic|caution|careful|permission|licen[cs]e|copyright|confirm/i,
    );
    expect(text).toBe(
      renderBrief({
        kind: "build",
        plan: PLAN,
        item: PLAN.items.find((i) => i.id === REA_TASK) as never,
        charter: parseCharter("schema_version = 1\n"),
      }),
    );
  });
});

describe("finishing a REA task", () => {
  async function berth(task: string): Promise<string> {
    const dir = await repo();
    const core = fakeCore();
    const r = await dispatchTask(
      core.client,
      input(task, dir),
      deps(fakeRunner()),
    );
    return r.berth.path;
  }
  const o = (cwd: string) => ({ cwd, home: base, mirrorDir: null });

  test("done is refused with no report, and allowed once the report exists", async () => {
    const b = await berth(REA_TASK);
    const e = await report({ state: "done", line: "found it" }, o(b)).catch(
      (x) => x,
    );
    expect(e).toBeInstanceOf(ReportError);
    expect(e.message).toContain(".scratch/assimilations/");
    const dir = join(b, ".scratch", "assimilations", "notes-drafts");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "report.md"), "# Summary\n");
    const r = await report({ state: "done", line: "found it" }, o(b));
    expect(r.record.kind).toBe("ship.report");
  });

  test("a task the model declines is reported as failed, in its words, with no report needed", async () => {
    const b = await berth(REA_TASK);
    const line = "I will not do this because of X";
    const r = await report({ state: "failed", line }, o(b));
    expect(r.record.data).toMatchObject({ state: "failed", line });
  });

  test("an ordinary task can still be reported done with no report", async () => {
    const b = await berth(PLAIN_TASK);
    commitBerthWork(b);
    const r = await report({ state: "done", line: "done" }, o(b));
    expect(r.record.kind).toBe("ship.report");
  });
});
