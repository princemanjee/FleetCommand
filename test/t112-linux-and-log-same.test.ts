// Task P10.SS1.SH1.T112: the owner, 16 Dec 2026, "the experience should be the same and consistent from every
// machine in the fleet". The screen check of 20:35 found two things that read differently per machine:
//   1. Dashboard: the six Linux containers each hold a FleetCommand copy made from one image, so their plan files
//      carry the same time and their tasks tie on every rule of lib.js newerCopy. The copy listed first won, and
//      each machine lists in the order its reads came back: the PC showed fc-fedora's rows, the Mac and the ROG
//      fc-rocky's. The last word is now the fleets' one order, the same on every machine.
//   2. Ship's Log: two lines written on the Mac during the run were on the Mac's page only. A row written after the
//      run began is in flight, not a difference; an older row missing on a machine still is.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  canonFleet,
  compareRun,
  inFlightFrom,
  logInFlight,
  type MachineRender,
  type MachineResult,
  SKEW_MS,
} from "../src/screen-check.ts";
import { logStamp, type PageRecord } from "../src/screen-check-render.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const load = async (f: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  (await import(pathToFileURL(joinPath(p, modDir, f)).href)) as any;

describe("copies that tie go the same way on every machine (Dashboard, Linux containers)", () => {
  const copy = (fleet: string) => ({
    slug: `${fleet}:FleetCommand`,
    fleet,
    name: "FleetCommand",
    path: "/home/fleet/FleetCommand",
    planAt: "2026-12-16T18:00:00.000Z",
    agents: [],
    tasks: [
      {
        id: "P3.SS1.SH1.T1",
        title: "Linux desktops",
        status: "todo",
        created: "2026-12-16T17:00:00.000Z",
      },
      {
        id: "P3.SS1.SH1.T2",
        title: "Brand the launchers",
        status: "blocked",
        created: "2026-12-16T17:00:00.000Z",
      },
    ],
  });
  it("whichever container answers first, every task's copy is the same one", async () => {
    const lib = await load("lib.js");
    const fleets = [
      "fc-ubuntu",
      "fc-rocky",
      "fc-fedora",
      "fc-arch",
      "fc-debian",
      "fc-ubuntu-x64",
    ];
    const winners = new Set<string>();
    for (let k = 0; k < fleets.length; k++) {
      // Each machine's own read order: a rotation, and the same list reversed.
      const order = [...fleets.slice(k), ...fleets.slice(0, k)];
      for (const list of [order, [...order].reverse()]) {
        const won = [...lib.taskCopies(list.map(copy)).values()].map(
          (c: { p: { fleet: string }; holders: string[] }) => {
            expect(c.holders.length).toBe(fleets.length);
            return c.p.fleet;
          },
        );
        expect(won.length).toBe(2);
        for (const w of won) winners.add(w);
      }
    }
    expect([...winners]).toEqual(["fc-arch"]);
  });
  it("a newer plan file still wins over the order of names", async () => {
    const lib = await load("lib.js");
    const old = copy("fc-arch");
    const newer = { ...copy("fc-rocky"), planAt: "2026-12-16T19:00:00.000Z" };
    for (const list of [
      [old, newer],
      [newer, old],
    ]) {
      const won = [...lib.taskCopies(list).values()].map(
        (c: { p: { fleet: string } }) => c.p.fleet,
      );
      expect(won).toEqual(["fc-rocky", "fc-rocky"]);
    }
  });
});

describe("Ship's Log lines written during the run are in flight", () => {
  const T0 = Date.parse("2026-12-16T20:35:00Z");
  const iso = (ms: number) => new Date(ms).toISOString();
  const line = (fleet: string, at: number, text: string) =>
    `${fleet}|FleetCommand|log@${iso(at)} P10.SS1.SH1.T112 report first-mate (working): ${text}`;
  const log = (
    choice: string,
    fleet: string,
    lines: Array<[number, string]>,
  ): PageRecord => {
    const rows = [
      "text|Everything in the fleet",
      ...lines.map(([at, t]) => line(fleet, at, t)),
    ].sort();
    return {
      page: "shipslog",
      choice,
      counts: { logLines: lines.length },
      rows,
      projects: {},
      problems: [],
      text: [],
      ms: 1,
    };
  };
  const render = (
    host: string,
    sectors: Record<string, string>,
    pages: PageRecord[],
    window: { start: number; end: number } | null,
  ): MachineRender => ({
    modDir: "x",
    choices: [],
    pages,
    refused: [],
    here: { name: host, host },
    sectors,
    version: "t",
    ...(window ? { startedAt: window.start, endedAt: window.end } : {}),
  });
  const machine = (fleet: string, r: MachineRender): MachineResult => ({
    machine: canonFleet(r, "local"),
    fleet,
    ok: true,
    reason: "",
    note: "",
    render: r,
  });
  const older: Array<[number, string]> = [
    [T0 - 3_600_000, "Started."],
    [T0 - 600_000, "Tests pass."],
  ];
  // The Mac fleet's log drawn on the Mac ("local") and on the PC ("mac"); the Mac drew last and saw more lines.
  const run = (
    macLines: Array<[number, string]>,
    pcLines: Array<[number, string]>,
    windows = true,
  ) => {
    const mac = render(
      "mac-studio",
      { pc: "prince-desktop" },
      [log("local", "local", macLines)],
      windows ? { start: T0 + 60_000, end: T0 + 180_000 } : null,
    );
    const pc = render(
      "prince-desktop",
      { mac: "mac-studio" },
      [log("mac", "mac", pcLines)],
      windows ? { start: T0, end: T0 + 120_000 } : null,
    );
    return compareRun([machine("local", mac), machine("pc", pc)], null).map(
      (d) => d.text,
    );
  };

  it("reads a row's time from the log line", () => {
    expect(logStamp(line("local", T0, "x"))).toBe(T0);
    expect(logStamp("text|12 lines, newest first")).toBeNull();
    expect(logStamp("local|FleetCommand|log@not-a-time x")).toBeNull();
  });
  it("two lines written on the Mac during the run, not yet on the PC: no difference", () => {
    const fresh: Array<[number, string]> = [
      [T0 + 30_000, "Pushed the branch."],
      [T0 + 90_000, "Done."],
    ];
    expect(run([...older, ...fresh], older)).toEqual([]);
  });
  it("a line from before the run missing on the PC stays a difference", () => {
    const out = run(older, [older[0] as [number, string]]);
    expect(out.length).toBe(2);
    expect(
      out.some((t) => /logLines mac-studio 2, prince-desktop 1/.test(t)),
    ).toBe(true);
    expect(
      out.some((t) =>
        /1 row\(s\) on mac-studio missing on prince-desktop: .*Tests pass\./.test(
          t,
        ),
      ),
    ).toBe(true);
  });
  it("the clocks' skew is allowed for, no more", () => {
    // The earlier machine began at T0: a line SKEW_MS before is in flight, one a second older is not.
    const from = inFlightFrom(
      { start: T0, end: T0 + 1 },
      { start: T0 + 60_000, end: T0 + 2 },
    );
    expect(from).toBe(T0 - SKEW_MS);
    expect(logInFlight(line("local", T0 - SKEW_MS, "x"), from)).toBe(true);
    expect(logInFlight(line("local", T0 - SKEW_MS - 1000, "x"), from)).toBe(
      false,
    );
    expect(logInFlight("text|now", from)).toBe(false);
  });
  it("a machine that did not say when it drew: every row is compared", () => {
    const out = run([...older, [T0 + 30_000, "Pushed."]], older, false);
    expect(
      out.some((t) => /missing on prince-desktop: .*Pushed\./.test(t)),
    ).toBe(true);
  });
});
