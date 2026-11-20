// Plan task 103: fleetctl dev gate 5. The gate runs two scratch fleets on this machine with a
// stand-in for the other Sector's exec, a fake StarFleet Command, a fake `gh` and stand-in
// migration Sectors; it needs no herdr-core, so it runs everywhere. The panel's pull request
// arguments are checked against the ones the gate runs. The same command on macOS and Windows:
// bun test --timeout 240000 test/dev-gate5.test.ts
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

setDefaultTimeout(240_000);

describe("fleetctl dev gate 5", () => {
  test("extra arguments print usage and exit 1", async () => {
    const err: string[] = [];
    const code = await main(
      ["dev", "gate", "5", "--nope"],
      () => {},
      (l) => err.push(l),
    );
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("Usage: fleetctl dev gate 5");
  });

  test("every step passes, one line each", async () => {
    const out: string[] = [];
    const code = await main(
      ["dev", "gate", "5"],
      (l) => out.push(l),
      (l) => out.push(l),
    );
    console.log(out.join("\n"));
    expect(out[0]).toBe("fleetctl dev gate 5");
    const steps = out.slice(1, -1);
    expect(steps.map((l) => l.split(":")[0])).toEqual([
      "PASS setup",
      "PASS topology",
      "PASS board",
      "PASS alert",
      "PASS spend",
      "PASS selector",
      "PASS migrate-dry-run",
      "PASS pull-request",
    ]);
    expect(out.at(-1)).toBe("gate 5: PASS (8 of 8 steps)");
    expect(code).toBe(0);
    for (const l of steps)
      expect(l).not.toMatch(/[A-Za-z]:\\|\/Users\/|\/tmp\/|\/var\//);
  });
});

describe("the panel's pull request arguments are the ones the gate runs", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  let mod: any;
  beforeAll(async () => {
    const dir = joinPath(
      { platform: process.platform as Platform },
      import.meta.dir,
      "..",
      "mods",
      "fleet-view",
      "prdata.js",
    );
    mod = await import(pathToFileURL(dir).href);
  });
  test("approve and merge take --task and --root", () => {
    const row = { item: "P1.SS1.SH1.T1", level: "task" };
    expect(mod.prApproveArgs(row, "R")).toEqual({
      positional: ["pr", "approve"],
      options: { task: "P1.SS1.SH1.T1", root: "R" },
    });
    expect(mod.prMergeArgs(row, "R")).toEqual({
      positional: ["pr", "merge"],
      options: { task: "P1.SS1.SH1.T1", root: "R" },
    });
  });
});
