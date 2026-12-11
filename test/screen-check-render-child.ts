// Child program of test/screen-check-render.test.ts (task P10.SS1.SH1.T60): draws this repo's FleetView pages
// with the screen check's host, from a fixed fleet (two fleets: this PC "local" and the Mac "b60-mac"), and
// prints what the pages showed as JSON. Run in its own process: the host gives the mod its "herdr" module,
// which must not replace the test mocks of the other test files run in the same Bun process.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderPages } from "../src/screen-check-render.ts";
import { fixtureExec } from "./screen-check-fixture.ts";

const calls: string[][] = [];
const result = await renderPages({
  modDir: join(import.meta.dir, "..", "mods", "fleet-view"),
  appHome: mkdtempSync(join(tmpdir(), "b60-app-")),
  pageLimitMs: 30000,
  choices: (process.argv[2] ?? "all,local,b60-mac").split(","),
  exec: fixtureExec(calls),
});
// A page never writes: no call the pages made changed the fleet.
const writes = calls.filter(
  (a) =>
    ["answer", "decide", "hold", "say", "approve", "merge"].includes(
      a[0] ?? "",
    ) && a[1] !== "list",
);
process.stdout.write(JSON.stringify({ ...result, writes }));
process.exit(0);
