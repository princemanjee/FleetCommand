// Task P20.SS2.SH1.T1: usage.tokens records, `fleetctl usage backfill` run twice, resume and reset.
// Run: bun test test/token-backfill.test.ts
import { afterAll, beforeAll, expect, test } from "bun:test";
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
import { runEventsCommand } from "../src/events-cli.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { runReportQuery } from "../src/report-cli.ts";
import { writeTokenRecords } from "../src/token-ledger.ts";

let home: string;
let repo: string;
const ts = new Date().toISOString();

const claude = (id: string, input: number, out: number, cacheRead = 0) =>
  `${JSON.stringify({
    type: "assistant",
    timestamp: ts,
    message: {
      id,
      model: "claude-sonnet-5-5",
      usage: {
        input_tokens: input,
        output_tokens: out,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: 2,
      },
    },
  })}\n`;

const codex = (input: number, cached: number, out: number) =>
  `${JSON.stringify({
    timestamp: ts,
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: {
          input_tokens: input,
          cached_input_tokens: cached,
          output_tokens: out,
        },
        last_token_usage: {
          input_tokens: input,
          cached_input_tokens: cached,
          output_tokens: out,
        },
      },
    },
  })}\n`;

const session = (task: string, cls: string, id: string) =>
  appendEvent(
    repo,
    {
      kind: "ship.session",
      data: {
        task,
        class: cls,
        session: id,
        berth: join(repo, "b"),
        sector: "x",
      },
    },
    { mirrorDir: null, home },
  );

beforeAll(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "fc-token-backfill-")));
  repo = join(home, "repo");
  mkdirSync(join(repo, ".fleet"), { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: repo });
  const proj = join(home, ".claude", "projects", "p");
  mkdirSync(proj, { recursive: true });
  // A: three replies, one logged twice (once per content block).
  writeFileSync(
    join(proj, "sess-a.jsonl"),
    claude("m1", 10, 100, 500) +
      claude("m1", 10, 100, 500) +
      claude("m2", 5, 40),
  );
  // A resumed Claude session carries m1 and m2 again, then adds m3.
  writeFileSync(
    join(proj, "sess-a2.jsonl"),
    claude("m1", 10, 100, 500) + claude("m2", 5, 40) + claude("m3", 7, 9),
  );
  // Codex: a reset in the middle (the total goes back down), then a repeat of the last total.
  const cdir = join(home, ".codex", "sessions", "2026");
  mkdirSync(cdir, { recursive: true });
  writeFileSync(
    join(cdir, "rollout-2026-01-01T00-00-00-cdx-1.jsonl"),
    codex(1000, 800, 50) +
      codex(2000, 1700, 120) +
      codex(300, 100, 10) +
      codex(500, 200, 40) +
      codex(500, 200, 40),
  );
  await session("T-A", "claude-code", "sess-a");
  await session("T-A", "claude-code", "sess-a2");
  await session("T-C", "codex", "cdx-1");
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

const records = () =>
  readLedger(ledgerPath(repo, { home })).records.filter(
    (r) => r.kind === "usage.tokens",
  );

const backfill = async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runReportQuery(
    "usage",
    ["backfill", "--repo", repo, "--json"],
    {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      home,
    },
  );
  expect(err).toEqual([]);
  expect(code).toBe(0);
  return JSON.parse(out.join("\n")).spacedocks[0] as {
    written: number;
    skipped: number;
    comparisons: {
      task: string;
      before: number | null;
      after: number;
      difference: number | null;
    }[];
  };
};

test("backfill writes the records once and the second run writes nothing", async () => {
  const first = await backfill();
  expect(first.written).toBeGreaterThan(0);
  const n = records().length;
  const second = await backfill();
  expect(second.written).toBe(0);
  expect(second.skipped).toBe(3);
  expect(records().length).toBe(n);
  for (const r of records()) expect(r.data?.source).toBe("backfill");
});

test("a reset in the middle never yields a negative or doubled count", () => {
  const c = records().filter((r) => r.data?.task === "T-C");
  for (const r of c)
    for (const k of ["input", "cached", "cacheWrite", "output"])
      expect(r.data?.[k] as number).toBeGreaterThanOrEqual(0);
  const out = c.reduce((a, r) => a + (r.data?.output as number), 0);
  // 120 before the reset, then 40 - 10 = 30 after it (the reset reading itself adds nothing).
  expect(out).toBe(120 + 30);
  // The repeated last total (turn 5) adds nothing, so there is no record for it.
  expect(c.map((r) => r.data?.turn)).toEqual([1, 2, 4]);
  const first = c[0]?.data;
  expect(first?.input).toBe(200);
  expect(first?.cached).toBe(800);
});

test("a resumed Claude session adds only its new reply", () => {
  const a = records().filter((r) => r.data?.task === "T-A");
  const second = a.filter((r) => r.data?.session === "sess-a2");
  expect(second.length).toBe(1);
  expect(second[0]?.data?.output).toBe(9);
  // sess-a: m1 once (the repeated block is not counted), m2.
  const first = a.filter((r) => r.data?.session === "sess-a");
  expect(first.map((r) => r.data?.output)).toEqual([100, 40]);
});

test("the before-and-after check lists a Task that differs from the transcript reader", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-token-cmp-"));
  try {
    // Nothing is written the second time, so compare a fresh ledger copy: T-A differs (the resume's copies), T-C may not.
    const proj = join(dir, ".claude", "projects", "p");
    mkdirSync(proj, { recursive: true });
    writeFileSync(
      join(proj, "s1.jsonl"),
      claude("a", 1, 2) + claude("b", 3, 4),
    );
    const root = join(dir, "r");
    mkdirSync(join(root, ".fleet"), { recursive: true });
    await appendEvent(
      root,
      {
        kind: "ship.session",
        data: { task: "T-X", class: "claude-code", session: "s1", berth: root },
      },
      { mirrorDir: null },
    );
    const r = await writeTokenRecords(root, {
      home: dir,
      mode: "backfill",
      ledger: { mirrorDir: null },
    });
    expect(r.comparisons).toEqual([
      { task: "T-X", before: 1 + 2 + 2 + 3 + 4 + 2, after: 14, difference: 0 },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fleetctl events --kind usage.tokens --task shows one record per turn", async () => {
  const lines: string[] = [];
  const code = await runEventsCommand(
    ["--kind", "usage.tokens", "--task", "T-C", "--repo", repo, "--json"],
    { out: (l) => lines.push(l), err: () => {} },
  );
  expect(code).toBe(0);
  expect(lines.length).toBe(3);
  expect(JSON.parse(lines[0] as string).data.task).toBe("T-C");
});

test("the watcher pass writes a live session's new turns once", async () => {
  const proj = join(home, ".claude", "projects", "p");
  writeFileSync(join(proj, "sess-live.jsonl"), claude("L1", 4, 6));
  await session("T-L", "claude-code", "sess-live");
  const opts = {
    home,
    mode: "watch" as const,
    ledger: { mirrorDir: null, home },
  };
  expect((await writeTokenRecords(repo, opts)).written).toBe(1);
  expect((await writeTokenRecords(repo, opts)).written).toBe(0);
  writeFileSync(
    join(proj, "sess-live.jsonl"),
    claude("L1", 4, 6) + claude("L2", 1, 3),
  );
  expect((await writeTokenRecords(repo, opts)).written).toBe(1);
  const live = records().filter((r) => r.data?.task === "T-L");
  expect(live.map((r) => r.data?.source)).toEqual([
    "claude-code",
    "claude-code",
  ]);
  expect(live.map((r) => r.data?.turn)).toEqual([1, 2]);
});
