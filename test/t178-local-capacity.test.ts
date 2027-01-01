// Task P10.SS1.SH1.T178: local-model workers stop timing out on the Mac.
// 19 Dec 2026: four OpenCode workers on omniroute/local-coder sent 64k-context requests to one
// Ollama model that answers one at a time; each waited behind the others and ended at
// "[504] Fetch timeout after 110000ms". Now: the local request timeout fits a 64k prompt, the
// Director starts no more local workers than the measured latency lets the servers answer in
// time, and a worker whose model times out twice moves to a cloud route with a note.
// The same command on macOS and Windows: bun test test/t178-local-capacity.test.ts
import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCharter } from "../src/charter.ts";
import type { DirectorDef } from "../src/director-charter.ts";
import {
  type MachineState,
  planStarts,
  type ReadyTask,
} from "../src/director.ts";
import {
  countFetchTimeouts,
  LOCAL_REQUEST_TIMEOUT_MS,
  localSlots,
  measureServer,
  MOVE_AFTER_TIMEOUTS,
  readCapacity,
  shouldMoveToCloud,
  writeCapacity,
} from "../src/local-capacity.ts";
import { ownerCharter } from "../scripts/director-standin.ts";

const def = (): DirectorDef => {
  const d = parseCharter(ownerCharter()).director;
  if (d === undefined) throw new Error("no [director]");
  return d;
};
const task = (id: string, over: Partial<ReadyTask> = {}): ReadyTask => ({
  spacedock: "s",
  root: "/r",
  id,
  title: id,
  priority: "normal",
  ...over,
});
const ok = () => ({ signedIn: true, detail: "ok", at: "" });

describe("the local request timeout", () => {
  test("is long enough for a 64k prompt (the old 110 s was not)", () => {
    expect(LOCAL_REQUEST_TIMEOUT_MS).toBeGreaterThanOrEqual(600_000);
  });
});

describe("localSlots: how many workers the servers can answer in time", () => {
  test("a server that takes 60 s per request, with a 110 s limit, takes 1", () => {
    expect(localSlots([{ latencyMs: 60_000 }], 110_000)).toBe(1);
  });
  test("each server answers one at a time, so slots add up across servers", () => {
    expect(
      localSlots([{ latencyMs: 100_000 }, { latencyMs: 100_000 }], 600_000),
    ).toBe(8);
  });
  test("a server that answers slower than the limit is worth nothing alone, and at least 1 is kept only when some server can answer", () => {
    expect(localSlots([{ latencyMs: 700_000 }], 600_000)).toBe(0);
    expect(localSlots([], 600_000)).toBe(0);
  });
});

describe("measureServer", () => {
  test("times one request of the given size and names the server", async () => {
    let t = 1000;
    const seen: string[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push(`${url} ${String(init.body).length > 100_000}`);
      t += 42_000;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const r = await measureServer(
      { server: "http://127.0.0.1:11434/v1", model: "qwen3-coder:30b-64k" },
      { fetch: fetchFn, now: () => t, promptChars: 150_000 },
    );
    expect(r).toEqual({
      server: "http://127.0.0.1:11434/v1",
      model: "qwen3-coder:30b-64k",
      latencyMs: 42_000,
    });
    expect(seen).toEqual(["http://127.0.0.1:11434/v1/chat/completions true"]);
  });
  test("a failed request is no measurement", async () => {
    const fetchFn = (async () =>
      new Response("no", { status: 504 })) as unknown as typeof fetch;
    const r = await measureServer(
      { server: "http://x/v1", model: "m" },
      { fetch: fetchFn, now: () => 0, promptChars: 10 },
    );
    expect(r).toBeNull();
  });
});

describe("the measurement is kept in the fleet home", () => {
  test("write then read", () => {
    const home = mkdtempSync(join(tmpdir(), "t178-"));
    try {
      expect(readCapacity(home)).toBeUndefined();
      writeCapacity(
        home,
        { mac: [{ server: "s", model: "m", latencyMs: 30_000 }] },
        "2026-12-19T00:00:00Z",
      );
      expect(readCapacity(home)?.machines.mac?.[0]?.latencyMs).toBe(30_000);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("two processes write it at once: neither fails, and it is whole", async () => {
    const home = mkdtempSync(join(tmpdir(), "t178-twice-"));
    try {
      const go = join(home, "go");
      const machines = {
        mac: Array.from({ length: 200 }, (_, i) => ({
          server: `s${i}`,
          model: "m",
          latencyMs: 30_000,
        })),
      };
      const at = "2026-12-31T00:00:00Z";
      const src = join(import.meta.dir, "..", "src", "local-capacity.ts");
      // Each waits for the other, then writes over and over, so that their writes overlap.
      const program = `
        const { existsSync } = require("node:fs");
        const { writeCapacity } = require(${JSON.stringify(src)});
        console.log("ready");
        while (!existsSync(${JSON.stringify(go)})) Bun.sleepSync(1);
        for (let i = 0; i < 500; i++) writeCapacity(${JSON.stringify(home)}, ${JSON.stringify(machines)}, ${JSON.stringify(at)});
      `;
      const writers = [0, 1].map(() => {
        const p = spawn(process.execPath, ["-e", program]);
        let err = "";
        p.stderr.on("data", (d) => {
          err += d;
        });
        const ended = new Promise<[number | null, string]>((res) =>
          p.on("close", (code) => res([code, err])),
        );
        const ready = new Promise((res) => p.stdout.once("data", res));
        return { ended, ready: Promise.race([ready, ended]) };
      });
      await Promise.all(writers.map((w) => w.ready));
      writeFileSync(go, "");
      expect(await Promise.all(writers.map((w) => w.ended))).toEqual([
        [0, ""],
        [0, ""],
      ]);
      expect(readCapacity(home)).toEqual({ measuredAt: at, machines });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("the Director and the measured local cap", () => {
  const machines = (localCap?: number): MachineState[] =>
    def().machines.map((m) => ({
      def: m,
      running: { cloud: 5, local: 0 },
      freeGb: 64,
      ...(m.name === "mac" && localCap !== undefined ? { localCap } : {}),
    }));
  const plan = (localCap: number | undefined, n: number) =>
    planStarts({
      def: { ...def(), caps: {} },
      machines: machines(localCap).map((m) => ({
        ...m,
        def: { ...m.def, max_local: 4, min_local: 3 },
      })),
      classTotals: {},
      tasks: Array.from({ length: n }, (_, i) =>
        task(`T${i}`, { machine: "mac" }),
      ),
      login: ok,
    });

  test("with no measurement the charter's max_local rules", () => {
    expect(
      plan(undefined, 6).starts.filter((s) => s.slot === "local"),
    ).toHaveLength(4);
  });
  test("a measured 2 starts 2 local workers and says why the rest wait", () => {
    const r = plan(2, 6);
    expect(r.starts.filter((s) => s.slot === "local")).toHaveLength(2);
    expect(r.skips.some((s) => /measured/.test(s.why))).toBe(true);
  });
  test("a measured 0 starts none", () => {
    expect(plan(0, 3).starts).toHaveLength(0);
  });
});

describe("a worker whose model times out twice", () => {
  const line =
    "[504] Fetch timeout after 110000ms on http://127.0.0.1:11434/v1/chat/completions";
  test("counts the timeouts on its screen", () => {
    expect(countFetchTimeouts(`ok\n${line}\nretry\n${line}\n`)).toBe(2);
    expect(countFetchTimeouts("all fine")).toBe(0);
  });
  test("moves at the second", () => {
    expect(MOVE_AFTER_TIMEOUTS).toBe(2);
    expect(shouldMoveToCloud(1)).toBe(false);
    expect(shouldMoveToCloud(2)).toBe(true);
  });
  test("a Task marked cloud-only is never planned onto the local route", () => {
    const r = planStarts({
      def: def(),
      machines: def().machines.map((m) => ({
        def: m,
        running: { cloud: 0, local: 0 },
        freeGb: 64,
      })),
      classTotals: {},
      tasks: [task("T1", { avoidLocal: true })],
      login: ok,
    });
    expect(r.starts).toHaveLength(1);
    expect(r.starts[0]?.slot).toBe("cloud");
  });
  test("with every cloud route full it waits instead of going local", () => {
    const r = planStarts({
      def: def(),
      machines: def().machines.map((m) => ({
        def: m,
        running: { cloud: 99, local: 0 },
        freeGb: 64,
      })),
      classTotals: { "claude-code": 99, antigravity: 99 },
      tasks: [task("T1", { avoidLocal: true })],
      login: ok,
    });
    expect(r.starts).toHaveLength(0);
  });
});
