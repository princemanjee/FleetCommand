// Task P10.SS1.SH1.T60: the after-landing screen check compares what the owner's pages show. On each machine the
// sidebar badge must equal the Decisions page's rows; two machines showing the same fleet must show the same
// numbers, rows and projects (each machine names its own fleet "local": the check names every fleet by its
// machine's host); nothing shown at the last good check may vanish without a recorded reason. The last good
// check is kept in the fleet home; differences exit 1 with one plain line each.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import {
  type CheckRun,
  canonFleet,
  compareRun,
  type MachineRender,
  type MachineResult,
  mergeChoices,
  parseCheckArgs,
  runScreenCheck,
} from "../src/screen-check.ts";
import type { PageRecord } from "../src/screen-check-render.ts";

const tmp = mkdtempSync(join(tmpdir(), "screen-check-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const rec = (
  page: PageRecord["page"],
  choice: string,
  o: Partial<PageRecord> = {},
): PageRecord => ({
  page,
  choice,
  counts: {},
  rows: [],
  projects: {},
  problems: [],
  text: [],
  ms: 1,
  ...o,
});
const decisions = (
  choice: string,
  n: number,
  rows: string[],
  o: Partial<PageRecord> = {},
) =>
  rec("decisions", choice, {
    counts: {
      waiting: n,
      pageRows: n,
      header: n,
      sidebarBadge: n,
      sidebarTooltip: n,
    },
    rows,
    ...o,
  });
// The PC calls itself "local" and the Mac "mac"; the Mac calls itself "local" and the PC "pc".
const pcRender = (pages: PageRecord[]): MachineRender => ({
  modDir: "x",
  choices: [],
  pages,
  refused: [],
  here: { name: "windows", host: "PRINCE-Desktop" },
  sectors: { mac: "MacStudio.local", rog: "laptop-1" },
  version: "t",
});
const macRender = (pages: PageRecord[]): MachineRender => ({
  modDir: "x",
  choices: [],
  pages,
  refused: [],
  here: { name: "macos", host: "MacStudio.local" },
  sectors: { pc: "prince-desktop", rog: "laptop-1" },
  version: "t",
});
const machine = (
  fleet: string,
  render: MachineRender | null,
  reason = "",
): MachineResult => ({
  machine: render ? canonFleet(render, "local") : fleet,
  fleet,
  ok: Boolean(render),
  reason,
  note: "",
  render,
});

describe("screen check: names", () => {
  test("each machine's own fleet and the other machines read the same everywhere", () => {
    expect(canonFleet(pcRender([]), "local")).toBe("prince-desktop");
    expect(canonFleet(pcRender([]), "mac")).toBe("macstudio");
    expect(canonFleet(macRender([]), "local")).toBe("macstudio");
    expect(canonFleet(macRender([]), "pc")).toBe("prince-desktop");
    expect(canonFleet(macRender([]), "all")).toBe("all");
  });
});

describe("screen check: the comparisons", () => {
  test("the same fleet, the same numbers on both machines: no difference", () => {
    const pc = pcRender([
      decisions("local", 2, ["local|Lantern|P9.D1", "local|Lantern|P1.T1"], {
        projects: { local: ["Lantern"] },
      }),
    ]);
    const mac = macRender([
      decisions("pc", 2, ["pc|Lantern|P9.D1", "pc|Lantern|P1.T1"], {
        projects: { pc: ["Lantern"] },
      }),
    ]);
    expect(
      compareRun([machine("local", pc), machine("mac", mac)], null),
    ).toEqual([]);
  });

  test("the sidebar badge differs from the page's rows: a difference on that machine", () => {
    const pc = pcRender([
      decisions("all", 25, [], {
        counts: {
          waiting: 2,
          pageRows: 2,
          header: 2,
          sidebarBadge: 25,
          sidebarTooltip: 25,
        },
      }),
    ]);
    const d = compareRun([machine("local", pc)], null);
    expect(d).toHaveLength(1);
    expect(d[0]?.kind).toBe("badge");
    expect(d[0]?.text).toContain("the sidebar badge says 25");
    expect(d[0]?.text).toContain("the page lists 2 rows");
  });

  test("the PC and the Mac show different numbers and rows for one fleet: each difference named", () => {
    const pc = pcRender([
      decisions("mac", 2, ["mac|Orchard|P8.D1", "mac|Orchard|P1.T1"], {
        projects: { mac: ["Orchard"] },
      }),
    ]);
    const mac = macRender([
      decisions("local", 1, ["local|Orchard|P8.D1"], {
        projects: { local: ["Orchard"] },
      }),
    ]);
    const d = compareRun([machine("local", pc), machine("mac", mac)], null).map(
      (x) => x.text,
    );
    expect(
      d.some((t) =>
        /Decisions \(fleet macstudio\): the numbers differ: waiting prince-desktop 2, macstudio 1/.test(
          t,
        ),
      ),
    ).toBe(true);
    expect(
      d.some((t) =>
        /1 row\(s\) on prince-desktop missing on macstudio: Orchard P1\.T1/.test(
          t,
        ),
      ),
    ).toBe(true);
  });

  test("a project listed twice in one fleet (overlap) is a difference", () => {
    const pc = pcRender([
      rec("tasks", "all", { projects: { local: ["wipEout", "wipEout"] } }),
    ]);
    expect(compareRun([machine("local", pc)], null).map((x) => x.text)).toEqual(
      [
        "prince-desktop, Tasks (all fleets): fleet prince-desktop lists wipEout more than once",
      ],
    );
  });

  test("what a page says it could not read is a difference", () => {
    const pc = pcRender([
      rec("decisions", "all", {
        text: ["Could not read the decisions: fc-arch: no answer"],
      }),
    ]);
    expect(compareRun([machine("local", pc)], null)[0]?.text).toBe(
      "prince-desktop, Decisions: Could not read the decisions: fc-arch: no answer",
    );
  });

  test("a machine that cannot be checked is a difference", () => {
    const d = compareRun(
      [machine("rog", null, "cannot reach prince@10.0.0.177")],
      null,
    );
    expect(d.map((x) => x.text)).toEqual([
      "rog could not be checked: cannot reach prince@10.0.0.177",
    ]);
  });

  test("a difference every fleet choice repeats is one line", () => {
    const d = mergeChoices([
      {
        kind: "page",
        machine: "m",
        page: "tasks",
        choice: "all",
        text: "m, Tasks (all fleets): x",
      },
      {
        kind: "page",
        machine: "m",
        page: "tasks",
        choice: "a",
        text: "m, Tasks (fleet a): x",
      },
    ]);
    expect(d.map((x) => x.text)).toEqual([
      "m, Tasks (2 fleet choices: all fleets, fleet a): x",
    ]);
  });
});

describe("screen check: nothing vanished without a recorded reason", () => {
  const before = (pages: PageRecord[]): CheckRun => ({
    at: "2026-12-04T00:00:00Z",
    machines: [machine("local", pcRender(pages))],
    differences: [],
  });
  test("a decision gone with no reason is a difference; answered, a task moved on, or an unread fleet are not", () => {
    const old = before([
      decisions("all", 4, [
        "local|Lantern|P9.D1",
        "local|Lantern|P9.D2",
        "local|Lantern|P1.SS1.SH1.T2",
        "mac|Orchard|P8.D1",
      ]),
    ]);
    const now = pcRender([
      decisions("all", 0, [], { closed: ["local|Lantern|P9.D2"] }),
      rec("tasks", "all", {
        rows: ["local|Lantern|P1.SS1.SH1.T2"],
        status: { "local|Lantern|P1.SS1.SH1.T2": "done" },
      }),
    ]);
    const d = compareRun(
      [machine("local", now), machine("mac", null, "not reachable")],
      old,
    );
    const gone = d.filter((x) => x.kind === "vanished").map((x) => x.text);
    expect(gone).toEqual([
      "prince-desktop, Decisions (all fleets): 1 row(s) gone since the last good check with no recorded reason: Lantern P9.D1",
    ]);
  });
  test("a project gone from the Tasks page is a difference", () => {
    const old = before([
      rec("tasks", "all", { projects: { local: ["Lantern", "Hope"] } }),
    ]);
    const now = pcRender([
      rec("tasks", "all", { projects: { local: ["Lantern"] } }),
    ]);
    expect(compareRun([machine("local", now)], old).map((x) => x.text)).toEqual(
      [
        "prince-desktop, Tasks (all fleets): project(s) of fleet prince-desktop gone since the last good check: Hope",
      ],
    );
  });
});

describe("screen check: Spend rows that age out by date (T150)", () => {
  const spend = (rows: string[]) =>
    rec("spend", "fc-rocky", { rows: rows.map((r) => `text|${r}`) });
  const run = (rows: string[]): CheckRun => ({
    at: "2026-12-18T00:00:00Z",
    machines: [machine("local", pcRender([spend(rows)]))],
    differences: [],
  });
  const gone = (now: string[], old: string[]) =>
    compareRun([machine("local", pcRender([spend(now)]))], run(old))
      .filter((x) => x.kind === "vanished")
      .map((x) => x.text);
  const noUsage = (m: string) =>
    `No usage in the logs today · ${m} not counted`;

  test("a check run across a date change passes", () => {
    expect(
      gone(
        [
          "2026-12-17 · from session logs",
          "2026-12-18 · from session logs",
          noUsage("PC"),
        ],
        [
          "2026-12-16 · from session logs",
          "2026-12-17 · from session logs",
          noUsage("Mac, PC, ROG"),
        ],
      ),
    ).toEqual([]);
  });
  test("the no-usage line gone because usage appeared today passes", () => {
    expect(
      gone(
        ["2026-12-17 · from session logs", "2026-12-18 · from session logs"],
        ["2026-12-17 · from session logs", noUsage("Mac, PC")],
      ),
    ).toEqual([]);
  });
  test("a real missing day row still fails", () => {
    const d = gone(
      ["2026-12-16 · from session logs", "2026-12-18 · from session logs"],
      [
        "2026-12-16 · from session logs",
        "2026-12-17 · from session logs",
        "2026-12-18 · from session logs",
      ],
    );
    expect(d).toHaveLength(1);
    expect(d[0]).toContain("2026-12-17 · from session logs");
  });
  test("any other missing Spend line still fails", () => {
    expect(
      gone(
        ["2026-12-18 · from session logs"],
        ["Total ~$85.92", "2026-12-18 · from session logs"],
      ),
    ).toHaveLength(1);
  });
  test("an emptied page is not an aged-out window", () => {
    expect(gone([], ["2026-12-16 · from session logs"])).toHaveLength(1);
  });
});

describe("fleetctl screen check", () => {
  const here = (r: MachineRender) => ({
    code: 0,
    stdout: JSON.stringify(r),
    stderr: "",
  });
  const sectorLs = {
    code: 0,
    stdout: JSON.stringify({
      machines: [
        { name: "mac", host: "MacStudio.local", state: "connected" },
        {
          name: "rog",
          host: "laptop-1",
          state: "unreachable",
          why: "cannot reach prince@10.0.0.177",
        },
      ],
    }),
    stderr: "",
  };
  const io = (
    pc: MachineRender,
    mac: MachineRender,
    home: string,
    lines: string[],
  ) => ({
    out: (l: string) => lines.push(l),
    err: (l: string) => lines.push(l),
    fleetHome: home,
    fleetctl: async (a: string[]) =>
      a[0] === "sector"
        ? sectorLs
        : a[0] === "--fleet" && a[1] === "mac"
          ? here(mac)
          : here(pc),
  });

  test("differences: listed, exit 1, last run kept, no last good check written", async () => {
    const home = join(tmp, "h1");
    const lines: string[] = [];
    const pc = pcRender([
      decisions("mac", 2, ["mac|Orchard|P8.D1", "mac|Orchard|P1.T1"]),
    ]);
    const mac = macRender([decisions("local", 1, ["local|Orchard|P8.D1"])]);
    const code = await runScreenCheck([], io(pc, mac, home, lines));
    expect(code).toBe(1);
    expect(lines).toContain(
      "not checked: laptop-1: cannot reach prince@10.0.0.177",
    );
    expect(
      lines.some((l) =>
        /^- Decisions \(fleet macstudio\): the numbers differ/.test(l),
      ),
    ).toBe(true);
    expect(existsSync(join(home, "screen-check", "last.json"))).toBe(true);
    expect(existsSync(join(home, "screen-check", "last-good.json"))).toBe(
      false,
    );
    expect(
      existsSync(
        join(
          home,
          "screen-check",
          "pictures",
          "prince-desktop",
          "decisions-mac.svg",
        ),
      ),
    ).toBe(true);
  });

  test("no differences: exit 0 and kept as the last good check; a later row gone is caught", async () => {
    const home = join(tmp, "h2");
    const pc = pcRender([decisions("local", 1, ["local|Lantern|P9.D1"])]);
    const mac = macRender([decisions("pc", 1, ["pc|Lantern|P9.D1"])]);
    const noRog = {
      out: () => {},
      err: () => {},
      fleetHome: home,
      fleetctl: async (a: string[]) =>
        a[0] === "sector"
          ? {
              code: 0,
              stdout: JSON.stringify({
                machines: [{ name: "mac", host: "MacStudio.local" }],
              }),
              stderr: "",
            }
          : a[1] === "mac"
            ? here(mac)
            : here(pc),
    };
    expect(await runScreenCheck([], noRog)).toBe(0);
    const good = JSON.parse(
      readFileSync(join(home, "screen-check", "last-good.json"), "utf8"),
    );
    expect(good.machines.map((m: MachineResult) => m.machine)).toEqual([
      "prince-desktop",
      "macstudio",
    ]);
    // The decision leaves both machines with no recorded reason.
    const lines: string[] = [];
    const empty = {
      ...noRog,
      out: (l: string) => lines.push(l),
      fleetctl: async (a: string[]) =>
        a[0] === "sector"
          ? noRog.fleetctl(a)
          : a[1] === "mac"
            ? here(macRender([decisions("pc", 0, [])]))
            : here(pcRender([decisions("local", 0, [])])),
    };
    expect(await runScreenCheck([], empty)).toBe(1);
    expect(
      lines.some((l) =>
        /prince-desktop, Decisions \(fleet prince-desktop\): 1 row\(s\) gone since the last good check with no recorded reason: Lantern P9\.D1/.test(
          l,
        ),
      ),
    ).toBe(true);
    // The supervisor records why: the run is kept as the last good one and the check passes.
    expect(
      await runScreenCheck(["--accept", "P9.D1 withdrawn by the owner"], empty),
    ).toBe(0);
    expect(
      JSON.parse(
        readFileSync(join(home, "screen-check", "last-good.json"), "utf8"),
      ).accepted,
    ).toBe("P9.D1 withdrawn by the owner");
  });

  test("usage: an unknown page or argument exits 2", async () => {
    expect(parseCheckArgs(["--pages", "nope"])).toEqual({
      error:
        "unknown page nope (pages: decisions, dashboard, tasks, machines, map, spacedocks, shipslog, topology, bugs, assimilations, spend)",
    });
    const lines: string[] = [];
    expect(
      await main(
        ["screen", "check", "--bogus"],
        (l) => lines.push(l),
        (l) => lines.push(l),
      ),
    ).toBe(2);
    expect(lines.join("\n")).toContain("Usage: fleetctl screen check");
  });
});
