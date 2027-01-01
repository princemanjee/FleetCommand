// Task P10.SS1.SH1.T178: a whole Director pass with the measured local cap and the move to cloud
// after two fetch time-outs, on the stand-in fleet (no real core, no real model server).
// The same command on macOS and Windows: bun test test/t178-director-pass.test.ts
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeStandinFleet } from "../scripts/director-standin.ts";
import { createDirectorRuntime } from "../src/director.ts";
import { LABEL_TASK } from "../src/dispatch.ts";
import { readCloudOnly, writeCapacity } from "../src/local-capacity.ts";
import { readPlan } from "../src/plan-store.ts";

const noCloud = { mac: { "claude-code": false, antigravity: false } };
const line =
  "[504] Fetch timeout after 110000ms on http://127.0.0.1:11434/v1/chat/completions";

describe("a Director pass", () => {
  test("starts only as many local workers as were measured answerable", async () => {
    const fleet = await makeStandinFleet({
      tasks: 4,
      scouts: true,
      logins: noCloud,
    });
    try {
      // One server answering in 400 s: floor(600 s * 0.8 / 400 s) = 1 worker.
      writeCapacity(
        fleet.fleetHome,
        {
          mac: [
            {
              server: "http://127.0.0.1:11434/v1",
              model: "m",
              latencyMs: 400_000,
            },
          ],
        },
        "2026-12-19T00:00:00Z",
      );
      const r = await fleet.pass();
      const local = r.started.filter(
        (s) => s.machine === "mac" && s.slot === "local",
      );
      expect(local).toHaveLength(1);
      expect(r.skips.some((s) => /measured/.test(s.why))).toBe(true);
    } finally {
      fleet.cleanup();
    }
  });

  test("moves a worker with two fetch time-outs to a cloud route, with a note", async () => {
    const fleet = await makeStandinFleet({
      tasks: 1,
      scouts: true,
      logins: noCloud,
    });
    try {
      const first = await fleet.pass();
      expect(first.started).toHaveLength(1);
      expect(first.started[0]?.slot).toBe("local");
      const worker = fleet.terminals.find((t) => t.labels[LABEL_TASK] === "T1");
      if (worker === undefined) throw new Error("no worker");
      const closed: string[] = [];
      fleet.deps.readScreen = async () => `${line}\n${line}\n`;
      fleet.deps.closeWorker = async (a) => {
        closed.push(a);
        worker.state = "finished";
      };
      // Cloud is signed in again; the Task must still not go back to the local model.
      fleet.logins.mac = { "claude-code": true, antigravity: true };
      fleet.runtime = createDirectorRuntime();
      const r = await fleet.pass();
      expect(closed).toEqual([worker.address]);
      expect(r.started).toHaveLength(1);
      expect(r.started[0]?.slot).toBe("cloud");
      expect(readCloudOnly(fleet.fleetHome).has("standin#T1")).toBe(true);
      expect(
        readPlan(fleet.repo)?.items.find((i) => i.id === "T1")?.status,
      ).toBe("doing");
      const ledgers = readFileSync(
        join(fleet.repo, ".fleet", "ledger", "events.jsonl"),
        "utf8",
      );
      expect(ledgers).toContain("timed out 2 times");
    } finally {
      fleet.cleanup();
    }
  });

  test("one time-out is not enough to move it", async () => {
    const fleet = await makeStandinFleet({
      tasks: 1,
      scouts: true,
      logins: noCloud,
    });
    try {
      await fleet.pass();
      const closed: string[] = [];
      fleet.deps.readScreen = async () => `${line}\n`;
      fleet.deps.closeWorker = async (a) => {
        closed.push(a);
      };
      await fleet.pass();
      expect(closed).toEqual([]);
    } finally {
      fleet.cleanup();
    }
  });
});
