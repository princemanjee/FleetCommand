// Plan task 70: the daily report, usage and limits, Sector statistics and the session-log
// reader. The same command in PowerShell and zsh: bun test test/reports.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { localDay, readSessionUsage } from "../src/session-logs.ts";

function git(cwd: string, ...args: string[]) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
}

let dir: string;
let home: string;
let repo: string;
const ts = new Date().toISOString();
const day = localDay(ts) as string;

const claudeLine = (id: string, out: number) =>
  `${JSON.stringify({
    type: "assistant",
    timestamp: ts,
    message: {
      id,
      model: "claude-sonnet-5-5",
      usage: {
        input_tokens: 10,
        output_tokens: out,
        cache_read_input_tokens: 100,
        cache_creation_input_tokens: 5,
      },
    },
  })}\n`;

const codexLines = () =>
  [
    { timestamp: ts, type: "turn_context", payload: { model: "gpt-5-codex" } },
    {
      timestamp: ts,
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { total_tokens: 300 },
          last_token_usage: {
            input_tokens: 200,
            cached_input_tokens: 150,
            output_tokens: 100,
          },
        },
      },
    },
  ]
    .map((l) => `${JSON.stringify(l)}\n`)
    .join("");

async function run(args: string[], cwd = repo) {
  const out: string[] = [];
  const err: string[] = [];
  const prev = process.cwd();
  process.chdir(cwd);
  try {
    const code = await main(
      args,
      (l) => out.push(l),
      (l) => err.push(l),
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    process.chdir(prev);
  }
}

// usage and report daily read the agents' logs under the home folder. Bun's
// os.homedir() keeps the start-up home even when process.env.HOME changes, so
// these run fleetctl in a child whose start-up home is the test home.
function runInHome(args: string[]) {
  const r = spawnSync(
    process.execPath,
    [join(import.meta.dir, "..", "src", "cli.ts"), ...args],
    {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        // bun test runs in UTC; the child keeps the same day as the test.
        TZ: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    },
  );
  return { code: r.status, out: r.stdout, err: r.stderr };
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "fc-reports-")));
  home = join(dir, "home");
  repo = join(dir, "repo");
  mkdirSync(join(home, ".claude", "projects", "p"), { recursive: true });
  mkdirSync(join(home, ".codex", "sessions", "2026"), { recursive: true });
  mkdirSync(repo);
  writeFileSync(
    join(home, ".claude", "projects", "p", "a.jsonl"),
    claudeLine("m1", 50) + claudeLine("m1", 50) + claudeLine("m2", 20),
  );
  writeFileSync(
    join(home, ".codex", "sessions", "2026", "rollout-1.jsonl"),
    codexLines(),
  );
  process.env.FLEET_HOME = join(dir, "fleet-home");
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "README.md"), "x\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("session log reader", () => {
  test("totals both agents and counts a repeated reply once", () => {
    const r = readSessionUsage({ home, cacheFile: join(dir, "c1.json") });
    const claude = r.rows.find((x) => x.agent === "claude");
    expect(claude).toMatchObject({
      day,
      input: 20,
      output: 70,
      cacheRead: 200,
      cacheWrite: 10,
      messages: 2,
    });
    expect(r.rows.find((x) => x.agent === "codex")).toMatchObject({
      model: "gpt-5-codex",
      input: 50,
      output: 100,
      cacheRead: 150,
    });
  });

  test("reads only what was appended, and waits for a half line", () => {
    const cacheFile = join(dir, "c2.json");
    const log = join(home, ".claude", "projects", "p", "a.jsonl");
    expect(readSessionUsage({ home, cacheFile }).filesRead).toBe(2);
    expect(readSessionUsage({ home, cacheFile }).filesRead).toBe(0);
    appendFileSync(log, claudeLine("m3", 5).slice(0, 30));
    const half = readSessionUsage({ home, cacheFile });
    expect(half.rows.find((x) => x.agent === "claude")?.messages).toBe(2);
    appendFileSync(log, claudeLine("m3", 5).slice(30));
    const full = readSessionUsage({ home, cacheFile });
    expect(full.filesRead).toBe(1);
    expect(full.rows.find((x) => x.agent === "claude")?.messages).toBe(3);
  });
});

describe("commands", () => {
  test("usage --json prices tokens per day", async () => {
    const r = runInHome(["usage", "--json"]);
    expect(r.code).toBe(0);
    const u = JSON.parse(r.out);
    expect(u.days.length).toBeGreaterThan(0);
    expect(u.total.tokens).toBeGreaterThan(0);
    expect(u.limits.planLimit).toBeNull();
  });

  test("report daily --json returns a populated object", async () => {
    const r = runInHome(["report", "daily", "--json", "--date", day]);
    expect(r.code).toBe(0);
    const d = JSON.parse(r.out);
    expect(d.date).toBe(day);
    expect(d.spacedock).not.toBeNull();
    expect(d.tasks).toBeDefined();
    expect(d.decisions).toEqual({ open: [], answered: [] });
    expect(d.usage.total.tokens).toBeGreaterThan(0);
  });

  test("stats --json returns processor, memory and disk", async () => {
    const r = await run(["stats", "--json"]);
    expect(r.code).toBe(0);
    const s = JSON.parse(r.out);
    expect(s.cpu.cores).toBeGreaterThan(0);
    expect(s.memory.totalBytes).toBeGreaterThan(0);
    expect(s.disk.totalBytes).toBeGreaterThan(0);
  });

  test("a bad date is refused", async () => {
    for (const bad of ["yesterday", "2026-13-01", "2026-02-30"]) {
      const r = await run(["report", "daily", "--date", bad]);
      expect(r.code).toBe(1);
      expect(r.err).toContain(
        "fleetctl report daily: the date must be a real date as YYYY-MM-DD",
      );
    }
    const rJson = await run([
      "report",
      "daily",
      "--date",
      "2026-02-30",
      "--json",
    ]);
    expect(rJson.code).toBe(1);
    expect(rJson.err).toContain(
      "fleetctl report daily: the date must be a real date as YYYY-MM-DD",
    );
    const u = await run(["usage", "--since", "2026-02-30"]);
    expect(u.code).toBe(1);
    expect(u.err).toContain(
      "fleetctl usage: the date must be a real date as YYYY-MM-DD",
    );
  });
});
