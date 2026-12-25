// Child program of test/t109-travel-laptop-draws-fast.test.ts (task P10.SS1.SH1.T109): draws this repo's FleetView pages
// with the screen check's host from the fixed two-fleet fleet (test/screen-check-fixture.ts), for three fleet
// choices, and prints the pages and every fleetctl call the stand-in answered. argv[2] "keep" or "no-keep"
// (HostOptions.keepReads). Run in its own process: the host gives the mod its "herdr" module.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderPages } from "../src/screen-check-render.ts";
import { fixtureExec } from "./screen-check-fixture.ts";

const calls: string[][] = [];
const answer = fixtureExec(calls);
const result = await renderPages({
  modDir: join(import.meta.dir, "..", "mods", "fleet-view"),
  appHome: mkdtempSync(join(tmpdir(), "t109-app-")),
  pageLimitMs: 30000,
  choices: ["all", "local", "b60-mac"],
  keepReads: process.argv[2] !== "no-keep",
  // A whole-fleet read takes a while, as on a real fleet, so the window's 4 s cache runs out between pages.
  exec: async (command: unknown, args: unknown[] = []) => {
    const a = args.map(String);
    if (a.includes("screen") && a.includes("fleet"))
      await new Promise((r) => setTimeout(r, 1500));
    return answer(command, a);
  },
});
process.stdout.write(JSON.stringify({ ...result, calls }));
process.exit(0);
