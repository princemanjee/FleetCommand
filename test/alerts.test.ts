// Plan task 94: a blocked Commander or an opened decision raises exactly one notification
// within 5 seconds. The commands are checked for Windows and macOS as data; the timing runs
// a real watcher with a recording runner, so nothing pops up on the machine.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type AlertCommand,
  alertCommands,
  alertFromRecord,
  handleRecord,
} from "../src/alerts.ts";
import { commission } from "../src/commission.ts";
import { appendEvent, makeRecord } from "../src/ledger.ts";
import { runWatcher } from "../src/watcher.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-al-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const rec = (state: string, line: string, actor = "berth-a", key?: string) =>
  makeRecord({
    kind: "ship.report",
    actor,
    data: { state, line, ...(key === undefined ? {} : { key }) },
  });

describe("triggers", () => {
  test("blocked and needs-decision raise; others do not", () => {
    expect(alertFromRecord("p", rec("blocked", "x"))?.kind).toBe("blocked");
    expect(alertFromRecord("p", rec("needs-decision", "x"))?.kind).toBe(
      "decision",
    );
    for (const s of ["working", "done", "failed", "paused", "resolved"])
      expect(alertFromRecord("p", rec(s, "x"))).toBeUndefined();
  });
});

describe("commands", () => {
  const a = alertFromRecord("proj", rec("blocked", 'say "hi" & <go>'))!;
  test("macOS: notification with a sound, then the badge", () => {
    const c = alertCommands(a, "darwin", 3);
    expect(c).toHaveLength(2);
    expect(c[0]?.program).toBe("osascript");
    expect(c[0]?.args[1]).toContain('sound name "Glass"');
    expect(c[0]?.args[1]).toContain('\\"hi\\"');
    expect(c[1]?.args.join(" ")).toContain('badgeLabel = "3"');
  });
  test("Windows: one PowerShell toast that also plays a sound", () => {
    const c = alertCommands(a, "win32", 1);
    expect(c).toHaveLength(1);
    expect(c[0]?.program).toBe("powershell");
    const script = c[0]?.args.at(-1) ?? "";
    expect(script).toContain("SystemSounds");
    expect(script).toContain("&lt;go&gt;");
  });
  test("Linux raises nothing", () => {
    expect(alertCommands(a, "linux", 1)).toEqual([]);
  });
});

describe("once per event and the badge count", () => {
  test("a repeated record is silent; resolved lowers the badge", () => {
    const home = join(base, "home1");
    mkdirSync(home, { recursive: true });
    const ran: AlertCommand[] = [];
    const o = {
      fleetHome: home,
      platform: "darwin",
      run: (c: AlertCommand) => void ran.push(c),
    };
    const b = rec("blocked", "stuck", "berth-a", "k1");
    expect(handleRecord("p", b, o)).toBeDefined();
    expect(handleRecord("p", b, o)).toBeUndefined();
    expect(ran).toHaveLength(2);
    handleRecord("p", rec("needs-decision", "pick", "berth-b"), o);
    expect(ran.at(-1)?.args.join(" ")).toContain('badgeLabel = "2"');
    handleRecord("p", rec("resolved", "ok", "berth-a", "k1"), o);
    expect(ran.at(-1)?.args.join(" ")).toContain('badgeLabel = "1"');
  });
});

describe("watcher", () => {
  test("a blocked report raises exactly one alert within 5 seconds", async () => {
    const root = join(base, "repo");
    const home = join(base, "home2");
    mkdirSync(root, { recursive: true });
    mkdirSync(home, { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: root });
    process.env.FLEET_HOME = home;
    commission(root);
    const ran: AlertCommand[] = [];
    const stop = new AbortController();
    const done = runWatcher({
      fleetHome: home,
      connect: null,
      pollMs: 100,
      verifyMs: null,
      monitorMs: null,
      providerMs: null,
      routeMs: null,
      memoryMs: null,
      budgetCheckMs: null,
      signal: stop.signal,
      alerts: (n, r) =>
        void handleRecord(n, r, {
          fleetHome: home,
          platform: "win32",
          run: (c) => void ran.push(c),
        }),
    });
    await sleep(300);
    const t0 = Date.now();
    await appendEvent(root, {
      kind: "ship.report",
      actor: "berth-a",
      data: { state: "blocked", line: "stuck" },
    });
    while (ran.length === 0 && Date.now() - t0 < 5000) await sleep(50);
    await sleep(600);
    stop.abort();
    await done;
    expect(ran).toHaveLength(1);
    expect(Date.now() - t0).toBeLessThan(6600);
  });
});
