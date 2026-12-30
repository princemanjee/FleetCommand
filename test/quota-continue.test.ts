// Task P15.SS4.SH1.T1: Keep working after a usage limit resets.
// Usage-limit text on Claude Code and Antigravity screens holds the Commander with its reset
// time (`resets_at`); when the reset time arrives, or when the OmniRoute route recovers, the
// held Commanders are told to keep working once (also driving `resumeHeld` and `resumeShip`).
// All tests run in a temporary fleet home with scripted cores and fake servers; nothing real
// is touched. Run: bun test test/quota-continue.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { readBridgeLog, setBudgetHold } from "../src/bridge-log.ts";
import { commission } from "../src/commission.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { addItem } from "../src/plan-store.ts";
import {
  detectUsageLimit,
  heldCommandersOf,
  isCommanderQuotaHeld,
  parseExplicitResetTime,
  QUOTA_HELD_EVENT,
  QUOTA_RESET_MESSAGE,
  QUOTA_RESUMED_EVENT,
  quotaContinuePass,
  ROUTE_RECOVERED_MESSAGE,
  resumeQuotaHolds,
} from "../src/quota-continue.ts";
import { runRouteCommand } from "../src/route.ts";
import { BUDGET_RESUMED_KIND } from "../src/shield.ts";
import { launchShip } from "../src/ship.ts";
import { type StaleTracker, scanStale } from "../src/stale.ts";
import {
  createSupervisorRuntime,
  runSupervisorPass,
} from "../src/supervisor.ts";
import {
  FIRST_MATE_ROLE,
  listPending,
  ROLE_LABEL,
  wakeQueuePaths,
} from "../src/wake-queue.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-qc-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

async function sampleRepo(
  home: string,
  name: string,
  opts: {
    ship?: string;
    task?: string;
    shipClass?: "claude-code" | "antigravity" | "codex";
  } = {},
): Promise<string> {
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir, { fleetHome: home } as never);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({
      title: "t",
      project: name,
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [],
    })}\n`,
  );
  const ship = opts.ship ?? "s1";
  const task = opts.task ?? "t1";
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" });
  await addItem(dir, { level: "feature", id: "SS1", parent: "P1", title: "S" });
  await addItem(dir, {
    level: "sprint",
    id: ship,
    parent: "SS1",
    title: "Ship",
  });
  await addItem(dir, {
    level: "task",
    id: task,
    parent: ship,
    title: "Task 1",
    status: "doing",
  });
  await launchShip(dir, ship, { shipClass: opts.shipClass ?? "claude-code" });
  getBerth(dir, task, { ship });
  return dir;
}

function makeTerminal(
  address: string,
  opts: {
    shipClass: string;
    spacedock: string;
    task: string;
    ship?: string;
    route?: string;
    statusState?: string;
    state?: "live" | "finished";
    cwd?: string;
  },
): Terminal {
  return {
    address,
    argv: [],
    cols: 100,
    created_ms: 0,
    cwd: opts.cwd ?? "/",
    labels: {
      "fleet.role": "commander",
      "fleet.class": opts.shipClass,
      "fleet.spacedock": opts.spacedock,
      "fleet.task": opts.task,
      ...(opts.ship === undefined ? {} : { "fleet.ship": opts.ship }),
      ...(opts.route === undefined ? {} : { "fleet.route": opts.route }),
    },
    rows: 30,
    screen: "exact",
    state: opts.state ?? "live",
    status: { state: opts.statusState ?? "idle" } as never,
  } as Terminal;
}

function fakeCore(
  terminals: Terminal[],
  screens: Record<string, string>,
  opts: { failSend?: () => boolean } = {},
) {
  const sent: Array<{ terminal: string; text: string; force?: boolean }> = [];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: test double for HcClient.call
    call: (async (method: string, params: any) => {
      if (method === "hello") return { generation: 1 };
      if (method === "terminal.list") {
        const labels = (params?.labels ?? {}) as Record<string, string>;
        const filtered = terminals.filter((t) =>
          Object.entries(labels).every(([k, v]) => t.labels?.[k] === v),
        );
        return { terminals: filtered, hidden_finished: 0, machines: [] };
      }
      if (method === "terminal.get")
        return terminals.find((t) => t.address === params.terminal);
      if (method === "terminal.read") {
        return {
          complete: true,
          how: "screen",
          text: screens[params.terminal as string] ?? "",
        };
      }
      if (method === "terminal.send") {
        if (opts.failSend?.()) throw new Error("core busy");
        sent.push({
          terminal: params.terminal as string,
          text: params.text as string,
          ...(params.force ? { force: true } : {}),
        });
        return { turn: sent.length };
      }
      if (method === "machine.list") return { machines: [] };
      throw new Error(`unexpected method ${method}`);
    }) as never,
  };
  return { client, sent };
}

interface FakeServer {
  port: number;
  stop: () => Promise<void>;
}

function startFakeOmniRoute(port = 0): Promise<FakeServer> {
  return new Promise((resolve) => {
    const server: Server = createServer((_req, res) => {
      res.statusCode = 200;
      res.end('{"status":"ok"}');
    });
    server.listen(port, "127.0.0.1", () =>
      resolve({
        port: (server.address() as { port: number }).port,
        stop: () =>
          new Promise<void>((r) => {
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      }),
    );
  });
}

describe("usage-limit screen parsing", () => {
  const now = new Date("2026-12-18T14:00:00.000Z");

  test("parses Claude Code wall-clock, timezone, date, weekday, pipe-epoch and ANSI banners", () => {
    const utc = detectUsageLimit(
      "Working...\n\x1b[31m│ You've hit your limit · resets 5pm (UTC) │\x1b[0m\n>",
      { now, shipClass: "claude-code" },
    );
    expect(utc).not.toBeNull();
    expect(utc?.source).toBe("claude-code");
    expect(utc?.explicit_reset).toBe(true);
    expect(utc?.resets_at).toBe("2026-12-18T17:00:00.000Z");

    // America/Chicago in December is CST (UTC-6): 3:30pm CST = 21:30Z.
    const chicago = detectUsageLimit(
      "You've hit your limit · resets 3:30pm (America/Chicago)",
      { now, shipClass: "claude-code" },
    );
    expect(chicago?.resets_at).toBe("2026-12-18T21:30:00.000Z");

    // A wall-clock time earlier than `now` rolls forward to tomorrow.
    const nextDay = detectUsageLimit(
      "You've hit your limit · resets 11am (UTC)",
      { now, shipClass: "claude-code" },
    );
    expect(nextDay?.resets_at).toBe("2026-12-19T11:00:00.000Z");

    // Explicit date + time.
    const dated = detectUsageLimit(
      "5-hour limit reached · resets Dec 20, 3pm (UTC)",
      { now, shipClass: "claude-code" },
    );
    expect(dated?.resets_at).toBe("2026-12-20T15:00:00.000Z");

    // Weekday + time (Fri Dec 18 -> Mon Dec 21).
    const weekday = detectUsageLimit(
      "Weekly limit reached · resets Mon 12am (UTC)",
      { now, shipClass: "claude-code" },
    );
    expect(weekday?.resets_at).toBe("2026-12-21T00:00:00.000Z");

    // Pipe Unix epoch seconds.
    const epochSec = Math.floor(Date.parse("2026-12-18T18:45:00.000Z") / 1000);
    const pipe = detectUsageLimit(`Claude AI usage limit reached|${epochSec}`, {
      now,
      shipClass: "claude-code",
    });
    expect(pipe?.resets_at).toBe("2026-12-18T18:45:00.000Z");

    // Two-line wrapped notice.
    const wrapped = detectUsageLimit(
      "You've hit your limit\nResets at 2026-12-18T18:30:00Z",
      { now, shipClass: "claude-code" },
    );
    expect(wrapped?.explicit_reset).toBe(true);
    expect(wrapped?.resets_at).toBe("2026-12-18T18:30:00.000Z");

    // Fallback when no reset time is printed.
    const fallback = detectUsageLimit("You're out of extra usage", {
      now,
      shipClass: "claude-code",
      defaultResetMs: 10 * 60_000,
    });
    expect(fallback?.explicit_reset).toBe(false);
    expect(fallback?.resets_at).toBe("2026-12-18T14:10:00.000Z");
  });

  test("parses Antigravity quota-exhausted durations and timestamps", () => {
    const agy1 = detectUsageLimit(
      "You have exhausted your capacity on this model. Your quota will reset after 2h15m.",
      { now, shipClass: "antigravity" },
    );
    expect(agy1?.source).toBe("antigravity");
    expect(agy1?.explicit_reset).toBe(true);
    expect(agy1?.resets_at).toBe("2026-12-18T16:15:00.000Z");

    const agy2 = detectUsageLimit("Your quota will reset after 45m30s.", {
      now,
      shipClass: "antigravity",
    });
    expect(agy2?.resets_at).toBe("2026-12-18T14:45:30.000Z");

    const agy3 = detectUsageLimit(
      "Model quota exhausted.\nYour quota will reset in 3 hours 12 minutes.",
      { now, shipClass: "antigravity" },
    );
    expect(agy3?.resets_at).toBe("2026-12-18T17:12:00.000Z");

    const agy4 = detectUsageLimit(
      "Quota limit reached. Resets at 2026-12-18T19:00:00Z",
      { now, shipClass: "antigravity" },
    );
    expect(agy4?.resets_at).toBe("2026-12-18T19:00:00.000Z");
  });

  test("ignores code lines and banners that precede an already-sent continue message", () => {
    expect(
      detectUsageLimit(
        [
          'const msg = "You\'ve hit your limit · resets 5pm (UTC)";',
          "// Usage limit reached. Resets at 2026-12-18T17:00:00Z",
          'expect(hit).toContain("quota exhausted");',
        ].join("\n"),
        { now, shipClass: "claude-code" },
      ),
    ).toBeNull();

    // Banner above our own continue message is ignored.
    expect(
      detectUsageLimit(
        [
          "You've hit your limit · resets 5pm (UTC)",
          `> ${QUOTA_RESET_MESSAGE}`,
          "Continuing work on the tests...",
        ].join("\n"),
        { now, shipClass: "claude-code" },
      ),
    ).toBeNull();

    // A newer limit printed AFTER the continue message IS detected.
    const later = detectUsageLimit(
      [
        "You've hit your limit · resets 5pm (UTC)",
        `> ${QUOTA_RESET_MESSAGE}`,
        "Working...",
        "You've hit your limit · resets 8pm (UTC)",
      ].join("\n"),
      { now, shipClass: "claude-code" },
    );
    expect(later?.resets_at).toBe("2026-12-18T20:00:00.000Z");

    expect(parseExplicitResetTime("no time here", now)).toBeNull();
  });
});

describe("quota hold and resume at reset time", () => {
  test("Claude Code fake screen holds Commander with resets_at and tells it to keep working once at reset", async () => {
    const home = join(base, "home-claude");
    const repo = await sampleRepo(home, "repo-claude");
    const term = makeTerminal("t-claude", {
      shipClass: "claude-code",
      spacedock: "repo-claude",
      task: "t1",
      ship: "s1",
    });
    const screens: Record<string, string> = {
      "t-claude":
        "Running tests...\nYou've hit your limit · resets 5pm (UTC)\n>",
    };
    const core = fakeCore([term], screens);

    // 14:00Z: usage-limit line holds the Commander with resets_at = 17:00Z.
    const p1 = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T14:00:00.000Z"),
    });
    expect(p1.held).toHaveLength(1);
    expect(p1.held[0]?.terminal).toBe("t-claude");
    expect(p1.held[0]?.task).toBe("t1");
    expect(p1.held[0]?.resets_at).toBe("2026-12-18T17:00:00.000Z");
    expect(p1.resumed).toEqual([]);
    expect(core.sent).toEqual([]);
    expect(heldCommandersOf(home)).toHaveLength(1);

    // 16:59Z: still before reset — no duplicate hold and no continue message.
    const p2 = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T16:59:00.000Z"),
    });
    expect(p2.held).toEqual([]);
    expect(p2.resumed).toEqual([]);
    expect(core.sent).toEqual([]);

    // 17:00Z: at reset time, Commander is told to keep working, once.
    const p3 = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T17:00:00.000Z"),
    });
    expect(p3.resumed).toHaveLength(1);
    expect(p3.resumed[0]?.reason).toBe("reset");
    expect(p3.resumed[0]?.messaged).toBe(true);
    expect(core.sent).toHaveLength(1);
    expect(core.sent[0]).toEqual({
      terminal: "t-claude",
      text: QUOTA_RESET_MESSAGE,
    });
    expect(heldCommandersOf(home)).toEqual([]);

    // 17:01Z & 17:05Z: even if the static fake screen still shows the old banner, it is NOT re-held or messaged again.
    const p4 = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T17:01:00.000Z"),
    });
    const p5 = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T17:05:00.000Z"),
    });
    expect(p4.held).toEqual([]);
    expect(p4.resumed).toEqual([]);
    expect(p5.held).toEqual([]);
    expect(p5.resumed).toEqual([]);
    expect(core.sent).toHaveLength(1);

    // Ledger recorded one quota.held and one quota.resumed.
    const records = readLedger(ledgerPath(repo)).records;
    const heldEvts = records.filter((r) => r.kind === QUOTA_HELD_EVENT);
    const resumedEvts = records.filter((r) => r.kind === QUOTA_RESUMED_EVENT);
    expect(heldEvts).toHaveLength(1);
    expect(heldEvts[0]?.data?.resets_at).toBe("2026-12-18T17:00:00.000Z");
    expect(resumedEvts).toHaveLength(1);
    expect(resumedEvts[0]?.data?.reason).toBe("reset");

    // Once the screen clears and later hits a new limit, it holds again cleanly.
    screens["t-claude"] = "All tests green; working on next file...";
    await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T17:10:00.000Z"),
    });
    screens["t-claude"] = "You've hit your limit · resets 9pm (UTC)";
    const p6 = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T18:00:00.000Z"),
    });
    expect(p6.held).toHaveLength(1);
    expect(p6.held[0]?.resets_at).toBe("2026-12-18T21:00:00.000Z");
  });

  test("a held Commander whose terminal is left with only a shell is typed nothing, and its hold is dropped (P30.SS1.SH1.T30)", async () => {
    const home = join(base, "home-shell");
    await sampleRepo(home, "repo-shell");
    const term = makeTerminal("t-shell", {
      shipClass: "claude-code",
      spacedock: "repo-shell",
      task: "t1",
      ship: "s1",
    });
    const core = fakeCore([term], {
      "t-shell": "You've hit your limit · resets 5pm (UTC)\n>",
    });
    const at = (time: string) => ({
      fleetHome: home,
      now: new Date(`2026-12-18T${time}:00.000Z`),
    });
    await quotaContinuePass(core.client, at("14:00"));
    expect(heldCommandersOf(home)).toHaveLength(1);

    // The core lost its program: the same terminal is live with only a shell in it.
    const zsh = ["/bin/zsh", "-l"];
    term.argv = zsh;
    term.foreground = { argv: zsh, cwd: "/", name: "zsh", pid: 7 };
    term.status = null;
    // On route recovery and at the reset time alike.
    const recovered = await resumeQuotaHolds(core.client, {
      ...at("15:00"),
      reason: "route_recovered",
    });
    expect(recovered).toEqual([]);
    expect(heldCommandersOf(home)).toEqual([]);
    const reset = await quotaContinuePass(core.client, at("17:00"));
    expect(reset.held).toEqual([]);
    expect(reset.resumed).toEqual([]);
    expect(core.sent).toEqual([]);
  });

  test("Antigravity fake screen holds Commander with resets_at, handles blocked state, and ignores non-watched classes", async () => {
    const home = join(base, "home-agy");
    await sampleRepo(home, "repo-agy", { shipClass: "antigravity" });
    const agyTerm = makeTerminal("t-agy", {
      shipClass: "antigravity",
      spacedock: "repo-agy",
      task: "t1",
      statusState: "blocked",
    });
    const codexTerm = makeTerminal("t-codex", {
      shipClass: "codex",
      spacedock: "repo-agy",
      task: "t2",
    });
    const screens: Record<string, string> = {
      "t-agy":
        "You have exhausted your capacity on this model. Your quota will reset after 1h30m.",
      "t-codex": "Usage limit reached. Resets at 5pm (UTC)",
    };
    const core = fakeCore([agyTerm, codexTerm], screens);

    const p1 = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T14:00:00.000Z"),
    });
    expect(p1.held.map((h) => h.terminal)).toEqual(["t-agy"]);
    expect(p1.held[0]?.resets_at).toBe("2026-12-18T15:30:00.000Z");

    const p2 = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T15:30:00.000Z"),
    });
    expect(p2.resumed).toHaveLength(1);
    expect(core.sent).toEqual([
      { terminal: "t-agy", text: QUOTA_RESET_MESSAGE, force: true },
    ]);
  });

  // Task P30.SS2.SH5.T19: the core says `blocked` at the limit menu, and also at a question.
  const limit =
    "You have exhausted your capacity on this model. Your quota will reset after 1h30m.";
  for (const [what, below, typed] of [
    ["the limit menu", "  1. Wait\n  2. Upgrade", 1],
    [
      "a permission prompt under the limit text",
      " Do you want to proceed?\n ❯ 1. Yes\n   2. No",
      0,
    ],
    [
      "a question menu under the limit text",
      " Which one?\n ❯ 1. Delete the old file\n   2. Keep",
      0,
    ],
    ["upgrade as the first choice", "  1. Upgrade\n  2. Wait", 0],
    ["upgrade marked as the second", "  1. Wait\n ❯ 2. Upgrade", 0],
    ["a choice to raise the limit", "  1. Raise my limit\n  2. Stop", 0],
    [
      "a numbered list above a wait menu",
      "  1. build it\n  2. test it\n\n ❯ 1. Stop and wait\n   2. Upgrade",
      1,
    ],
    ["no menu at all", "", 1],
  ] as const)
    test(`${what}: typed ${typed} time(s) after the reset`, async () => {
      const home = join(base, `home-agy-${what.replace(/\W+/g, "-")}`);
      const name = `repo-${what.replace(/\W+/g, "-")}`;
      await sampleRepo(home, name, { shipClass: "antigravity" });
      const term = makeTerminal("t-agy", {
        shipClass: "antigravity",
        spacedock: name,
        task: "t1",
        statusState: "blocked",
      });
      const screens = { "t-agy": limit };
      const core = fakeCore([term], screens);
      const pass = (time: string) =>
        quotaContinuePass(core.client, {
          fleetHome: home,
          now: new Date(`2026-12-18T${time}:00.000Z`),
        });
      await pass("14:00");
      screens["t-agy"] = `${limit}\n${below}`;
      await pass("15:30");
      await pass("15:31");
      expect(core.sent).toHaveLength(typed);
      // A line that was held tells the First Mate, once.
      expect(listPending(wakeQueuePaths(home))).toHaveLength(1 - typed);
    });

  test("a failed terminal send keeps the hold and retries on the next pass, then sends once", async () => {
    const home = join(base, "home-retry");
    await sampleRepo(home, "repo-retry");
    const term = makeTerminal("t-retry", {
      shipClass: "claude-code",
      spacedock: "repo-retry",
      task: "t1",
    });
    let shouldFail = true;
    const core = fakeCore(
      [term],
      { "t-retry": "You've hit your limit · resets 3pm (UTC)" },
      { failSend: () => shouldFail },
    );

    await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T14:00:00.000Z"),
    });
    // At reset time, send fails -> hold stays.
    const failed = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T15:00:00.000Z"),
    });
    expect(failed.resumed).toEqual([]);
    expect(heldCommandersOf(home)).toHaveLength(1);

    // Next pass succeeds -> sent once and cleared.
    shouldFail = false;
    const ok = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T15:01:00.000Z"),
    });
    expect(ok.resumed).toHaveLength(1);
    expect(core.sent).toHaveLength(1);
    expect(heldCommandersOf(home)).toEqual([]);
  });
});

describe("OmniRoute recovery and budget-hold recovery", () => {
  test("OmniRoute route recovery drives resumeHeld and tells held Commanders to keep working once", async () => {
    const home = join(base, "home-route");
    const fake = await startFakeOmniRoute();
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({
        schema_version: 1,
        fleet_name: "test",
        memory_alpha_sector: "windows",
        starfleet_command: `http://127.0.0.1:${fake.port}`,
      }),
    );
    const repo = await sampleRepo(home, "repo-route");
    const cmdShip = makeTerminal("t-ship", {
      shipClass: "claude-code",
      spacedock: "repo-route",
      task: "t1",
      ship: "s1",
      route: "starfleet",
    });
    const cmdSolo = makeTerminal("t-solo", {
      shipClass: "antigravity",
      spacedock: "repo-route",
      task: "t2",
      route: "starfleet",
    });
    const fm = {
      address: "fm1",
      argv: [],
      cols: 80,
      created_ms: 0,
      cwd: "/",
      labels: { [ROLE_LABEL]: FIRST_MATE_ROLE },
      rows: 24,
      screen: "exact",
      state: "live",
      status: { state: "idle" } as never,
    } as Terminal;
    const screens: Record<string, string> = {
      "t-ship": "You've hit your limit · resets 8pm (UTC)",
      "t-solo":
        "You have exhausted your capacity on this model. Your quota will reset after 4h.",
    };
    const core = fakeCore([fm, cmdShip, cmdSolo], screens);

    // Hold both Commanders for usage limits (resets_at hours in the future).
    await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T14:00:00.000Z"),
    });
    expect(heldCommandersOf(home)).toHaveLength(2);

    const connect = async () =>
      ({
        request: (method: string, params: Record<string, unknown>) =>
          (
            core.client.call as (
              m: string,
              p: Record<string, unknown>,
            ) => Promise<unknown>
          )(method, params),
        close() {},
      }) as never;

    const runRoute = async (args: string[]) => {
      const out: string[] = [];
      const code = await runRouteCommand(args, {
        out: (l) => out.push(l),
        err: () => {},
        home,
        env: { FLEET_HOME: home, PATH: "", FLEET_ROUTE_GRACE_MS: "0" },
        connect,
      });
      return { code, body: JSON.parse(out[0] as string) };
    };

    // `fleetctl route status --json` surfaces the held Commanders with resets_at.
    const statusBefore = await runRoute(["status", "--json"]);
    expect(statusBefore.body.held_commanders).toHaveLength(2);
    expect(statusBefore.body.held_commanders[0].resets_at).toBe(
      "2026-12-18T20:00:00.000Z",
    );

    // OmniRoute goes down -> route check holds Ship s1 and wakes First Mate.
    await fake.stop();
    const down = await runRoute(["check", "--json"]);
    expect(down.code).toBe(1);
    expect(down.body.changed).toBe("held");

    // OmniRoute recovers -> resumeHeld resumes Ship s1 AND quota-held Commanders, each told ONCE.
    const back = await startFakeOmniRoute(fake.port);
    try {
      const up = await runRoute(["check", "--json"]);
      expect(up.code).toBe(0);
      expect(up.body.changed).toBe("resumed");

      const toShip = core.sent.filter((s) => s.terminal === "t-ship");
      const toSolo = core.sent.filter((s) => s.terminal === "t-solo");
      expect(toShip).toEqual([
        { terminal: "t-ship", text: ROUTE_RECOVERED_MESSAGE },
      ]);
      expect(toSolo).toEqual([
        { terminal: "t-solo", text: ROUTE_RECOVERED_MESSAGE },
      ]);
      expect(heldCommandersOf(home)).toEqual([]);

      const records = readLedger(ledgerPath(repo)).records;
      const resumedEvts = records.filter((r) => r.kind === QUOTA_RESUMED_EVENT);
      expect(resumedEvts).toHaveLength(2);
      expect(
        resumedEvts.every((r) => r.data?.reason === "route_recovered"),
      ).toBe(true);
    } finally {
      await back.stop();
    }
  });

  test("quotaContinuePass drives resumeShip when a Ship budget hold resets, without double-messaging", async () => {
    const home = join(base, "home-budget");
    const repo = await sampleRepo(home, "repo-budget");
    setBudgetHold(repo, "s1", {
      reason: "budget",
      limit: "daily",
      limit_usd: 10,
      held_at: "2026-12-18T10:00:00.000Z",
      resets_at: "2026-12-18T15:00:00.000Z",
      held_agents: ["t-both"],
    });
    const term = makeTerminal("t-both", {
      shipClass: "claude-code",
      spacedock: "repo-budget",
      task: "t1",
      ship: "s1",
    });
    const core = fakeCore([term], {
      "t-both": "You've hit your limit · resets 3pm (UTC)",
    });

    // At 14:00Z: holds Commander with resets_at = 15:00Z; budget hold not yet expired.
    const before = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T14:00:00.000Z"),
    });
    expect(before.held).toHaveLength(1);
    expect(before.resumedShips).toEqual([]);
    expect(core.sent).toEqual([]);

    // At 15:00Z: resumeShip clears the budget hold and messages t-both ONCE; quota hold clears without a second message.
    const atReset = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T15:00:00.000Z"),
    });
    expect(atReset.resumedShips).toHaveLength(1);
    expect(atReset.resumedShips[0]?.ship).toBe("s1");
    expect(atReset.resumed).toHaveLength(1);
    expect(atReset.resumed[0]?.messaged).toBe(false);
    expect(core.sent).toHaveLength(1);
    expect(readBridgeLog(repo, "s1")?.hold).toBeUndefined();
    expect(heldCommandersOf(home)).toEqual([]);
    expect(
      readLedger(ledgerPath(repo)).records.some(
        (r) => r.kind === BUDGET_RESUMED_KIND,
      ),
    ).toBe(true);
  });
});

describe("stale and supervisor skip quota-held Commanders", () => {
  test("scanStale skips a quota-held working Commander and runSupervisorPass skips nudging an idle one", async () => {
    const home = join(base, "home-skip");
    const repo = await sampleRepo(home, "repo-skip");
    const workingTerm = makeTerminal("t-hold-work", {
      shipClass: "claude-code",
      spacedock: "repo-skip",
      task: "t1",
      statusState: "working",
      cwd: repo,
    });
    const core = fakeCore([workingTerm], {
      "t-hold-work": "You've hit your limit · resets 6pm (UTC)",
    });

    await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T14:00:00.000Z"),
    });
    expect(isCommanderQuotaHeld(home, "t-hold-work")).toBeDefined();

    // scanStale does not wake for a held Commander.
    const wakes = wakeQueuePaths(home);
    const tracker: StaleTracker = new Map();
    await scanStale(core.client, tracker, wakes, {
      staleMs: 10,
      now: 0,
      held: (addr) => isCommanderQuotaHeld(home, addr) !== undefined,
    });
    const woken = await scanStale(core.client, tracker, wakes, {
      staleMs: 10,
      now: 100,
      held: (addr) => isCommanderQuotaHeld(home, addr) !== undefined,
    });
    expect(woken).toEqual([]);
    expect(listPending(wakes)).toEqual([]);

    // Supervisor does not send idle/ready nudges to a quota-held Commander.
    workingTerm.status = { state: "idle" } as never;
    const runtime = createSupervisorRuntime(0);
    await runSupervisorPass(core.client, runtime, {
      fleetHome: home,
      now: 1_000,
      wakes,
    });
    await runSupervisorPass(core.client, runtime, {
      fleetHome: home,
      now: 10 * 60_000,
      wakes,
    });
    expect(core.sent).toEqual([]);
  });
});

// Task P10.SS1.SH1.T135: never say the limit reset before it has (18 Dec Mac incident: three
// Antigravity workers told "reset" while agy still showed "Wait until quota resets 4:47 PM").
const AGY_MENU = (time: string) =>
  [
    "Error: ResourceExhausted 429 'Individual quota reached'",
    "  Individual quota reached",
    `  Wait until quota resets ${time}`,
    "  > 1. Wait",
    "    2. Switch model",
  ].join("\n");

describe("never say the limit reset before it has", () => {
  test("reads the reset time from the Antigravity quota menu, not the 15-minute default", () => {
    const now = new Date(2026, 11, 18, 13, 25);
    const hit = detectUsageLimit(AGY_MENU("4:47 PM"), {
      now,
      shipClass: "antigravity",
    });
    expect(hit?.explicit_reset).toBe(true);
    expect(new Date(hit?.resets_at ?? "").getTime()).toBe(
      new Date(2026, 11, 18, 16, 47).getTime(),
    );
  });

  test("a later reset time shown at the first reset defers the keep-working line until it passes", async () => {
    const home = join(base, "home-agy-menu");
    await sampleRepo(home, "repo-agy-menu", { shipClass: "antigravity" });
    const term = makeTerminal("t-menu", {
      shipClass: "antigravity",
      spacedock: "repo-agy-menu",
      task: "t1",
    });
    const screens: Record<string, string> = { "t-menu": AGY_MENU("4:47 PM") };
    const core = fakeCore([term], screens);

    const p1 = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date(2026, 11, 18, 13, 25),
    });
    expect(new Date(p1.held[0]?.resets_at ?? "").getTime()).toBe(
      new Date(2026, 11, 18, 16, 47).getTime(),
    );

    // Before the time: nothing sent (the old 15-minute default would have fired here).
    await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date(2026, 11, 18, 13, 45),
    });
    expect(core.sent).toEqual([]);

    // At 4:47 the screen shows a new menu with 6:35 PM: still nothing sent.
    screens["t-menu"] = AGY_MENU("6:35 PM");
    const p3 = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date(2026, 11, 18, 16, 48),
    });
    expect(p3.resumed).toEqual([]);
    expect(core.sent).toEqual([]);
    expect(new Date(heldCommandersOf(home)[0]?.resets_at ?? "").getTime()).toBe(
      new Date(2026, 11, 18, 18, 35).getTime(),
    );

    // Past 6:35 PM the limit line is lifted from the screen: sent once.
    screens["t-menu"] = "agy > working on the task";
    const p4 = await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date(2026, 11, 18, 18, 36),
    });
    expect(p4.resumed).toHaveLength(1);
    expect(core.sent.map((s) => s.text)).toEqual([QUOTA_RESET_MESSAGE]);
  });

  test("an Antigravity quota notice with no reset time is never resumed by the clock alone", async () => {
    const home = join(base, "home-agy-unknown");
    await sampleRepo(home, "repo-agy-unknown", { shipClass: "antigravity" });
    const term = makeTerminal("t-unk", {
      shipClass: "antigravity",
      spacedock: "repo-agy-unknown",
      task: "t1",
    });
    const core = fakeCore([term], { "t-unk": "Individual quota reached" });
    await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T14:00:00.000Z"),
    });
    await quotaContinuePass(core.client, {
      fleetHome: home,
      now: new Date("2026-12-18T14:20:00.000Z"),
    });
    expect(core.sent).toEqual([]);
    expect(heldCommandersOf(home)).toHaveLength(1);
  });
});
