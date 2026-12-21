// FleetView's Log In for Antigravity never starts agy or a sign-in (task P10.SS1.SH1.T229). The module needs the
// GUI kit to load, so its source is read.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("Antigravity's Log In only reads where the owner's sign-in is", () => {
  const src = readFileSync(
    join(import.meta.dir, "..", "mods", "fleet-view", "lib.js"),
    "utf8",
  );
  const line = src
    .split("\n")
    .find((l) => l.trimStart().startsWith("antigravity: { name:"));
  expect(line).toBeDefined();
  expect(line).toContain('login: ["fleetctl", "signin", "antigravity"]');
  expect(line).not.toMatch(/login: \["agy"/);
});
