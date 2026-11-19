// Plan task 47: fleetctl dev gate 1. The gate starts its own private herdr-core (never the
// default session) and runs the phase 1 steps against a sample repository, so this test runs
// the whole gate; it skips where there is no `hc` program. Until event subscription (task 31)
// is on main the gate as a whole must fail, and the `events` step must say why.
// The same command on macOS and Windows: bun test --timeout 120000 test/dev-gate.test.ts
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { main } from "../src/cli.ts";
import { selfCommand } from "../src/dev-gate.ts";
import { findHc } from "./private-core.ts";

setDefaultTimeout(240_000);

describe("fleetctl dev gate usage", () => {
  test("anything but `gate 1` and `harness` prints the usage and exits 1", async () => {
    for (const args of [
      ["dev"],
      ["dev", "gate"],
      ["dev", "gate", "2"],
      ["dev", "gate", "1", "--nope"],
      ["dev", "gate", "1", "--class"],
      ["dev", "other"],
    ]) {
      const err: string[] = [];
      expect(
        await main(
          args,
          () => {},
          (l) => err.push(l),
        ),
      ).toBe(1);
      expect(err.join("\n")).toContain("Usage: fleetctl dev gate 1");
    }
  });

  test("an unknown ship class is reported, not thrown", async () => {
    const err: string[] = [];
    const code = await main(
      ["dev", "gate", "1", "--class", "gemini"],
      () => {},
      (l) => err.push(l),
    );
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("unknown ship class");
  });

  test("the program runs itself again as the compiled binary or as bun on the script", () => {
    const [program, ...rest] = selfCommand();
    expect(program).toBe(process.execPath);
    expect(rest.length).toBeLessThanOrEqual(1);
  });
});

describe.skipIf(findHc() === undefined)(
  "fleetctl dev gate 1 with the stand-in harness",
  () => {
    test("every step passes but the event subscription, which is not on main yet", async () => {
      const out: string[] = [];
      const code = await main(
        ["dev", "gate", "1"],
        (l) => out.push(l),
        (l) => out.push(l),
      );
      console.log(out.join("\n"));
      expect(out[0]).toBe("fleetctl dev gate 1");
      const steps = out.slice(1, -1);
      const names = steps.map((l) => l.split(":")[0]);
      expect(names).toEqual([
        "PASS core",
        "PASS commission",
        "PASS charter",
        "PASS doctor",
        "PASS task",
        "PASS sector",
        "FAIL events",
        "PASS dispatch",
        "PASS agents",
        "PASS status",
        "PASS inbox",
        "PASS report",
        "PASS teardown",
        "PASS clean",
      ]);
      // never skipped and never passed: it fails and says why
      expect(steps.find((l) => l.startsWith("FAIL events"))).toContain(
        "event subscription is not on main yet",
      );
      expect(out.at(-1)).toBe("gate 1: FAIL (13 of 14 steps passed)");
      expect(code).toBe(1);
      // a PASS line names no machine-specific path, so the output is the same on both systems
      for (const l of steps.filter((x) => x.startsWith("PASS")))
        expect(l).not.toMatch(/[A-Za-z]:\|\/Users\/|\/tmp\//);
    });
  },
);
