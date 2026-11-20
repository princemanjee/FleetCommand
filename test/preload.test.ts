// B14r: `bun run test` left `fleetctl-*` folders in the temporary folder because a FLEET_HOME
// value was not noted by the preload (test/preload.ts) when a test replaced process.env with a
// plain object, so the folder the value named was re-created by a later file and never removed.
// The preload re-wraps before every test and notes whatever value the replaced object already
// names; this test checks that a value set after the replacement is still noted, so the run's
// end-of-run cleanup removes it. The same command in PowerShell and zsh:
// bun test test/preload.test.ts
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notedHomes, wrapEnv } from "./preload.ts";

const base = mkdtempSync(join(tmpdir(), "fc-preload-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

test("a FLEET_HOME set after a process.env replacement is still noted", () => {
  const value = join(base, "fleet-home");
  // The replacement a test makes to restore its environment (test/install-ui.test.ts).
  process.env = { ...process.env };
  process.env.FLEET_HOME = value;
  // What the preload does before the next test runs.
  wrapEnv();
  expect(notedHomes.has(value)).toBe(true);
});

test("a FLEET_HOME set through the wrapper is noted", () => {
  const value = join(base, "other-home");
  process.env.FLEET_HOME = value;
  expect(notedHomes.has(value)).toBe(true);
});
