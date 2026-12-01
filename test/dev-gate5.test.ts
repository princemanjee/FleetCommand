// Plan task 103: fleetctl dev gate 5. The gate runs two scratch fleets on this machine with a
// stand-in for the other Sector's exec, a fake StarFleet Command, a fake `gh` and stand-in
// migration Sectors; it needs no herdr-core, so it runs everywhere. The panel's pull request
// arguments are checked against the ones the gate runs. The same command on macOS and Windows:
// bun test --timeout 240000 test/dev-gate5.test.ts
// `--shot <folder>` adds the step that opens the real window in a Herdr home of its own against
// a private core and saves a screenshot of each panel; that test skips where herdr-app or hc is
// not installed.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { gate5Panels } from "../dev/dev-gate5.ts";
import { findHerdrApp } from "../src/install.ts";
import { OWNER_HOLD_TEST_TIMEOUT_MS } from "../src/owner-wait.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { findHc } from "./private-core.ts";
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

describe("fleetctl dev gate 5 --shot", () => {
  const PLAT = { platform: process.platform as Platform };

  test("--shot without a folder prints usage and exits 1", async () => {
    const err: string[] = [];
    const code = await main(
      ["dev", "gate", "5", "--shot"],
      () => {},
      (l) => err.push(l),
    );
    expect(code).toBe(1);
    expect(err.join("\n")).toContain(
      "Usage: fleetctl dev gate 5 [--shot <folder>]",
    );
  });

  test("each panel is opened by a command the palette knows", () => {
    const palette = readFileSync(
      joinPath(PLAT, import.meta.dir, "..", "mods", "fleet-view", "palette.js"),
      "utf8",
    );
    const workspace = readFileSync(
      joinPath(
        PLAT,
        import.meta.dir,
        "..",
        "mods",
        "fleet-view",
        "workspace.js",
      ),
      "utf8",
    );
    const panels = gate5Panels("alpha");
    expect(panels.map((x) => x.name)).toEqual([
      "topology",
      "board",
      "spend",
      "decisions",
      "pull-requests",
    ]);
    for (const { command } of panels) {
      expect(command.startsWith("fleet-view.")).toBe(true);
      const c = command.slice("fleet-view.".length);
      const tab = /^go:project:alpha@([a-z]+)$/.exec(c);
      if (tab) {
        // The palette's "go:project:<slug>@<tab>" form, and a tab the spacedock page draws.
        expect(palette).toContain("go:(?:project:(.+?)");
        expect(workspace).toContain(`case "${tab[1]}":`);
      } else expect(palette).toContain(`cmd: "${c}"`);
    }
  });

  test.skipIf(process.env.FLEET_UI_TESTS !== "1")(
    "the open window shows every panel with no error and a screenshot of each is saved (runs only when FLEET_UI_TESTS=1)",
    async () => {
      if (
        findHerdrApp({ includeDefault: true }) === undefined ||
        findHc() === undefined
      ) {
        console.log("skip: herdr-app or hc is not installed on this machine");
        return;
      }
      const dir = mkdtempSync(joinPath(PLAT, tmpdir(), "fc-g5-shot-"));
      try {
        const out: string[] = [];
        const code = await main(
          ["dev", "gate", "5", "--shot", dir],
          (l) => out.push(l),
          (l) => out.push(l),
        );
        console.log(out.join("\n"));
        expect(out.at(-2)?.split(":")[0]).toBe("PASS window");
        expect(out.at(-1)).toBe("gate 5: PASS (9 of 9 steps)");
        expect(code).toBe(0);
        expect(readdirSync(dir).sort()).toEqual(
          gate5Panels("x")
            .map((x) => `gate5-${x.name}.png`)
            .sort(),
        );
        for (const l of out.slice(1, -1))
          expect(l).not.toMatch(/[A-Za-z]:\\|\/Users\/|\/tmp\/|\/var\//);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    OWNER_HOLD_TEST_TIMEOUT_MS,
  );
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
