// The preload (test/preload.ts) points FLEET_HOME at a temporary folder before any test file runs,
// so no test registers spacedocks in the real fleet home, and it fails the run if the real one changes.
import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getFleetHome } from "../src/fleet-home.ts";
import { realRegistry } from "./preload.ts";

describe("the test run's fleet home", () => {
  it("is a temporary folder, never the real one", () => {
    const home = getFleetHome();
    expect(
      resolve(home).toLowerCase().startsWith(resolve(tmpdir()).toLowerCase()),
    ).toBe(true);
    expect(resolve(join(home, "spacedocks.json"))).not.toBe(
      resolve(realRegistry),
    );
  });
});
