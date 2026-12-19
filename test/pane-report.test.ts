// Task P20.SS3.SH1.T1 (spec #25): report a state to herdr's pane through its
// `pane report-agent` / `release-agent` commands, with a fake herdr binary.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createPaneReporter,
  PANE_AGENT,
  PANE_SOURCE,
  PANE_TIMEOUT_MS,
  PaneReporter,
  paneState,
  paneTarget,
} from "../src/pane-report.ts";
import { REPORT_STATES } from "../src/report.ts";
import { fakeHerdr } from "./fake-herdr.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-pane-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string) => {
  const d = join(base, `${name}${n++}`);
  return d;
};

describe.skipIf(process.platform === "win32")("herdr pane report", () => {
  test("maps report states to herdr's working, blocked and idle", () => {
    expect(paneState("working")).toBe("working");
    // The ACP host's own OSC 7501 idle signal maps to herdr's idle.
    expect(paneState("idle")).toBe("idle");
    expect(paneState("needs-decision")).toBe("blocked");
    expect(paneState("blocked")).toBe("blocked");
    expect(paneState("paused")).toBe("blocked");
    expect(paneState("done")).toBe("idle");
    expect(paneState("failed")).toBe("idle");
    expect(paneState("resolved")).toBeUndefined();
    expect(paneState("bogus")).toBeUndefined();
  });

  test("does nothing unless Herdr's environment is fully set", () => {
    const h = fakeHerdr(fresh("target"));
    expect(paneTarget({})).toBeNull();
    expect(paneTarget({ ...h.env, HERDR_ENV: "0" })).toBeNull();
    expect(paneTarget({ HERDR_ENV: "1" })).toBeNull();
    expect(paneTarget({ ...h.env, HERDR_PANE_ID: "" })).toBeNull();
    expect(paneTarget({ ...h.env, HERDR_BIN_PATH: "" })).toBeNull();
    expect(paneTarget(h.env)).toEqual({
      bin: h.bin,
      pane: "w1:p2",
      env: h.env,
    });
    expect(createPaneReporter({})).toBeNull();
    expect(createPaneReporter(h.env)).toBeInstanceOf(PaneReporter);
  });

  test("default timeout is 2 s", () => {
    expect(PANE_TIMEOUT_MS).toBe(2000);
  });

  for (const [state, expected] of [
    ["working", "working"],
    ["needs-decision", "blocked"],
    ["blocked", "blocked"],
    ["paused", "blocked"],
    ["done", "idle"],
    ["failed", "idle"],
  ] as const) {
    test(`${state} is sent as ${expected} with the line as --message`, async () => {
      const h = fakeHerdr(fresh("map"));
      const r = createPaneReporter(h.env);
      await r?.report(state, "a line for the pane");
      const reports = h.reports();
      expect(reports).toHaveLength(1);
      const c = reports[0] as string[];
      // Pane id first, then --option value pairs (never --option=value).
      expect(c.slice(0, 3)).toEqual(["pane", "report-agent", "w1:p2"]);
      expect(c.slice(3, 10)).toEqual([
        "--source",
        PANE_SOURCE,
        "--agent",
        PANE_AGENT,
        "--state",
        expected,
        "--seq",
      ]);
      expect(c[10]).toMatch(/^\d+$/);
      expect(c.slice(11)).toEqual(["--message", "a line for the pane"]);
      expect(Number(c[10])).toBeGreaterThan(0);
    });
  }

  test("resolved and unknown states send nothing", async () => {
    const h = fakeHerdr(fresh("resolved"));
    const r = createPaneReporter(h.env);
    await r?.report("resolved", "closes a key");
    await r?.report("something-else", "x");
    expect(h.reports()).toEqual([]);
  });

  test("repeats of the same state and line are sent once; a new line is sent", async () => {
    const h = fakeHerdr(fresh("dedupe"));
    const r = createPaneReporter(h.env);
    await r?.report("working", "same");
    await r?.report("working", "same");
    expect(h.reports()).toHaveLength(1);
    await r?.report("blocked", "one thing");
    await r?.report("resolved", "closes it");
    expect(h.reports()).toHaveLength(2);
    expect(h.reports()[1]?.at(-1)).toBe("one thing");
  });

  test("keeps only the latest report queued while a report is in flight", async () => {
    const dir = fresh("latest");
    const h = fakeHerdr(dir);
    const marker = join(dir, "hung-once");
    const r = createPaneReporter({
      ...h.env,
      FAKE_HERDR_HANG_ONCE: marker,
    });
    // `working` starts the first (slow) report; the two blocked reports queue while it is
    // in flight, so `old` is dropped and only `new` is sent after it.
    const first = r?.report("working", undefined);
    const old = r?.report("blocked", "old");
    const latest = r?.report("blocked", "new");
    await Promise.all([first, old, latest]);
    const reports = h.reports();
    expect(reports).toHaveLength(2);
    const [firstCall, secondCall] = reports as [string[], string[]];
    expect(firstCall[firstCall.indexOf("--state") + 1]).toBe("working");
    expect(firstCall.includes("--message")).toBe(false);
    expect(secondCall[secondCall.indexOf("--state") + 1]).toBe("blocked");
    expect(secondCall[secondCall.indexOf("--message") + 1]).toBe("new");
    expect(secondCall.join(" ")).not.toContain("old");
  });

  test("a herdr without the command sends nothing and does not fail or print", async () => {
    const h = fakeHerdr(fresh("absent"));
    const r = createPaneReporter({
      ...h.env,
      FAKE_HERDR_NO_COMMAND: "1",
    });
    const errs: string[] = [];
    const origErr = console.error;
    const origOut = process.stdout.write;
    console.error = (...a: unknown[]) => errs.push(a.join(" "));
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      await r?.report("blocked", "should not fail");
      await r?.report("working", "nor this");
      await r?.release();
    } finally {
      console.error = origErr;
      process.stdout.write = origOut;
    }
    expect(errs).toEqual([]);
    expect(h.reports()).toEqual([]);
    expect(h.releases()).toEqual([]);
    // Only the `--help` probe ran, and it ran once.
    expect(h.calls().filter((c) => c.includes("--help"))).toHaveLength(1);
  });

  test("a hanging herdr is dropped after the timeout", async () => {
    const h = fakeHerdr(fresh("hang"));
    const r = createPaneReporter(
      { ...h.env, FAKE_HERDR_HANG: "1" },
      { timeoutMs: 120 },
    );
    const started = Date.now();
    // The probe itself hangs, so the timeout cuts it off.
    await r?.report("blocked", "x");
    expect(Date.now() - started).toBeLessThan(1500);
  });

  test("release-agent releases the pane once with the same source and agent", async () => {
    const h = fakeHerdr(fresh("release"));
    const r = createPaneReporter(h.env);
    await r?.report("working", "busy");
    await r?.release();
    await r?.release();
    expect(h.reports()).toHaveLength(1);
    const releases = h.releases();
    expect(releases).toHaveLength(1);
    const rel = releases[0] as string[];
    expect(rel.slice(0, 3)).toEqual(["pane", "release-agent", "w1:p2"]);
    expect(rel.slice(3, 8)).toEqual([
      "--source",
      PANE_SOURCE,
      "--agent",
      PANE_AGENT,
      "--seq",
    ]);
    expect(rel[8]).toMatch(/^\d+$/);
    const reportCall = h.reports()[0] as string[];
    const reportSeq = Number(reportCall[reportCall.indexOf("--seq") + 1]);
    expect(Number(rel[rel.indexOf("--seq") + 1])).toBeGreaterThan(reportSeq);
    // A report after release sends nothing.
    await r?.report("blocked", "late");
    expect(h.reports()).toHaveLength(1);
  });

  test("seq increases with every command even when the clock stands still", async () => {
    const h = fakeHerdr(fresh("seq"));
    let clock = 1000;
    const r = new PaneReporter(
      paneTarget(h.env) as NonNullable<ReturnType<typeof paneTarget>>,
      { now: () => clock },
    );
    await r.report("working", "a");
    await r.report("blocked", "b");
    await r.release();
    const seqs = [
      ...[...h.reports(), ...h.releases()].map((c) =>
        Number(c[c.indexOf("--seq") + 1]),
      ),
    ];
    expect(seqs).toEqual([1000, 1001, 1002]);
  });

  test("every report state is handled without throwing", async () => {
    const h = fakeHerdr(fresh("all"));
    const r = createPaneReporter(h.env);
    for (const s of REPORT_STATES) await r?.report(s, `line for ${s}`);
    expect(h.reports().length).toBe(
      REPORT_STATES.filter((s) => paneState(s) !== undefined).length,
    );
  });
});
