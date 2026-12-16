// Task P10.SS1.SH1.T83: the plans page shows one plan per project. On 16 Dec 2026 it listed 7 FleetCommand plans:
// the PC's, the Mac's and one for each fc-* test container on the Mac. Now copies of one project (the same remote,
// or for a copy with none the same name) are one entry: the plan home's copy, else this machine's; a hosted test
// container's copy is never an entry; and each Task shows the machine it is assigned to.
import { describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const REMOTE = "github.com/princemanjee/fleetcommand";
const sd = (fleet: string, path: string, extra: object = {}) => ({
  name: "FleetCommand",
  slug: `${fleet}-fleetcommand`,
  path,
  fleet,
  remote: REMOTE,
  ...extra,
});
// The fleets as the PC's selector lists them: this fleet, the Mac, the six containers reached through the Mac,
// and the ROG, offline.
const CHOICES = [
  {
    value: "local",
    local: true,
    via: "",
    hosted: false,
    host: "prince-desktop",
  },
  {
    value: "macstudios-mac-studio",
    local: false,
    via: "",
    hosted: false,
    host: "macstudios-mac-studio",
  },
  ...[
    "fc-arch",
    "fc-debian",
    "fc-fedora",
    "fc-rocky",
    "fc-ubuntu",
    "fc-ubuntu-x64",
  ].map((v) => ({
    value: v,
    local: false,
    via: "macstudios-mac-studio",
    hosted: true,
    host: v,
  })),
  {
    value: "rog",
    local: false,
    via: "",
    hosted: false,
    host: "rog",
    reachable: false,
  },
];
const COPIES = [
  sd("local", "W:\\Code\\Github\\FleetCommand"),
  sd("macstudios-mac-studio", "~/Code/GitHub/FleetCommand"),
  ...["fc-arch", "fc-debian", "fc-fedora", "fc-rocky", "fc-ubuntu"].map((f) =>
    sd(f, "~/Documents/GitHub/FleetCommand"),
  ),
  // An older fleetctl on a container lists no remote: it still belongs to the project of its name.
  sd("fc-ubuntu-x64", "~/Documents/GitHub/FleetCommand", {
    remote: "",
  }),
  {
    name: "wipEout",
    slug: "local-wipeout",
    path: "W:\\Code\\Github\\wipEout",
    fleet: "local",
    remote: "github.com/princemanjee/wipeout",
  },
];

describe("one plan per project on the plans page", () => {
  test("eight copies of FleetCommand are one entry, the plan home's, and no test container is listed", async () => {
    const pm = await load("planmodel.js");
    const one = pm.onePlanCopies(COPIES, {
      choices: CHOICES,
      home: { home: "prince-desktop", here: true },
    });
    const fc = one.filter(
      (x: { sd: { name: string } }) => x.sd.name === "FleetCommand",
    );
    expect(fc.length).toBe(1);
    expect(fc[0].sd.fleet).toBe("local");
    expect(fc[0].machines).toEqual(["local", "macstudios-mac-studio"]);
    expect(fc[0].hidden).toBe(6);
    expect(one.map((x: { sd: { name: string } }) => x.sd.name).sort()).toEqual([
      "FleetCommand",
      "wipEout",
    ]);
  });

  test("on the Mac, the PC's copy is the one shown when the PC is the plan home", async () => {
    const pm = await load("planmodel.js");
    const onMac = [
      sd("local", "~/Code/GitHub/FleetCommand"),
      sd("prince-desktop", "W:\\Code\\Github\\FleetCommand"),
      sd("fc-arch", "~/Documents/GitHub/FleetCommand"),
    ];
    const choices = [
      { value: "local", local: true, host: "macstudios-mac-studio" },
      { value: "prince-desktop", local: false, host: "prince-desktop" },
      { value: "fc-arch", local: false, hosted: true, host: "fc-arch" },
    ];
    const one = pm.onePlanCopies(onMac, {
      choices,
      home: { home: "prince-desktop", here: false },
    });
    expect(one.length).toBe(1);
    expect(one[0].sd.fleet).toBe("prince-desktop");
    // With no plan home set, this machine's copy is shown.
    expect(pm.onePlanCopies(onMac, { choices, home: null })[0].sd.fleet).toBe(
      "local",
    );
  });

  test("a project only test containers hold is not listed", async () => {
    const pm = await load("planmodel.js");
    const only = [
      sd("fc-arch", "~/x", {
        name: "Scratch",
        remote: "github.com/x/scratch",
      }),
    ];
    expect(pm.onePlanCopies(only, { choices: CHOICES })).toEqual([]);
  });

  test("the entry is named once, says where the plan is held, and counts the Tasks by machine", async () => {
    const art = await load("artifacts.js");
    const items = [
      {
        id: "P1",
        level: "epic",
        parent: null,
        title: "Delivery",
        status: "doing",
      },
      {
        id: "P1.SS1",
        level: "feature",
        parent: "P1",
        title: "F",
        status: "doing",
      },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        title: "S",
        status: "doing",
      },
      {
        id: "P1.SS1.SH1.T1",
        level: "task",
        parent: "P1.SS1.SH1",
        title: "PC work",
        status: "doing",
        machine: "windows",
      },
      {
        id: "P1.SS1.SH1.T2",
        level: "task",
        parent: "P1.SS1.SH1",
        title: "Mac work",
        status: "todo",
        machine: "macstudios-mac-studio",
      },
      {
        id: "P1.SS1.SH1.T3",
        level: "task",
        parent: "P1.SS1.SH1",
        title: "More Mac work",
        status: "backlog",
        machine: "macstudios-mac-studio",
      },
    ];
    const e = art.spacedockPlanEntry(COPIES[0], items, {
      machines: ["local", "macstudios-mac-studio"],
      hidden: 6,
    });
    expect(e.title).toBe("FleetCommand plan");
    expect(e.body.text).toContain("One plan for the project, held on");
    expect(e.body.text).toContain("Mac holds a copy that merges into it");
    expect(e.body.text).toContain("2 on Mac");
    // The tree keeps each item's machine for the row's chip.
    expect(
      e.body.tree.find((x: { id: string }) => x.id === "P1.SS1.SH1.T2").machine,
    ).toBe("macstudios-mac-studio");
  });

  test("the Sector names machines give themselves read as PC and Mac", async () => {
    const lib = await load("lib.js");
    expect(lib.machineShort("windows")).toBe("PC");
    expect(lib.machineShort("macos")).toBe("Mac");
    expect(lib.machineShort("macstudios-mac-studio")).toBe("Mac");
    expect(lib.machineShort("prince-desktop")).toBe("PC");
  });

  test("machineCounts counts Tasks and work items by machine, decisions aside", async () => {
    const pm = await load("planmodel.js");
    const m = pm.machineCounts([
      { level: "task", machine: "a" },
      { level: "item", machine: "a" },
      { level: "task" },
      { level: "task", machine: "a", hold: { origin: "x" } },
      { level: "sprint", machine: "a" },
    ]);
    expect([...m]).toEqual([
      ["a", 2],
      ["", 1],
    ]);
  });
});
