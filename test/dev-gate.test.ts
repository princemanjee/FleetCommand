// Plan task 47: fleetctl dev gate 1. The gate starts its own private herdr-core (never the
// default session) and runs the phase 1 steps against a sample repository, so this test runs
// the whole gate; it skips where there is no `hc` program. With event subscription (task 31)
// on main every step, the `events` one included, passes.
// 600 s is the hang guard for a machine running the whole suite: the gates' own limits (the
// wake within 10 s, the zero-turn window) are the product's and are stretched with
// FLEET_GATE_SLACK, so a slow machine cannot fail them; a healthy gate takes a few minutes
// at most even when every step runs ten times slow.
// The same command on macOS and Windows: bun test --timeout 600000 test/dev-gate.test.ts
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { main } from "../src/cli.ts";
import { selfCommand } from "../src/self-command.ts";
import { findHc } from "./private-core.ts";

setDefaultTimeout(600_000);

describe("fleetctl dev gate usage", () => {
  test("anything but `gate 1` and `harness` prints the usage and exits 1", async () => {
    for (const args of [
      ["dev"],
      ["dev", "gate"],
      ["dev", "gate", "2", "--nope"],
      ["dev", "gate", "2", "--window", "x"],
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
      expect(err.join("\n")).toMatch(/Usage: fleetctl dev gate [12]/);
    }
  });

  test("an unknown ship class is reported, not thrown", async () => {
    const err: string[] = [];
    const code = await main(
      ["dev", "gate", "1", "--class", "nope"],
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
    test("every step passes, the event subscription included", async () => {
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
        "PASS events",
        "PASS dispatch",
        "PASS agents",
        "PASS status",
        "PASS inbox",
        "PASS report",
        "PASS ready",
        "PASS restart",
        "PASS accept",
        "PASS merge",
        "PASS teardown",
        "PASS clean",
      ]);
      expect(out.at(-1)).toBe("gate 1: PASS (18 of 18 steps)");
      expect(code).toBe(0);
      // a PASS line names no machine-specific path, so the output is the same on both systems
      for (const l of steps.filter((x) => x.startsWith("PASS")))
        expect(l).not.toMatch(/[A-Za-z]:\|\/Users\/|\/tmp\//);
    });
  },
);

describe.skipIf(findHc() === undefined)(
  "fleetctl dev gate 2 with the stand-in harness",
  () => {
    test("every step passes: Ship, Captain, Commanders, Fighter, status, zero-turn window, wake", async () => {
      const out: string[] = [];
      const code = await main(
        ["dev", "gate", "2", "--window", "6"],
        (l) => out.push(l),
        (l) => out.push(l),
      );
      console.log(out.join("\n"));
      expect(out[0]).toBe("fleetctl dev gate 2");
      const names = out.slice(1, -1).map((l) => l.split(":")[0]);
      expect(names).toEqual([
        "PASS core",
        "PASS plan",
        "PASS first-mate",
        "PASS ship",
        "PASS captain",
        "PASS commanders",
        "PASS fighter",
        "PASS ship-status",
        "PASS zero-turn",
        "PASS wake",
        "PASS teardown",
      ]);
      expect(out.at(-1)).toBe("gate 2: PASS (11 of 11 steps)");
      expect(code).toBe(0);
    });
  },
);
