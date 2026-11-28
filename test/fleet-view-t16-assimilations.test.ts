// P1.SS2.SH1.T16 batch 3: Agent map REA sector multi-machine readout fixes.
// When a remote machine answers `screen new-assimilation --here --json` or `screen assimilations --here --json`,
// it labels itself "local"; gathering across machines must stamp the remote fleet's name so the New Assimilation
// box offers prince-desktop (not two "local" entries) and remote cubes keep their fleet in cubeKey.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";
import { runScreenAssimilations } from "../src/assimilations.ts";
import {
  type Others,
  runScreenNewAssimilation,
} from "../src/new-assimilation.ts";
import { REA_VERSION, type Runner } from "../src/rea.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-t16-rea-")));
const prevFleetHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = join(base, "home");
mkdirSync(process.env.FLEET_HOME, { recursive: true });
afterAll(() => {
  if (prevFleetHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevFleetHome;
  rmSync(base, { recursive: true, force: true });
});

const withRea: Runner = (cmd) =>
  cmd === "rea"
    ? { status: 0, stdout: REA_VERSION, stderr: "" }
    : cmd === "node"
      ? { status: 0, stdout: "v24.12.0", stderr: "" }
      : { status: 0, stdout: "10.0.0", stderr: "" };

describe("Agent map REA multi-machine readout (P1.SS2.SH1.T16 batch 3)", () => {
  test("stamps remote fleet name on machines and projects when remote reports 'local'", async () => {
    const others: Others = async () => ({
      names: ["prince-desktop"],
      run: async () => ({
        code: 0,
        stdout: JSON.stringify({
          machines: [
            {
              name: "local",
              fleet: "local",
              local: true,
              rea: {
                state: "ready",
                installed: REA_VERSION,
                pinned: REA_VERSION,
                problems: [],
                programs: [],
              },
            },
          ],
          projects: [
            { name: "FleetCommand", fleet: "local" },
            { name: "firstmate", fleet: "local" },
          ],
        }),
        stderr: "",
      }),
    });
    const out: string[] = [];
    const code = await runScreenNewAssimilation(["--json"], {
      out: (l) => out.push(l),
      err: () => {},
      rea: withRea,
      others,
    });
    expect(code).toBe(0);
    const box = JSON.parse(out.join("\n")) as {
      machines: Array<{ name: string; fleet: string; local: boolean }>;
      projects: Array<{ name: string; fleet: string }>;
    };
    expect(box.machines.map((m) => [m.name, m.fleet, m.local])).toEqual([
      ["local", "local", true],
      ["prince-desktop", "prince-desktop", false],
    ]);
    expect(box.projects).toEqual([
      { name: "FleetCommand", fleet: "prince-desktop" },
      { name: "firstmate", fleet: "prince-desktop" },
    ]);

    const form = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "assimilationbox.js"),
      ).href
    );
    const fields = form.assimilationFields(box);
    const machineField = fields.find(
      (f: { key: string }) => f.key === "machine",
    );
    expect(machineField.choices.map((c: string[]) => c[0])).toEqual([
      "local",
      "prince-desktop",
    ]);
    const projectField = fields.find(
      (f: { key: string }) => f.key === "project",
    );
    expect(projectField.choices.map((c: string[]) => c[1])).toContain(
      "FleetCommand · prince-desktop",
    );
  });

  test("stamps remote fleet name on assimilations returned as 'local'", async () => {
    const out: string[] = [];
    const code = await runScreenAssimilations(["--json"], {
      out: (l) => out.push(l),
      err: () => {},
      rea: withRea,
      others: async () => ({
        names: ["prince-desktop"],
        run: async () => ({
          code: 0,
          stdout: JSON.stringify({
            assimilations: [
              {
                fleet: "local",
                project: "FleetCommand",
                id: "P1.SS1.SH1.T1",
                title: "Notes",
                program: "Notes.exe",
                feature: "sync",
                machine: "prince-desktop",
                status: "doing",
                state: "running",
                lit: true,
                report: null,
                reportPath: null,
              },
            ],
          }),
          stderr: "",
        }),
      }),
    });
    expect(code).toBe(0);
    const data = JSON.parse(out.join("\n")) as {
      assimilations: Array<{ fleet: string; project: string; id: string }>;
    };
    expect(data.assimilations).toHaveLength(1);
    expect(data.assimilations[0]?.fleet).toBe("prince-desktop");
  });
});
