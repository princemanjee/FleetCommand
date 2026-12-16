// Task P10.SS1.SH1.T104: the Spend page with fleet prince-desktop chosen differed on the ROG. Its three
// session-log rows ("~$1266 from session logs, this month, outside StarFleet Command · ... · <fleets> not counted")
// named different fleets on each machine:
//   Mac: Mac, ROG, Arch, ... not counted (right: every fleet but the PC)
//   ROG: Mac, PC, Arch, ... not counted (`sector here` on the ROG says { name: "windows", host: "LAPTOP-TP0NNL4L" },
//        and "windows" is the PC's tag, so the ROG called itself PC)
//   PC:  Mac, PC, ROG, ... not counted (the PC's own choice is "local", so "prince-desktop" chosen on the PC
//        itself did not count it as read)
// The same command in PowerShell and zsh: bun test test/fleet-view-t104-spend-same.test.ts
import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";

const modUrl = (file: string) =>
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href;
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const lib: any = await import(modUrl("lib.js"));
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const spend: any = await import(modUrl("spendview.js"));
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const sel: any = await import(modUrl("fleetsel.js"));

const FLEETS = [
  "macstudios-mac-studio",
  "prince-desktop",
  "rog",
  "fc-arch",
  "fc-debian",
];
// Each machine's selector, built the way the window builds it: its own fleet is "local", labelled with the name the
// other machines give it.
const machines = [
  {
    me: "macstudios-mac-studio",
    os: "macos",
    here: ["macos", "MacStudios-Mac-Studio.local"],
  },
  { me: "prince-desktop", os: "windows", here: ["windows", "PRINCE-Desktop"] },
  { me: "rog", os: "windows", here: ["windows", "LAPTOP-TP0NNL4L"] },
].map((m) => ({
  ...m,
  choices: sel.fleetChoices(
    {
      fleets: FLEETS.map((name) =>
        name === m.me
          ? { name, local: true }
          : { name, reachable: true, hosted: name.startsWith("fc-") },
      ),
    },
    {
      members: FLEETS.map((name) => ({
        name,
        how: name === m.me ? "this_machine" : "direct",
      })),
    },
  ),
}));
const notCountedOn = (
  m: (typeof machines)[number],
  selection: string,
): string[] =>
  spend
    .notCounted(m.choices, sel.targetFleets(selection, m.choices))
    .map((f: string) => lib.machineShort(f, m.os, m.here));

describe("T104: the Spend page names the same fleets on every machine", () => {
  it("each machine tags itself as the others do", () => {
    const [mac, pc, rog] = machines;
    expect(lib.machineShort("local", mac.os, mac.here)).toBe("Mac");
    expect(lib.machineShort("local", pc.os, pc.here)).toBe("PC");
    expect(lib.machineShort("local", rog.os, rog.here)).toBe("ROG");
    expect(lib.machineShort(null, rog.os, rog.here)).toBe("ROG");
  });

  it("fleet prince-desktop chosen: every machine leaves out the same fleets", () => {
    const lists = machines.map((m) => notCountedOn(m, "prince-desktop"));
    for (const l of lists) expect(l).toEqual(["Mac", "ROG", "Arch", "Debian"]);
  });

  it("each machine's own fleet chosen by name or as local counts it as read", () => {
    for (const m of machines) {
      expect(notCountedOn(m, m.me)).toEqual(notCountedOn(m, "local"));
      expect(notCountedOn(m, m.me)).not.toContain(
        lib.machineShort("local", m.os, m.here),
      );
    }
  });

  it("all fleets chosen: none left out", () => {
    for (const m of machines) expect(notCountedOn(m, "all")).toEqual([]);
  });
});
