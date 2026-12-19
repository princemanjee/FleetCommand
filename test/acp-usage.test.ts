// Task P20.SS2.SH1.T3: token counts for ACP programs from their usage updates. The host runs the
// fake ACP program (test/fixtures/fake-acp.mjs), which sends running totals as usage updates, and
// each turn's change goes to the usage sink. Same command on macOS and Windows:
// bun test test/acp-usage.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpHost, type HostIo, realHostIo } from "../src/acp-host.ts";
import {
  type AcpTurnUsage,
  AcpUsageCounter,
  berthUsageSink,
  usageReading,
} from "../src/acp-usage.ts";
import { findShipClass } from "../src/adapters.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { taskTokens } from "../src/token-views.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-acp-usage-")));
process.env.FAKE_ACP_STORE = join(base, "fake-store");
afterAll(() => {
  try {
    rmSync(base, { recursive: true, force: true });
  } catch {
    // the temp folder may still be held a moment on Windows
  }
});
let n = 0;

async function until(cond: () => boolean, what: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

function counted() {
  const cwd = join(base, `berth${n++}`);
  mkdirSync(cwd, { recursive: true });
  const real = realHostIo();
  let screen = "";
  let typed: ((c: string) => void) | undefined;
  const io: HostIo = {
    ...real,
    out: (t) => {
      screen += t;
    },
    input: (cb) => {
      typed = cb;
      return () => {
        typed = undefined;
      };
    },
  };
  const got: AcpTurnUsage[] = [];
  const host = new AcpHost(
    {
      cls: findShipClass("acp-fake"),
      cwd,
      usage: (u) => {
        got.push(u);
      },
    },
    io,
  );
  // biome-ignore lint/suspicious/noControlCharactersInRegex: OSC 7501 starts with Esc
  const idles = () => [...screen.matchAll(/\x1b\]7501;state=idle/g)].length;
  const say = async (text: string) => {
    const before = idles();
    typed?.(`${text}\r`);
    await until(() => idles() > before, `the turn on "${text}"`);
  };
  return { host, got, say };
}

describe("token counts from ACP usage updates", () => {
  test("usageReading takes the usual spellings and ignores a context-window fill", () => {
    expect(
      usageReading({ inputTokens: 5, outputTokens: 2, cachedReadTokens: 1 }),
    ).toEqual({ input: 5, cached: 1, cacheWrite: 0, output: 2 });
    expect(
      usageReading({ usage: { input_tokens: 7, output_tokens: 3 } }),
    ).toEqual({ input: 7, cached: 0, cacheWrite: 0, output: 3 });
    expect(usageReading({ used: 10, size: 200000 })).toBeNull();
    expect(usageReading({ inputTokens: -4, outputTokens: "x" })).toBeNull();
  });

  test("the counter: only the turn's last reading counts; a restored session's first reading sets the base", () => {
    const c = new AcpUsageCounter(true);
    c.usage({ inputTokens: 10, outputTokens: 4 });
    c.usage({ inputTokens: 12, outputTokens: 5 });
    expect(c.endTurn()).toBeNull();
    c.usage({ inputTokens: 20, outputTokens: 9 });
    expect(c.endTurn()).toEqual({
      input: 8,
      cached: 0,
      cacheWrite: 0,
      output: 4,
    });
    expect(c.endTurn()).toBeNull();
  });

  test("each turn counts the change since the last turn", async () => {
    const h = counted();
    await h.host.start();
    await h.say("one");
    await h.say("two");
    expect(h.got.map((g) => g.delta)).toEqual([
      { input: 100, cached: 20, cacheWrite: 5, output: 50 },
      { input: 100, cached: 20, cacheWrite: 5, output: 50 },
    ]);
    expect(h.got.map((g) => g.turn)).toEqual([1, 2]);
    expect(h.got[0]?.session).toBe(h.host.session);
    h.host.stop();
  });

  test("totals that restart mid-session are counted without a negative or a double", async () => {
    const h = counted();
    await h.host.start();
    await h.say("one");
    await h.say("two");
    await h.say("restart totals three");
    await h.say("four");
    // Turn 3's reading fell below turn 2's: it only moves the base. Turn 4 counts its own 50.
    expect(h.got.map((g) => g.delta.output)).toEqual([50, 50, 50]);
    for (const g of h.got)
      for (const v of Object.values(g.delta))
        expect(v).toBeGreaterThanOrEqual(0);
    h.host.stop();
  });

  test("in a Berth, a turn becomes a usage.tokens record that fleetctl usage --task totals", async () => {
    const repo = join(base, `repo${n++}`);
    const berth = join(repo, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T9");
    mkdirSync(repo, { recursive: true });
    // A Berth is a git worktree of the repo, in .fleet/spacedock/cmd-<task>.
    const git = (...a: string[]) =>
      spawnSync(
        "git",
        [
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@example.com",
          "-C",
          repo,
          ...a,
        ],
        { encoding: "utf8" },
      );
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "start");
    git("worktree", "add", "-q", "--detach", berth);
    const home = join(base, `home${n++}`);
    mkdirSync(home, { recursive: true });
    const sink = berthUsageSink(berth, "acp-fake", { home });
    expect(sink).toBeDefined();
    const delta = { input: 100, cached: 20, cacheWrite: 5, output: 50 };
    await sink?.({ session: "s1", turn: 1, model: "fake", delta });
    await sink?.({ session: "s1", turn: 2, model: "fake", delta });
    const recs = readLedger(ledgerPath(repo, { home })).records.filter(
      (r) => r.kind === "usage.tokens",
    );
    expect(recs).toHaveLength(2);
    expect(recs[0]?.data).toMatchObject({
      task: "P1.SS1.SH1.T9",
      session: "s1",
      class: "acp-fake",
      model: "fake",
      turn: 1,
      ...delta,
      source: "acp",
    });
    expect(taskTokens(recs, "P1.SS1.SH1.T9")).toMatchObject({
      input: 200,
      output: 100,
      total: 350,
      turns: 2,
      classes: ["acp-fake"],
    });
    // Outside a Berth there is no Task to count for.
    expect(berthUsageSink(repo, "acp-fake", { home })).toBeUndefined();
  });

  test("a turn with no usage update writes nothing", async () => {
    const h = counted();
    await h.host.start();
    await h.say("no usage here");
    expect(h.got).toEqual([]);
    h.host.stop();
  });
});
