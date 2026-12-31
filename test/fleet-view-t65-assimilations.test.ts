// Task P8.SS1.SH1.T65: the Assimilations view. The pure logic (assimilationmodel.js) is checked against the CLI
// contract through the sample set (assimilationfixture.js); the wiring (activity-bar icon, palette, header, center
// view, Decisions page, Borg sector) is checked in the sources; the icons are checked as files.
import { beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";

const dir = join(import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(join(dir, f), "utf8");
// biome-ignore lint/suspicious/noExplicitAny: plain JS modules
type Mod = any;
let M: Mod;
let F: Mod;
let V: Mod;
let B: Mod;

beforeAll(async () => {
  M = await import(pathToFileURL(join(dir, "assimilationmodel.js")).href);
  F = await import(pathToFileURL(join(dir, "assimilationfixture.js")).href);
  V = await import(pathToFileURL(join(dir, "assimilationsview.js")).href);
  B = await import(pathToFileURL(join(dir, "assimilationbox.js")).href);
});

const pngSize = (f: string) => {
  const b = readFileSync(join(dir, "icons", f));
  expect(b.subarray(1, 4).toString("latin1")).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

describe("the sample set follows the CLI contract", () => {
  it("list items carry id, title, project, stage, species (name, path, sector, scan) and updated", () => {
    for (const a of F.FIXTURE_LIST) {
      expect(Object.keys(a).sort()).toEqual(
        ["id", "project", "species", "stage", "title", "updated"].sort(),
      );
      for (const s of a.species) {
        expect(Object.keys(s).sort()).toEqual(
          ["name", "path", "scan", "sector"].sort(),
        );
        expect(Object.keys(s.scan).sort()).toEqual(["state", "task"]);
      }
    }
  });
  it("show adds understand, outcome, findings, grilling, spec, tickets and paused", () => {
    for (const a of F.FIXTURE_LIST) {
      const s = F.FIXTURE_SHOW[a.id];
      for (const k of [
        "understand",
        "outcome",
        "findings",
        "grilling",
        "spec",
        "tickets",
        "paused",
      ])
        expect(k in s).toBe(true);
      for (const r of s.grilling.rounds) {
        expect(Object.keys(r).sort()).toEqual(
          ["hold", "n", "questions", "state"].sort(),
        );
        for (const q of r.questions)
          expect(Object.keys(q).sort()).toEqual(
            ["answer", "options", "q", "recommended"].sort(),
          );
      }
      for (const t of s.tickets)
        expect(Object.keys(t).sort()).toEqual(
          ["after", "state", "task", "title"].sort(),
        );
    }
  });
});

describe("stages", () => {
  it("are the seven of the design, in order, whatever the spelling", () => {
    expect(M.STAGES.map((s: string[]) => s[1])).toEqual([
      "Scanning",
      "Grilling",
      "Spec",
      "Tickets",
      "Awaiting build",
      "Building",
      "Done",
    ]);
    expect(M.stageLabel("Awaiting build")).toBe("Awaiting build");
    expect(M.stageLabel("awaiting_build")).toBe("Awaiting build");
    expect(M.stageIndex("building")).toBe(5);
    expect(M.canBuild({ stage: "awaiting-build" })).toBe(true);
    expect(M.canBuild({ stage: "grilling" })).toBe(false);
  });
});

describe("the list across both machines", () => {
  it("stamps the machine, keeps one per project and id, newest first", () => {
    const pc = [
      {
        id: "a",
        title: "A",
        project: "X",
        stage: "scanning",
        species: [],
        updated: "2026-11-28T10:00:00Z",
      },
    ];
    const mac = [
      { ...pc[0] },
      {
        id: "b",
        title: "B",
        project: "Y",
        stage: "done",
        species: [],
        updated: "2026-11-28T11:00:00Z",
      },
    ];
    const all = M.mergeLists([
      { fleet: "local", items: pc },
      { fleet: "mac", items: mac },
    ]);
    expect(
      all.map((a: { id: string; fleet: string }) => [a.id, a.fleet]),
    ).toEqual([
      ["b", "mac"],
      ["a", "local"],
    ]);
    expect(M.assimKey(all[0])).toBe("mac:Y:b");
    expect(M.parseKey("mac:Y:b")).toEqual({
      fleet: "mac",
      project: "Y",
      id: "b",
    });
  });
});

describe("the page", () => {
  const a = () =>
    JSON.parse(JSON.stringify(F.FIXTURE_SHOW["draft-autosave-like-notes"]));
  it("has one tab per Species, then Grilling, Spec and Tickets", () => {
    expect(M.pageTabs(a()).map((t: string[]) => t[0])).toEqual([
      "species:notes-mac",
      "species:onenote-pc",
      "species:obsidian-pc",
      "grilling",
      "spec",
      "tickets",
    ]);
    // An open round is what the page opens on.
    expect(M.pickTab(a(), null)).toBe("grilling");
    expect(M.pickTab(a(), "species:notes-mac")).toBe("species:notes-mac");
  });
  it("a paused Scan offers Continue without it / Retry on another model / Drop the Species", () => {
    const s = M.speciesDetail(a(), "onenote-pc");
    expect(s.paused.reason).toContain("declined");
    expect(s.choices.map((c: string[]) => c[1])).toEqual([
      "Continue without it",
      "Retry on another model",
      "Drop the Species",
    ]);
    expect(M.scanChoiceArgs(a(), "onenote-pc", "retry")).toEqual([
      "assimilation",
      "scan-choice",
      "draft-autosave-like-notes",
      "onenote-pc",
      "retry",
    ]);
    expect(M.speciesDetail(a(), "notes-mac").findings).toContain(
      "docs/assimilations/draft-autosave-like-notes/findings-notes-mac.md",
    );
  });
  it("a grilling round answers its held decision: Accept all, or an option / own words per question", () => {
    const round = M.openRounds(a())[0];
    expect(round.hold).toBe("H-P3-R2");
    const all = M.roundAnswerArgs(round, M.acceptAll(round), "/r");
    expect(all.slice(0, 6)).toEqual([
      "answer",
      "H-P3-R2",
      "--by",
      "fleet-admiral",
      "--root",
      "/r",
    ]);
    expect(all[7]).toContain("1. Where do unsaved drafts live");
    expect(all[7]).toContain("One app folder, like Notes");
    const mixed = M.roundAnswerArgs(
      round,
      [{ option: "Both" }, { words: "Ask, but only once a day" }, {}],
      null,
    );
    expect(mixed[4]).toBe("--words");
    expect(mixed[5]).toContain("Both");
    expect(mixed[5]).toContain("Ask, but only once a day");
    expect(mixed[5]).toContain("The last 10");
    expect(M.questionOptions(round.questions[0])[0]).toBe(
      "One app folder, like Notes",
    );
  });
  it("Build, Stop and the tickets' edit and drop are the contract's commands", () => {
    const p2 = F.FIXTURE_SHOW["offline-sync-queue"];
    expect(M.buildArgs(p2)).toEqual([
      "assimilation",
      "build",
      "offline-sync-queue",
    ]);
    expect(M.stopArgs(p2)).toEqual([
      "assimilation",
      "stop",
      "offline-sync-queue",
    ]);
    expect(M.ticketSetArgs(p2.tickets[1], "New")).toEqual([
      "task",
      "set",
      "P2.SS3.SH1.T2",
      "--title",
      "New",
    ]);
    expect(M.ticketDropArgs(p2.tickets[1])).toEqual([
      "task",
      "rm",
      "P2.SS3.SH1.T2",
    ]);
    expect(M.afterText(p2.tickets[1].after)).toBe("P2.SS3.SH1.T1");
  });
});

describe("New Assimilation", () => {
  it("submits assimilation new with every Species row, the outcome only when given, and project or new project", () => {
    const r = M.newAssimilationArgs({
      species: [
        { path: "/Applications/Notes.app", sector: "mac" },
        { path: "", sector: "windows" },
        { path: "C:\\x\\a.exe", sector: "windows" },
      ],
      understand: "how drafts save",
      outcome: "",
      project: "wipEout",
    });
    expect(r.args).toEqual([
      "assimilation",
      "new",
      "--species",
      "/Applications/Notes.app@mac",
      "--species",
      "C:\\x\\a.exe@windows",
      "--understand",
      "how drafts save",
      "--project",
      "wipEout",
      "--json",
    ]);
    const n = M.newAssimilationArgs({
      species: [{ path: "/a", sector: "mac" }],
      understand: "u",
      outcome: "o",
      project: M.NEW_PROJECT,
      newProject: "DraftSaver",
    });
    expect(n.args.slice(-5)).toEqual([
      "--outcome",
      "o",
      "--new-project",
      "DraftSaver",
      "--json",
    ]);
    expect(
      M.newAssimilationArgs({ species: [], understand: "u", project: "p" })
        .error,
    ).toContain("Species");
    expect(
      M.newAssimilationArgs({
        species: [{ path: "/a", sector: "m" }],
        understand: "u",
        project: M.NEW_PROJECT,
      }).error,
    ).toContain("new project");
  });
  it("offers this machine by its Sector name and the other machine by its own", () => {
    const readout = {
      machines: [
        { name: "local", fleet: "local", local: true },
        {
          name: "macstudios-mac-studio",
          fleet: "macstudios-mac-studio",
          local: false,
        },
      ],
      projects: [
        { name: "wipEout", fleet: "local" },
        { name: "wipEout", fleet: "macstudios-mac-studio" },
      ],
    };
    const f = B.newAssimilationFields(readout, { name: "windows" });
    expect(f.map((x: { key: string }) => x.key)).toEqual([
      "species",
      "understand",
      "outcome",
      "project",
      "newProject",
    ]);
    expect(f[0].sectors.map((s: string[]) => s[0])).toEqual([
      "windows",
      "macstudios-mac-studio",
    ]);
    expect(f[3].choices.map((c: string[]) => c[0])).toEqual([
      "wipEout",
      M.NEW_PROJECT,
    ]);
    expect(f[2].optional).toBe(true);
    expect(f[4].show({ project: M.NEW_PROJECT })).toBe(true);
  });
});

describe("wiring", () => {
  it("the activity bar has the Assimilations icon, a single replaceable picture", () => {
    expect(src("sidebar.js")).toContain(
      '{ id: "assimilations", icon: "box", img: "assimilations.png"',
    );
    expect(src("toolbar.js")).toContain(
      'assimilations: { left: "rail", right: "rail" }',
    );
    expect(src("workspace.js")).toContain(
      'v.kind === "assimilations") body = assimilationsView',
    );
    expect(src("palette.js")).toContain('cmd: "assimilations"');
    expect(src("lib.js")).toContain(
      '["assimilation", "list"], ["assimilation", "show"]',
    );
    expect(V.ICON).toBe("mods/fleet-view/icons/assimilations.png");
  });
  it("the Decisions page draws the open grilling rounds and does not list their holds again", () => {
    const d = src("decisions.js");
    expect(d).toContain("grillingSection(t)");
    expect(d).toContain("!held.has(String(d.key))");
  });
  it("the Borg sector box opens the view; cubes per Assimilation, spheres per Species", () => {
    const m = src("mapview.js");
    expect(m).toContain(
      'z === "rea", (e) => e.cursor_pointer().on_mouse_down("left", stopDown).on_click(() => openAssimilations()))',
    );
    expect(m).toContain('barPicture("borg-sphere.png")');
    expect(m).toContain('barPicture("borg-cube.png")');
  });
  it("a sphere is lit while its Scan runs or waits and dimmed once its report is in or it was dropped", async () => {
    const map = await import(pathToFileURL(join(dir, "mapview.js")).href);
    expect(map.sphereLit({ scan: { state: "running" } })).toBe(true);
    expect(map.sphereLit({ scan: { state: "waiting" } })).toBe(true);
    expect(map.sphereLit({ scan: { state: "done" } })).toBe(false);
    expect(map.sphereLit({ scan: { state: "dropped" } })).toBe(false);
  });
  it("the icons are PNG files: the cube placeholder and the sphere cut 300x300 like the Borg cube", () => {
    expect(pngSize("assimilations.png")).toEqual([128, 128]);
    expect(pngSize(".bar/borg-sphere.png")).toEqual([300, 300]);
    expect(pngSize(".bar/borg-cube.png")).toEqual([300, 300]);
  });
});

describe("what T63's fleetctl gives beyond the sample set", () => {
  it("a stopped Assimilation is Stopped, with no Build and no Stop", () => {
    expect(M.stageLabel("Stopped")).toBe("Stopped");
    expect(M.canBuild({ stage: "Stopped" })).toBe(false);
    expect(M.canStop({ stage: "Stopped" })).toBe(false);
  });
  it("a skipped Scan is Skipped, and pause choices given as { key, label } are understood", () => {
    expect(M.scanLabel("skipped")).toBe("Skipped");
    const choices = M.pauseChoices({
      choices: [
        { key: "continue", label: "Continue without it" },
        { key: "drop", label: "Drop the Species" },
      ],
    });
    expect(choices.map((c: string[]) => c[0])).toEqual(["continue", "drop"]);
  });
});
