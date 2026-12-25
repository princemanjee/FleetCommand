// Task P30.SS1.SH1.T52: tests never read the machine's real free disk space.
import { describe, expect, test } from "bun:test";
import { checkDiskGuard, readSectorDiskStatus } from "../src/disk-guard.ts";
import { STAND_IN_FREE_GB, STAND_IN_VOLUME } from "./disk-standin.ts";

describe("the test run's stand-in disk reading", () => {
  test("is what the dispatch preflight reads when a test gives no reader of its own", () => {
    const r = checkDiskGuard("/any/berth", "P1.SS1.SH1.T1", { minFreeGb: 20 });
    expect(r.ok && !r.unchecked ? r.space.volume : "").toBe(STAND_IN_VOLUME);
  });

  test("is still held to the floor: a floor above it refuses", () => {
    const r = checkDiskGuard("/any/berth", "P1.SS1.SH1.T1", {
      minFreeGb: STAND_IN_FREE_GB + 1,
    });
    expect(r.ok).toBe(false);
  });

  test("is what sector here and doctor read", () => {
    const status = readSectorDiskStatus({ target: "/any", minFreeGb: 20 });
    expect(status?.volume).toBe(STAND_IN_VOLUME);
    expect(status?.freeGb).toBe(STAND_IN_FREE_GB);
  });
});
