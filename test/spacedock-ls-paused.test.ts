// Plain `fleetctl spacedock ls` ends a paused project's line in "(paused)" and leaves every
// other line as it was, on a throwaway fleet home.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";

let base: string;
let before: string | undefined;

beforeEach(() => {
  before = process.env.FLEET_HOME;
  base = mkdtempSync(join(tmpdir(), "sdls-paused-"));
  process.env.FLEET_HOME = join(base, "home");
});

afterEach(() => {
  if (before === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = before;
  rmSync(base, { recursive: true, force: true });
});

test("only the paused project's line says (paused)", async () => {
  const resting = join(base, "resting");
  const working = join(base, "working");
  mkdirSync(resting);
  mkdirSync(working);
  writeSpacedockRegistry(join(base, "home"), [
    { name: "resting", path: resting, status: "paused" },
    { name: "working", path: working, status: "active" },
  ]);

  const out: string[] = [];
  const code = await main(
    ["spacedock", "ls"],
    (l) => out.push(l),
    (l) => out.push(l),
  );

  expect(code).toBe(0);
  expect(out).toEqual([
    `${"resting".padEnd(20)} ${resting} (paused)`,
    `${"working".padEnd(20)} ${working}`,
  ]);
});
