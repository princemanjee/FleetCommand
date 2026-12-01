// Plan task 81: fleetctl dev gate 3. The phase 3 gate: the mod passes the herdr-app
// check, the screens open a commissioned spacedock, a task created on the screens is
// visible from the command line, and no PowerShell process starts during the run.
// The gate runs hermetically in a temporary fleet home and sample repository on an
// unused core session, so the test runs the whole gate; it skips where there is no
// herdr-app program. The same command on macOS and Windows:
// bun test --timeout 180000 test/dev-gate3.test.ts
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { main } from "../src/cli.ts";
import { findHerdrApp } from "../src/dev-gate3.ts";

setDefaultTimeout(180_000);

describe("fleetctl dev gate 3 usage", () => {
  test("extra arguments print usage and exit 1", async () => {
    for (const args of [
      ["dev", "gate", "3", "--nope"],
      ["dev", "gate", "3", "--mod"],
    ]) {
      const err: string[] = [];
      expect(
        await main(
          args,
          () => {},
          (l) => err.push(l),
        ),
      ).toBe(1);
      expect(err.join("\n")).toContain("Usage: fleetctl dev gate 3");
    }
  });
});

describe.skipIf(
  process.env.FLEET_UI_TESTS !== "1" || findHerdrApp() === undefined,
)("fleetctl dev gate 3 (runs only when FLEET_UI_TESTS=1)", () => {
  test("every step passes: the mod, the screens, a screen task and no PowerShell", async () => {
    const out: string[] = [];
    const code = await main(
      ["dev", "gate", "3"],
      (l) => out.push(l),
      (l) => out.push(l),
    );
    console.log(out.join("\n"));
    expect(out[0]).toBe("fleetctl dev gate 3");
    const steps = out.slice(1, -1);
    const names = steps.map((l) => l.split(":")[0]);
    expect(names).toEqual([
      "PASS mod",
      "PASS commission",
      "PASS screens",
      "PASS task",
      "PASS powershell",
    ]);
    expect(out.at(-1)).toBe("gate 3: PASS (5 of 5 steps)");
    expect(code).toBe(0);
    // A PASS line names no machine-specific path, so the output is the same on both systems.
    for (const l of steps.filter((x) => x.startsWith("PASS")))
      expect(l).not.toMatch(/[A-Za-z]:\\|\/Users\/|\/tmp\//);
  });
});
