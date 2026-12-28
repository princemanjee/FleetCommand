// P10.SS1.SH1.T9, bug B7: "dashboard totals are wrong". The audit against the session logs found:
// 1. Every Claude model whose name holds "opus" was priced at the Opus 4 list price ($15 in, $75 out, $1.50 a
//    million cache reads, $18.75 cache writes). Claude Code ran on claude-opus-5-5 ($4 / $20, cache reads $0.20,
//    cache writes 1.25x input for 5 minutes and 2x for 1 hour), so 29 Nov's 478M cache reads cost ~$723 instead of ~$83.
// 2. A resumed Claude Code session copies the replies it carries into its new log; each log was counted on its
//    own, so the same reply (same message id) was counted once per log that holds it (68M cache reads on 29 Nov).
// 3. With one fleet's StarFleet Command read and another's not (the Mac's keychain), the unread fleet's
//    session-log estimate was worked out and then left out of the totals.
// 4. A fleet that could not be reached at all was dropped from "All fleets" without a word, so the status line
//    showed one machine's money as the whole.
// The same command in PowerShell and zsh: bun test test/b7-dashboard-totals.test.ts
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
import { joinPath, type Platform } from "../src/paths.ts";
import { localDay, readSessionUsage } from "../src/session-logs.ts";
import { priceFor, rowCost } from "../src/usage.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const row = (model: string, t: Partial<Record<string, number>>) => ({
  agent: "claude" as const,
  day: "2026-11-29",
  model,
  cwd: "",
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite1h: 0,
  messages: 1,
  ...t,
});
const M = 1e6;
const cost = (model: string, t: Partial<Record<string, number>>) =>
  Math.round((rowCost(row(model, t)) ?? Number.NaN) * 1e4) / 1e4;

describe("B7: list prices per model (src/usage.ts)", () => {
  it("prices claude-opus-5-5 at $4 / $20, cache reads $0.20", () => {
    expect(cost("claude-opus-5-5", { input: M })).toBe(4);
    expect(cost("claude-opus-5-5", { output: M })).toBe(20);
    expect(cost("claude-opus-5-5", { cacheRead: M })).toBe(0.2);
  });
  // Task P30.SS1.SH1.T27: with no price for it a day of 57M tokens read as 0.06 USD.
  it("prices claude-opus-5-6 and claude-sonnet-5-6 as the version before them", () => {
    expect(cost("claude-opus-5-6", { input: M })).toBe(4);
    expect(cost("claude-opus-5-6", { output: M })).toBe(20);
    expect(cost("claude-opus-5-6[1m]", { cacheRead: M })).toBe(0.2);
    expect(cost("claude-sonnet-5-6", { input: M, output: M })).toBe(12);
  });
  it("prices a cache write at 1.25x input for 5 minutes and 2x for 1 hour", () => {
    expect(cost("claude-opus-5-5", { cacheWrite: M })).toBe(5);
    expect(cost("claude-opus-5-5", { cacheWrite: M, cacheWrite1h: M })).toBe(8);
  });
  it("29 Nov on the PC: 482M cache reads, 13M 1-hour writes, 1.16M out cost ~$215, not ~$1055", () => {
    const c = cost("claude-opus-5-5", {
      input: 4012,
      output: 1163696,
      cacheRead: 482346616,
      cacheWrite: 13041517,
      cacheWrite1h: 13041517,
    });
    expect(c).toBeGreaterThan(200);
    expect(c).toBeLessThan(230);
  });
  it("keeps each generation's own price", () => {
    expect(priceFor("claude-opus-5")).toMatchObject({ input: 5, output: 25 });
    expect(priceFor("claude-opus-4-5-20251101")).toMatchObject({
      input: 5,
      cacheRead: 0.5,
    });
    expect(priceFor("claude-opus-4-1-20250805")).toMatchObject({
      input: 15,
      output: 75,
    });
    expect(priceFor("claude-sonnet-5-5")).toMatchObject({
      input: 2,
      cacheRead: 0.1,
    });
    expect(priceFor("claude-sonnet-4-6")).toMatchObject({ input: 3 });
    expect(priceFor("claude-haiku-5-5")).toMatchObject({
      input: 0.1,
      output: 0.5,
    });
    expect(priceFor("claude-haiku-4-5-20251001")).toMatchObject({ input: 1 });
    expect(priceFor("claude-fable-5-2")).toMatchObject({
      input: 8,
      cacheRead: 0.2,
    });
    expect(priceFor("claude-opus-5-5[1m]")).toMatchObject({ input: 4 });
  });
  it("leaves a model it does not know unpriced rather than guessing", () => {
    expect(priceFor("claude-opus-9")).toBeUndefined();
  });
});

describe("B7: a reply copied into a resumed session's log counts once (src/session-logs.ts)", () => {
  let dir: string;
  let home: string;
  const ts = new Date().toISOString();
  const day = localDay(ts) as string;
  const line = (id: string, req: string, out: number) =>
    `${JSON.stringify({
      type: "assistant",
      timestamp: ts,
      requestId: req,
      message: {
        id,
        model: "claude-opus-5-5",
        usage: {
          input_tokens: 1,
          output_tokens: out,
          cache_read_input_tokens: 1000,
          cache_creation_input_tokens: 10,
          cache_creation: {
            ephemeral_5m_input_tokens: 0,
            ephemeral_1h_input_tokens: 10,
          },
        },
      },
    })}\n`;
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "fc-b7-")));
    home = join(dir, "home");
    mkdirSync(join(home, ".claude", "projects", "p"), { recursive: true });
    // The first session, then the resumed one: it carries m1 and m2 and adds m3.
    writeFileSync(
      join(home, ".claude", "projects", "p", "first.jsonl"),
      line("m1", "r1", 100) + line("m2", "r2", 200),
    );
    writeFileSync(
      join(home, ".claude", "projects", "p", "resumed.jsonl"),
      line("m1", "r1", 100) + line("m2", "r2", 200) + line("m3", "r3", 300),
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("totals m1, m2 and m3 once each", () => {
    const r = readSessionUsage({ home, cacheFile: join(dir, "c.json") });
    const c = r.rows.filter((x) => x.agent === "claude");
    expect(c.reduce((n, x) => n + x.output, 0)).toBe(600);
    expect(c.reduce((n, x) => n + x.cacheRead, 0)).toBe(3000);
    expect(c.reduce((n, x) => n + x.cacheWrite1h, 0)).toBe(30);
    expect(c[0]?.day).toBe(day);
  });
  it("the cached read gives the same totals", () => {
    const r = readSessionUsage({ home, cacheFile: join(dir, "c.json") });
    expect(r.rows.reduce((n, x) => n + x.output, 0)).toBe(600);
  });
  it("when the first log is deleted, the resumed log's copies count instead", () => {
    rmSync(join(home, ".claude", "projects", "p", "first.jsonl"));
    const r = readSessionUsage({ home, cacheFile: join(dir, "c.json") });
    expect(r.rows.reduce((n, x) => n + x.output, 0)).toBe(600);
  });
});

describe("B7: every fleet's money is in the totals (mods/fleet-view/spendview.js)", () => {
  const p = { platform: process.platform as Platform };
  const dirMod = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  let spend: any;
  beforeAll(async () => {
    resetSharedStore();
    spend = await import(
      pathToFileURL(joinPath(p, dirMod, "spendview.js")).href
    );
  });
  const zero = { requests: 0, input: 0, output: 0, cost_usd: 0 };
  const panel = {
    day: "2026-11-29",
    total: zero,
    week: { since: "2026-11-23", until: "2026-11-29", total: zero },
    month: { since: "2026-11-01", until: "2026-11-29", total: zero },
    agents: [{ agent: "claude", gateway_tokens: 0 }],
  };
  const pc = {
    days: [
      {
        day: "2026-11-28",
        agents: { claude: { input: 1, output: 1, costUsd: 300 } },
      },
      {
        day: "2026-11-29",
        agents: { claude: { input: 1, output: 1, costUsd: 200 } },
      },
    ],
  };
  const mac = {
    days: [
      {
        day: "2026-11-28",
        agents: { claude: { input: 1, output: 1, costUsd: 60 } },
      },
      {
        day: "2026-11-29",
        agents: { claude: { input: 1, output: 1, costUsd: 40 } },
      },
    ],
  };
  const state = (extra = {}) => {
    const out = [spend.outsideUsage(pc, panel.agents)];
    return {
      panel,
      err: "macstudios-mac-studio: User interaction is not allowed.",
      logs: spend.logSpend([mac], "2026-11-29"),
      logsWeek: spend.logSpend([mac], "2026-11-29", "2026-11-23"),
      logsMonth: spend.logSpend([mac], "2026-11-29", "2026-11-01"),
      outside: spend.logSpend(out, "2026-11-29"),
      outsideWeek: spend.logSpend(out, "2026-11-29", "2026-11-23"),
      outsideMonth: spend.logSpend(out, "2026-11-29", "2026-11-01"),
      ...extra,
    };
  };

  it("a fleet whose panel failed still adds its session-log estimate", () => {
    const st = state();
    expect(spend.spendTile(st).value).toBe("~$240");
    expect(spend.spendWeek(st).value).toBe("~$600");
    expect(spend.spendMonth(st).value).toBe("~$600");
  });
  it("a fleet that could not be reached is named, never silently left out", () => {
    const st = state({
      unread: ["macstudios-mac-studio"],
      err: null,
      logs: null,
      logsWeek: null,
      logsMonth: null,
    });
    expect(spend.spendTile(st).value).toBe("~$200");
    expect(spend.spendTile(st).sub).toContain("Mac not counted");
    expect(spend.moneyLine(st, { hist: null })).toContain("MAC NOT COUNTED");
  });
});

describe("B7: the Dollars wasted tile reads again after a mod reload (mods/fleet-view/waste.js)", () => {
  const p = { platform: process.platform as Platform };
  const dirMod = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
  // The PC's Dashboard showed $4,067.00 and 406 failures (newest 11:11) at 18:04 while fleetctl waste said
  // $4,124 and 416: a reload had stranded the read in flight, and its "busy" flag (kept on globalThis across the
  // reload) stayed set, so the tile never read the log again. A read older than READ_STALE counts as gone.
  it("a busy flag left by a stranded read does not stop the next read", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.__fvWaste = {
      rep: { file: "x", total: 4067, count: 406 },
      err: null,
      at: 0,
      next: 0,
      fails: 0,
      mark: null,
      statAt: 0,
      busy: true,
    };
    const waste = await import(
      pathToFileURL(joinPath(p, dirMod, "waste.js")).href
    );
    let spawned = 0;
    waste.ensureWaste({ spawn: () => spawned++, notify() {} }, Date.now());
    expect(spawned).toBe(1);
  });
  it("a read in flight still blocks a second one", async () => {
    const g = globalThis as unknown as Record<string, { busy: unknown }>;
    const waste = await import(
      pathToFileURL(joinPath(p, dirMod, "waste.js")).href
    );
    (g.__fvWaste as { busy: unknown }).busy = Date.now();
    let spawned = 0;
    waste.ensureWaste({ spawn: () => spawned++, notify() {} }, Date.now());
    expect(spawned).toBe(0);
  });
});

describe("B7: Tokens today reads again after a mod reload (mods/fleet-view/dashboard.js)", () => {
  const p = { platform: process.platform as Platform };
  const dirMod = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
  it("a busy flag left by a stranded read does not stop the next read; one in flight does", async () => {
    resetSharedStore();
    const dash = await import(
      pathToFileURL(joinPath(p, dirMod, "dashboard.js")).href
    );
    const now = Date.now();
    expect(
      dash.usageReadDue({ busy: true, at: 0, sel: null }, "all", now),
    ).toBe(true);
    expect(dash.usageReadDue({ busy: now, at: 0, sel: null }, "all", now)).toBe(
      false,
    );
    expect(
      dash.usageReadDue({ busy: 0, at: now, sel: "all" }, "all", now),
    ).toBe(false);
  });
});

describe("B7: the status line's NEED YOU is the Dashboard's Needs you (mods/fleet-view/lcars.js)", () => {
  const p = { platform: process.platform as Platform };
  const dirMod = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
  it("counts the Mailbox's open items, not blocked and waiting agents", async () => {
    resetSharedStore();
    const lcars = await import(
      pathToFileURL(joinPath(p, dirMod, "lcars.js")).href
    );
    // 29 Nov 18:04: 3 working, 1 waiting for orders, 2 finished; 13 open Mailbox items.
    const F = { working: 3, waiting: 1, blocked: 0, review: 2 };
    expect(lcars.statusCounts(F, [], 13)).toEqual({
      working: 3,
      blocked: 13,
      done: 2,
    });
    // Not read yet: not known. One agent that asks and two that wait for orders read as 03 (P30.SS2.SH4.T6).
    expect(
      lcars.statusCounts({ ...F, asks: 1, waiting: 2 }, [], undefined).blocked,
    ).toBeNull();
  });
});

describe("B7: the fleet watcher is not an agent (mods/fleet-view/lib.js)", () => {
  const p = { platform: process.platform as Platform };
  const dirMod = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
  // 29 Nov 18:04: Agents working read 3 of 6, the status line 03 WORKING, while fleetctl agent ls listed 4 agents
  // and 1 working: the PC's and the Mac's fleet-watcher terminals (role watcher) were counted as working agents.
  it("shipCounts leaves the watcher terminals out", async () => {
    resetSharedStore();
    const lib = await import(pathToFileURL(joinPath(p, dirMod, "lib.js")).href);
    const watcher = (addr: string) => ({
      loose: true,
      slug: `loose-${addr}`,
      tasks: [],
      agents: [
        {
          name: "fleet-watcher",
          role: "watcher",
          term: { address: addr, role: "watcher" },
        },
      ],
    });
    const c = lib.shipCounts([watcher("t1"), watcher("mac/t2")]);
    expect(
      Object.values(c as Record<string, number>).reduce((n, x) => n + x, 0),
    ).toBe(0);
    expect(lib.agentCount([watcher("t1")])).toBe(0);
  });
});

describe("B7: the totals name every fleet they leave out (mods/fleet-view/spendview.js)", () => {
  const p = { platform: process.platform as Platform };
  const dirMod = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
  // 29 Nov 18:32: the PC's selector was on "This fleet", so its status line read ~$4595 SINCE SEP 2023 for the
  // PC alone and said nothing, while the Mac's, on "All fleets", added both.
  it("a fleet the selector leaves out is not counted, and said so", async () => {
    resetSharedStore();
    const spend = await import(
      pathToFileURL(joinPath(p, dirMod, "spendview.js")).href
    );
    const choices = [
      { value: "local", local: true, reachable: true },
      { value: "macstudios-mac-studio", reachable: true },
      { value: "all", all: true, reachable: true },
    ];
    expect(spend.notCounted(choices, ["local"])).toEqual([
      "macstudios-mac-studio",
    ]);
    expect(
      spend.notCounted(choices, ["local", "macstudios-mac-studio"]),
    ).toEqual([]);
    expect(spend.unreadNote(["macstudios-mac-studio"])).toBe(
      " · Mac not counted",
    );
  });
});
