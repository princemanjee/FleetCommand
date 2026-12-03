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
  test("Linux: one notify-send with the title and body as plain arguments", () => {
    const c = alertCommands(a, "linux", 1);
    expect(c).toHaveLength(1);
    expect(c[0]?.program).toBe("notify-send");
    expect(c[0]?.args).toContain("--urgency=critical");
    expect(c[0]?.args.slice(-3)).toEqual([
      "--",
      "Commander blocked",
      'proj: say "hi" & <go>',
    ]);
  });
  test("another platform raises nothing", () => {
    expect(alertCommands(a, "freebsd", 1)).toEqual([]);
  });
});

describe("Linux without notify-send", () => {
  const linux = (home: string, has: boolean) => {
    mkdirSync(home, { recursive: true });
    const ran: AlertCommand[] = [];
    const logged: string[] = [];
    const o = {
      fleetHome: home,
      platform: "linux",
      run: (c: AlertCommand) => void ran.push(c),
      has: (p: string) => has && p === "notify-send",
      log: (l: string) => void logged.push(l),
    };
    return { ran, logged, o };
  };
  test("present: notify-send runs and nothing is logged", () => {
    const { ran, logged, o } = linux(join(base, "lx1"), true);
    expect(handleRecord("p", rec("blocked", "stuck"), o)).toBeDefined();
    expect(ran.map((c) => c.program)).toEqual(["notify-send"]);
    expect(logged).toEqual([]);
  });
  test("missing: nothing runs and one plain skip line is logged, once", () => {
    const { ran, logged, o } = linux(join(base, "lx2"), false);
    const b = rec("needs-decision", "pick one");
    expect(handleRecord("p", b, o)).toBeDefined();
    expect(handleRecord("p", b, o)).toBeUndefined();
    expect(ran).toEqual([]);
    expect(logged).toEqual([
      "notify-send not found, alert skipped: Decision needed: p: pick one",
    ]);
  });
  test("resolving on Linux runs no badge command", () => {
    const { ran, o } = linux(join(base, "lx3"), true);
    handleRecord("p", rec("blocked", "stuck", "berth-a", "k1"), o);
    handleRecord("p", rec("resolved", "ok", "berth-a", "k1"), o);
    expect(ran).toHaveLength(1);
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
  test("a blocked report raises exactly one alert", async () => {
    const root = join(base, "repo");
    const home = join(base, "home2");
    mkdirSync(root, { recursive: true });
    mkdirSync(home, { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: root });
    process.env.FLEET_HOME = home;
    commission(root);
    const ran: AlertCommand[] = [];
    let passes = 0;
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
      onPass: () => {
        passes++;
      },
      alerts: (n, r) =>
        void handleRecord(n, r, {
          fleetHome: home,
          platform: "win32",
          run: (c) => void ran.push(c),
        }),
    });
    // Waits are on the watcher's passes and on the alert itself, never on a stretch of time;
    // the hang guards are far above any busy machine. The five-second limit is checked by
    // the acceptance run (`fleetctl dev gate 5`).
    const hang = Date.now() + 120_000;
    while (passes < 3 && Date.now() < hang) await sleep(20);
    await appendEvent(root, {
      kind: "ship.report",
      actor: "berth-a",
      data: { state: "blocked", line: "stuck" },
    });
    while (ran.length === 0 && Date.now() < hang) await sleep(20);
    // The same record is not alerted twice: let the watcher go over it several more times.
    const seen = passes;
    while (passes < seen + 10 && Date.now() < hang) await sleep(20);
    stop.abort();
    await done;
    expect(ran).toHaveLength(1);
  });
});
