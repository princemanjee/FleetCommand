// Plan task 92: fleetctl dev gate 4. Runs the phase 4 gate in a private herdr-core against
// local-port fakes for StarFleet Command (shared in the other Sector and the fleet's own),
// oMLX and Memory Alpha (in the other Sector), plus an in-memory secret backend. Never
// touches the default core session, real services, real archives or the OS secret store.
// The same command on macOS and Windows: bun test --timeout 240000 test/dev-gate4.test.ts
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { main } from "../src/cli.ts";
import { findHc } from "./private-core.ts";

setDefaultTimeout(240_000);

describe("fleetctl dev gate 4 usage", () => {
  test("extra arguments print usage and exit 1", async () => {
    const err: string[] = [];
    const code = await main(
      ["dev", "gate", "4", "--nope"],
      () => {},
      (l) => err.push(l),
    );
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("Usage: fleetctl dev gate 4");
  });
});

describe.skipIf(findHc() === undefined)(
  "fleetctl dev gate 4 with local fakes and the routed stand-in harness",
  () => {
    test("every step passes: routes (shared and own), budget shield, oMLX, Sitrep, filing and concurrent writes", async () => {
      const out: string[] = [];
      const code = await main(
        ["dev", "gate", "4"],
        (l) => out.push(l),
        (l) => out.push(l),
      );
      console.log(out.join("\n"));
      expect(out[0]).toBe("fleetctl dev gate 4");
      const steps = out.slice(1, -1);
      const names = steps.map((l) => l.split(":")[0]);
      expect(names).toEqual([
        "PASS core",
        "PASS spacedock",
        "PASS sitrep",
        "PASS shared-route",
        "PASS filing",
        "PASS concurrent-writes",
        "PASS own-route",
        "PASS budget",
        "PASS omlx",
        "PASS clean",
      ]);
      expect(out.at(-1)).toBe("gate 4: PASS (10 of 10 steps)");
      expect(code).toBe(0);
      // A PASS line names no machine-specific path, so the output is the same on both systems.
      for (const l of steps.filter((x) => x.startsWith("PASS")))
        expect(l).not.toMatch(/[A-Za-z]:\\|\/Users\/|\/tmp\//);
    });
  },
);
