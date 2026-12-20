// Task P10.SS1.SH1.T147: a Codex 0.172 Commander that hits its usage limit keeps reporting
// `working` to herdr-core while it waits out a retry that can be days away, and shows nothing on
// its screen. The only sign is a row in Codex's own log database (`<CODEX_HOME>/logs_2.sqlite`).
// The rows here are copied from the Mac's Codex log of the resume proof's run 7 (18 Dec 2026),
// where the resumed Commander's turn stopped on `rate_limit_exceeded` with a 62-hour retry.
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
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
import { getBerth } from "../src/berth.ts";
import {
  CODEX_LOG_FILE,
  codexUsageLimit,
  parseCodexRetry,
} from "../src/codex-limit.ts";
import { commission } from "../src/commission.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { appendEvent } from "../src/ledger.ts";
import { addItem } from "../src/plan-store.ts";
import {
  heldCommandersOf,
  QUOTA_RESET_MESSAGE,
  quotaContinuePass,
} from "../src/quota-continue.ts";
import { launchShip } from "../src/ship.ts";

const THREAD = "01a28ba3-3eb6-7492-96c5-6818eb188784";
const TURN = "01a28ba3-70cd-7142-8696-d30eaad38d58";
// 2026-12-18T18:11:25.342Z local (CST) = 1797639085 s.
const RETRY_TS = 1797639085;
const RETRY_BODY = `session_loop{thread_id=${THREAD}}:submission_dispatch{otel.name="op.dispatch.turn_input" submission.id="${TURN}" codex.op="turn_input"}:codex.turn_input{conversation.id=${THREAD} turn.id="${TURN}"}:turn{otel.name="session_task.turn" thread.id=${THREAD} turn.id=${TURN} model=gpt-6-luna codex.turn.reasoning_effort=medium}:session_task.run:run_turn{conversation.id=${THREAD} turn.id=${TURN}}:run_sampling_request{turn_id=${TURN} model=gpt-6-luna cwd=/private/var/folders/p8/y58k098d1hx3zyf4w03vsngc0000gn/T/p16resume-OKREA4/dock/.fleet/spacedock/cmd-E1.F1.S1.T1}:handle_response_stream_error{request=Sampling}: retrying response stream turn_id=${TURN} request=Sampling retries=1 max_retries=5 delay=222756.999737916s error_kind="rate_limit_exceeded"`;
const PREWARM_BODY = `mcp.runtime.prewarm{auth_changed=false}:mcp.runtime.refresh_if_dirty: refreshing MCP runtime thread_id=${THREAD} reasons={UserConfigReloaded}`;
const RETRY_AT = new Date((RETRY_TS + 222756.999737916) * 1000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-codex-limit-")));
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

/** A Codex home whose log database holds the given rows (Codex 0.172's `logs` table). */
function codexHome(
  name: string,
  rows: { ts: number; body: string; thread?: string; level?: string }[],
): string {
  const home = join(base, name);
  mkdirSync(home, { recursive: true });
  const db = new Database(join(home, CODEX_LOG_FILE));
  db.run(`CREATE TABLE logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, ts_nanos INTEGER NOT NULL,
    level TEXT NOT NULL, target TEXT NOT NULL, feedback_log_body TEXT, module_path TEXT,
    file TEXT, line INTEGER, thread_id TEXT, process_uuid TEXT,
    estimated_bytes INTEGER NOT NULL DEFAULT 0)`);
  for (const r of rows)
    db.run(
      "INSERT INTO logs (ts, ts_nanos, level, target, feedback_log_body, thread_id) VALUES (?, 0, ?, 'codex_core', ?, ?)",
      [r.ts, r.level ?? "WARN", r.body, r.thread ?? THREAD],
    );
  db.close();
  return home;
}

describe("parseCodexRetry", () => {
  test("reads the turn, the delay and the error kind of Codex's retry line", () => {
    expect(parseCodexRetry(RETRY_BODY)).toEqual({
      turn: TURN,
      delaySeconds: 222756.999737916,
      kind: "rate_limit_exceeded",
    });
  });

  test("any other line is not a retry", () => {
    expect(parseCodexRetry(PREWARM_BODY)).toBeNull();
  });
});

describe("codexUsageLimit", () => {
  test("run 7: the resumed turn waits out a 62-hour usage-limit retry", () => {
    const home = codexHome("run7", [
      { ts: RETRY_TS, body: RETRY_BODY },
      { ts: RETRY_TS + 330, body: PREWARM_BODY, level: "INFO" },
    ]);
    const hit = codexUsageLimit({
      codexHome: home,
      thread: THREAD,
      now: new Date((RETRY_TS + 600) * 1000),
    });
    expect(hit?.resets_at).toBe(RETRY_AT.toISOString());
    expect(hit?.line).toContain("rate_limit_exceeded");
  });

  test("once the retry time has passed it is no longer held", () => {
    const home = codexHome("passed", [{ ts: RETRY_TS, body: RETRY_BODY }]);
    expect(
      codexUsageLimit({
        codexHome: home,
        thread: THREAD,
        now: new Date(RETRY_AT.getTime() + 1000),
      }),
    ).toBeNull();
  });

  test("a later turn on the same thread means the limit no longer holds this one", () => {
    const home = codexHome("later-turn", [
      { ts: RETRY_TS, body: RETRY_BODY },
      {
        ts: RETRY_TS + 60,
        body: `session_task.run:run_turn{conversation.id=${THREAD} turn.id=01a28ba9-0000-7000-8000-000000000000}: step`,
      },
    ]);
    expect(
      codexUsageLimit({
        codexHome: home,
        thread: THREAD,
        now: new Date((RETRY_TS + 120) * 1000),
      }),
    ).toBeNull();
  });

  test("a short network retry is not a usage limit", () => {
    const home = codexHome("short", [
      {
        ts: RETRY_TS,
        body: RETRY_BODY.replace("delay=222756.999737916s", "delay=2.5s"),
      },
    ]);
    expect(
      codexUsageLimit({
        codexHome: home,
        thread: THREAD,
        now: new Date((RETRY_TS + 1) * 1000),
      }),
    ).toBeNull();
  });

  test("another thread's limit, or no log at all, is not this thread's", () => {
    const home = codexHome("other", [
      {
        ts: RETRY_TS,
        body: RETRY_BODY,
        thread: "01a28bff-0000-7000-8000-000000000000",
      },
    ]);
    const now = new Date((RETRY_TS + 600) * 1000);
    expect(
      codexUsageLimit({ codexHome: home, thread: THREAD, now }),
    ).toBeNull();
    expect(
      codexUsageLimit({ codexHome: join(base, "none"), thread: THREAD, now }),
    ).toBeNull();
  });
});

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

describe("the watcher's quota pass holds a Codex Commander at its usage limit", () => {
  test("held from Codex's log, skipped meanwhile, told to keep working at the retry time", async () => {
    const fleetHome = join(base, "fleet-home");
    const dir = join(base, "repo-codex");
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.invalid");
    git(dir, "config", "user.name", "t");
    writeFileSync(join(dir, "a.txt"), "a\n");
    git(dir, "add", "a.txt");
    git(dir, "commit", "-q", "-m", "init");
    commission(dir, { fleetHome } as never);
    writeFileSync(
      join(dir, ".fleet", "ledger", "plan.json"),
      `${JSON.stringify({ title: "t", project: "repo-codex", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
    );
    await addItem(dir, { level: "epic", id: "P1", title: "Planet" });
    await addItem(dir, {
      level: "feature",
      id: "SS1",
      parent: "P1",
      title: "S",
    });
    await addItem(dir, {
      level: "sprint",
      id: "s1",
      parent: "SS1",
      title: "Ship",
    });
    await addItem(dir, {
      level: "task",
      id: "t1",
      parent: "s1",
      title: "Task 1",
      status: "doing",
    });
    await launchShip(dir, "s1", { shipClass: "codex" });
    const berth = getBerth(dir, "t1", { ship: "s1" }).berth;
    // What dispatch and resume record: the Commander's native session.
    await appendEvent(dir, {
      kind: "ship.session",
      actor: "fleetctl",
      data: {
        task: "t1",
        class: "codex",
        session: THREAD,
        berth: berth.path,
        sector: "macos",
      },
    });
    const codex = codexHome("watch", [{ ts: RETRY_TS, body: RETRY_BODY }]);

    // The core says working, and the screen shows nothing but Codex's composer.
    const term = {
      address: "t2",
      argv: [],
      cols: 100,
      created_ms: 0,
      cwd: berth.path,
      labels: {
        "fleet.role": "commander",
        "fleet.class": "codex",
        "fleet.spacedock": "repo-codex",
        "fleet.task": "t1",
        "fleet.ship": "s1",
      },
      rows: 30,
      screen: "exact",
      state: "live",
      status: { app: "codex", state: "working" },
    } as unknown as Terminal;
    const screen =
      '• Ran fleetctl report done "Remembered the code word"\n  └ reported done\n› Ask Codex to do anything\n';
    const sent: { terminal: string; text: string }[] = [];
    const client = {
      call: (async (method: string, params: Record<string, unknown>) => {
        if (method === "terminal.list")
          return { terminals: [term], hidden_finished: 0, machines: [] };
        if (method === "terminal.read")
          return { complete: true, how: "screen", text: screen };
        if (method === "terminal.send") {
          sent.push({
            terminal: params.terminal as string,
            text: params.text as string,
          });
          return { turn: sent.length };
        }
        throw new Error(`unexpected method ${method}`);
      }) as never,
    };

    const p1 = await quotaContinuePass(client, {
      fleetHome,
      codexHome: codex,
      checkBudgetResets: false,
      now: new Date((RETRY_TS + 600) * 1000),
    });
    expect(p1.held).toHaveLength(1);
    expect(p1.held[0]?.task).toBe("t1");
    expect(p1.held[0]?.ship_class).toBe("codex");
    expect(p1.held[0]?.resets_at).toBe(RETRY_AT.toISOString());
    expect(heldCommandersOf(fleetHome)).toHaveLength(1);
    expect(sent).toEqual([]);

    const p2 = await quotaContinuePass(client, {
      fleetHome,
      codexHome: codex,
      checkBudgetResets: false,
      now: new Date(RETRY_AT.getTime() + 1000),
    });
    expect(p2.resumed).toHaveLength(1);
    expect(sent).toEqual([{ terminal: "t2", text: QUOTA_RESET_MESSAGE }]);
    expect(heldCommandersOf(fleetHome)).toEqual([]);
  });
});
