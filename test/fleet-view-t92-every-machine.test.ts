// Task P10.SS1.SH1.T92: the plans page and the Tasks page are the same on every machine. The listings below are the
// real ones of 16 Dec 2026 (`fleetctl screen fleet --json` on the PC and on the Mac; folders shortened): the PC holds 26 projects, the Mac
// 11 (7 of them also on the PC), and six fc-* test containers on the Mac hold FleetCommand. Seen from the PC the Mac
// is `macstudios-mac-studio` and the containers are reached through it; seen from the Mac the PC is `prince-desktop`
// and the containers are on its loopback. With the plan home known on both (the PC), both pages list the same 30
// projects, each once, each from the same machine's copy.
import { describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const PC_REPOS: [string, string][] = [
  ["wipEout", "princemanjee/wipeout"],
  ["StartupGenerator", "princemanjee/startupgenerator"],
  ["FleetCommand", "princemanjee/fleetcommand"],
  ["firstmate", "kunchenguid/firstmate"],
  ["Design Systems", "princemanjee/design-systems"],
  ["princerehman.com", "princemanjee/princerehman.com"],
  ["mempalace", "mempalace/mempalace"],
  ["OmniRoute", "cheaper-inference/omniroute"],
  ["Claire-s", "princemanjee/claire-s"],
  ["EngineeredPromptLibrary", "princemanjee/engineeredpromptlibrary"],
  ["Farah11", "princemanjee/farah11"],
  ["fontGeek", "princemanjee/fontgeek"],
  ["Hope", "princemanjee/hope"],
  ["Kardashian-Filter", "princemanjee/kardashian-filter"],
  ["KItten33-Algo", "princemanjee/kitten33-algo"],
  ["PanopticonParadigm", "princemanjee/panopticonparadigm"],
  ["PhotonicComputing", "princemanjee/photoniccomputing"],
  ["Poetry", "princemanjee/poetry"],
  ["princemanjee.github.io", "princemanjee/princemanjee.github.io"],
  ["sophuckit.github.io", "princemanjee/sophuckit.github.io"],
  ["TakeDown", "princemanjee/takedown"],
  ["Tripp", "princemanjee/tripp"],
  ["FoF", "princemanjee/fof"],
  ["MPS-Open", "princemanjee/mps-open"],
  ["PRMLLMLibrary", "princemanjee/prmllmlibrary"],
  ["GambitFighters", "princemanjee/gambitfighters"],
];
const MAC_REPOS: [string, string][] = [
  ["OmniRoute", "cheaper-inference/omniroute"],
  ["StartupGenerator", "princemanjee/startupgenerator"],
  ["ToolManager", "princemanjee/toolmanager"],
  ["JobApplyFramework", "princemanjee/jobapplyframework"],
  ["REA", "morluto/rea"],
  ["FleetCommand", "princemanjee/fleetcommand"],
  ["MPS-Open", "princemanjee/mps-open"],
  ["wipEout", "princemanjee/wipeout"],
  ["GambitFighters", "princemanjee/gambitfighters"],
  ["GambitChess", "princemanjee/gambitchess"],
  ["princerehman.com", "princemanjee/princerehman.com"],
];
const BOXES = [
  "fc-arch",
  "fc-debian",
  "fc-fedora",
  "fc-rocky",
  "fc-ubuntu",
  "fc-ubuntu-x64",
];

const pcPath = (n: string) => `W:\\Code\\Github\\${n}`;
const macPath = (n: string) => `/Volumes/Code/GitHub/${n}`;
const docks = (
  fleet: string,
  repos: [string, string][],
  path: (n: string) => string,
) =>
  repos.map(([name, r]) => ({
    name,
    slug: `${fleet}-${name}`,
    fleet,
    path: path(name),
    remote: `github.com/${r}`,
  }));
const boxes = () =>
  BOXES.map((b) => ({
    name: "FleetCommand",
    slug: `${b}-fc`,
    fleet: b,
    path: "/srv/clone/FleetCommand",
    remote: "/srv/fleetcommand",
  }));

// The PC's view: this fleet, the Mac, the containers through the Mac, the ROG (no spacedocks).
const PC = {
  sds: [
    ...docks("local", PC_REPOS, pcPath),
    ...docks("macstudios-mac-studio", MAC_REPOS, macPath),
    ...boxes(),
  ],
  choices: [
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
    {
      value: "rog",
      local: false,
      via: "",
      hosted: false,
      host: "laptop-tp0nnl4l",
    },
    ...BOXES.map((b) => ({
      value: b,
      local: false,
      via: "macstudios-mac-studio",
      hosted: true,
      host: b,
    })),
  ],
  home: {
    home: "windows",
    here: true,
    sector: "windows",
    host: "PRINCE-Desktop",
    fleet: "local",
  },
};
// The Mac's view: this fleet, the containers on its loopback, the ROG, the PC as prince-desktop.
const MAC = {
  sds: [
    ...docks("local", MAC_REPOS, macPath),
    ...boxes(),
    ...docks("prince-desktop", PC_REPOS, pcPath),
  ],
  choices: [
    {
      value: "local",
      local: true,
      via: "",
      hosted: false,
      host: "macstudios-mac-studio",
    },
    ...BOXES.map((b) => ({
      value: b,
      local: false,
      via: "",
      hosted: true,
      host: b,
    })),
    {
      value: "rog",
      local: false,
      via: "",
      hosted: false,
      host: "laptop-tp0nnl4l",
    },
    {
      value: "prince-desktop",
      local: false,
      via: "",
      hosted: false,
      host: "prince-desktop",
    },
  ],
  home: {
    home: "prince-desktop",
    here: false,
    sector: "macos",
    host: "MacStudios-Mac-Studio.local",
    fleet: "prince-desktop",
  },
};

// Which copy each project shows, as a machine-independent fact: the project's name and the folder of the copy.
const picks = (one: { sd: { name: string; path: string } }[]) =>
  one.map((o) => `${o.sd.name} @ ${o.sd.path}`).sort();

describe("the plans page: every project once, the same copy on every machine", () => {
  test("the PC and the Mac list the same 30 projects from the same copies", async () => {
    const { onePlanCopies } = await load("planmodel.js");
    const pc = onePlanCopies(PC.sds, { choices: PC.choices, home: PC.home });
    const mac = onePlanCopies(MAC.sds, {
      choices: MAC.choices,
      home: MAC.home,
    });
    expect(pc.length).toBe(30);
    expect(picks(mac)).toEqual(picks(pc));
    // A project both machines hold shows the plan home's (the PC's) copy on both.
    for (const name of [
      "FleetCommand",
      "wipEout",
      "GambitFighters",
      "OmniRoute",
    ]) {
      expect(
        pc.find((o: { sd: { name: string } }) => o.sd.name === name).sd.path,
      ).toBe(pcPath(name));
      expect(
        mac.find((o: { sd: { name: string } }) => o.sd.name === name).sd.path,
      ).toBe(pcPath(name));
    }
    // A project only the Mac holds is listed on the PC too, from the Mac's copy.
    expect(
      pc.find((o: { sd: { name: string } }) => o.sd.name === "GambitChess").sd
        .path,
    ).toBe(macPath("GambitChess"));
    // No test container's copy is an entry on either machine.
    expect(
      [...pc, ...mac].some((o: { sd: { fleet: string } }) =>
        o.sd.fleet.startsWith("fc-"),
      ),
    ).toBe(false);
  });

  test("before: the Mac with no home, or the home under the PC's own Sector name, showed the Mac's copies", async () => {
    const { onePlanCopies } = await load("planmodel.js");
    for (const home of [null, { home: "windows", here: false }]) {
      const mac = onePlanCopies(MAC.sds, { choices: MAC.choices, home });
      expect(
        mac.find((o: { sd: { name: string } }) => o.sd.name === "FleetCommand")
          .sd.path,
      ).toBe(macPath("FleetCommand"));
    }
  });

  test("each entry says the same thing on both machines: held on the PC, the Mac holds a copy", async () => {
    const { onePlanCopies } = await load("planmodel.js");
    const lib = await load("lib.js");
    const text = (v: typeof PC, os: string) => {
      const one = onePlanCopies(v.sds, {
        choices: v.choices,
        home: v.home,
      }).find((o: { sd: { name: string } }) => o.sd.name === "FleetCommand");
      return one.machines.map((m: string) =>
        m === "local" ? lib.thisMachineShort(os) : lib.machineShort(m),
      );
    };
    expect(text(PC, "windows")).toEqual(["PC", "Mac"]);
    expect(text(MAC, "macos")).toEqual(["PC", "Mac"]);
  });
});

describe("the plans page names machines alike and lists projects whose home copy has no plan", () => {
  test("the other copies come in one order on every machine, so a missing plan falls back to the same copy", async () => {
    const { onePlanCopies } = await load("planmodel.js");
    const alt = (v: typeof PC) =>
      onePlanCopies(v.sds, { choices: v.choices, home: v.home })
        .find((o: { sd: { name: string } }) => o.sd.name === "OmniRoute")
        .alt.map((a: { sd: { path: string } }) => a.sd.path);
    expect(alt(PC)).toEqual([macPath("OmniRoute")]);
    expect(alt(MAC)).toEqual(alt(PC));
  });

  test("an entry names the machine holding its plan as PC or Mac, on both machines", async () => {
    const { onePlanCopies } = await load("planmodel.js");
    const { spacedockPlanEntry } = await load("artifacts.js");
    const entry = (v: typeof PC) => {
      const one = onePlanCopies(v.sds, {
        choices: v.choices,
        home: v.home,
      }).find((o: { sd: { name: string } }) => o.sd.name === "GambitChess");
      return spacedockPlanEntry(one.sd, [], one);
    };
    // GambitChess is only on the Mac: "Mac" on the PC; on the Mac this machine is named by its system, as machineShort does.
    expect(entry(PC).h.where).toBe("Mac");
    expect(entry(PC).hasTree).toBe(false);
    expect(entry(PC).body.text).toContain("No items yet.");
  });
});

describe("the Tasks page: every project once, named plainly, in name order", () => {
  const repos = (v: typeof PC) =>
    v.sds.map((s) => ({
      name: s.name,
      spacedock: s.name,
      path: s.path,
      remote: s.remote,
      ...(s.fleet === "local" ? {} : { machine: s.fleet }),
      tasks: [{ id: "T1", title: `${s.name} @ ${s.path}`, status: "doing" }],
    }));

  test("the PC and the Mac show the same repos, from the same copies", async () => {
    const { oneRepoPerProject, repoKey } = await load("tasksmodel.js");
    const pc = oneRepoPerProject(
      { repos: repos(PC), agents: [] },
      { choices: PC.choices, home: PC.home },
    );
    const mac = oneRepoPerProject(
      { repos: repos(MAC), agents: [] },
      { choices: MAC.choices, home: MAC.home },
    );
    const keys = (pg: { repos: unknown[] }): string[] => pg.repos.map(repoKey);
    expect(keys(pc).length).toBe(30);
    expect(keys(mac)).toEqual(keys(pc));
    expect(keys(pc)).toEqual(
      [...keys(pc)].sort((a: string, b: string) => a.localeCompare(b)),
    );
    expect(keys(pc).some((k: string) => k.includes(" on "))).toBe(false);
    const fc = (pg: {
      repos: { name: string; path: string; tasks: { title: string }[] }[];
    }) => pg.repos.find((r) => r.name === "FleetCommand");
    expect(fc(pc)?.path).toBe(pcPath("FleetCommand"));
    expect(fc(mac)?.path).toBe(pcPath("FleetCommand"));
    expect(fc(mac)?.tasks[0]?.title).toBe(fc(pc)?.tasks[0]?.title);
  });

  test("an agent on a dropped copy names the kept repo, so its task row still finds it", async () => {
    const { oneRepoPerProject } = await load("tasksmodel.js");
    const page = oneRepoPerProject(
      {
        repos: repos(MAC),
        agents: [
          { key: "a", address: "t1", repo: "FleetCommand", task: "T1" },
          {
            key: "b",
            address: "prince-desktop/t2",
            repo: "FleetCommand on prince-desktop",
            task: "T1",
          },
          {
            key: "c",
            address: "fc-arch/t3",
            repo: "FleetCommand on fc-arch",
            task: "T1",
          },
        ],
      },
      { choices: MAC.choices, home: MAC.home },
    );
    expect(page.agents.map((a: { repo: string }) => a.repo)).toEqual([
      "FleetCommand",
      "FleetCommand",
      "FleetCommand",
    ]);
    const kept = page.repos.find(
      (r: { name: string }) => r.name === "FleetCommand",
    );
    expect(kept.holder).toBe("prince-desktop");
    expect(kept.machines).toEqual(["prince-desktop", "local"]);
  });
});

describe("the Decisions page: the plan home's copy owns each row on every machine", () => {
  // The two open docs decisions of 16 Dec: the PC's copy holds D23, the Mac's copy (folded, older numbering) D20 and
  // an answer to D19 the PC's copy records as published.
  const bearings = (pcFleet: string, macFleet: string) => ({
    decisions: [
      {
        fleet: macFleet,
        spacedock: "FleetCommand",
        path: macPath("FleetCommand"),
        holds: [
          {
            id: "P3.SS1.SH1.T2.D20",
            prompt: "Publish the docs update?",
            options: ["Publish", "Not now"],
            state: "open",
          },
        ],
      },
      {
        fleet: pcFleet,
        spacedock: "FleetCommand",
        path: pcPath("FleetCommand"),
        holds: [
          {
            id: "P12.SS1.SH1.T2.D23",
            prompt: "Publish the docs update?",
            options: ["Publish", "Not now"],
            state: "open",
          },
        ],
      },
    ],
    answered: [],
  });
  const projects = (pcFleet: string, macFleet: string) => [
    {
      fleet: macFleet,
      name: "FleetCommand",
      slug: `${macFleet}/fc`,
      path: macPath("FleetCommand"),
      remote: "github.com/princemanjee/fleetcommand",
      tasks: [],
    },
    {
      fleet: pcFleet,
      name: "FleetCommand",
      slug: `${pcFleet}/fc`,
      path: pcPath("FleetCommand"),
      remote: "github.com/princemanjee/fleetcommand",
      tasks: [],
    },
  ];
  // biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
  const store = () => (globalThis as any).__fvStore;
  const view = async (pcFleet: string, macFleet: string, homeFleet: string) => {
    const mod = await load("decisions.js");
    // biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
    const G = (globalThis as any).__fvDec3;
    const before = store().fleet;
    store().fleet = { val: { planHome: { fleet: homeFleet } } };
    try {
      G.raw = mod.bearingsToRaw(bearings(pcFleet, macFleet));
      G.sug = {};
      const [g] = mod.build(projects(pcFleet, macFleet));
      return {
        fleet: g.fleet,
        path: g.path,
        keys: g.items.map((x: { key: string }) => x.key),
      };
    } finally {
      store().fleet = before;
    }
  };

  test("the PC and the Mac name the PC's copy and list the rows in one order", async () => {
    const pc = await view("local", "macstudios-mac-studio", "local");
    const mac = await view("prince-desktop", "local", "prince-desktop");
    expect(pc.path).toBe(pcPath("FleetCommand"));
    expect(mac.path).toBe(pcPath("FleetCommand"));
    expect(pc.fleet).toBe("local");
    expect(mac.fleet).toBe("prince-desktop");
    expect(mac.keys).toEqual(pc.keys);
    expect(pc.keys).toEqual(["P12.SS1.SH1.T2.D23", "P3.SS1.SH1.T2.D20"]);
  });

  test("decision ids sort as numbers, newest first", async () => {
    const { sameOrder } = await load("decisions.js");
    const ks = ["T2.D99", "T2.D100", "T2.D20"].map((key) => ({ key }));
    expect(ks.sort(sameOrder).map((x) => x.key)).toEqual([
      "T2.D100",
      "T2.D99",
      "T2.D20",
    ]);
  });
});
