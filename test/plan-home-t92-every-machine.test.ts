// Task P10.SS1.SH1.T92: every machine shows every registered project's one plan. On 16 Dec 2026 the plan home was set
// only on the PC, as `windows` (its own Sector name); the Mac had none, and `fleetctl plan home` failed outside a git
// repository ("not inside a git repository"), so FleetView's `screen fleet` on the Mac got no home: its plans page
// picked the Mac's own copies and its plan changes never synced to the PC. Now `plan home` answers anywhere, setting it
// sets it on every connected machine under the name they all know the home by, and `screen fleet` names the listing's
// fleet that is the home (asking the other machines when this one has none set).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPlanCommand } from "../src/plan-command.ts";
import { planHome } from "../src/plan-home.ts";
import {
  fleetWideHomeName,
  homePeers,
  runPlanHomeEverywhere,
} from "../src/plan-home-cli.ts";
import { resolvePlanHome } from "../src/screen-fleet.ts";

const base = mkdtempSync(join(tmpdir(), "fc-t92-"));
const before = process.env.FLEET_HOME;
beforeAll(() => {
  process.env.FLEET_HOME = join(base, "fh");
  mkdirSync(process.env.FLEET_HOME, { recursive: true });
});
afterAll(() => {
  if (before === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = before;
  rmSync(base, { recursive: true, force: true });
});

// The Sectors as the PC's herdr-core lists them (`machine.list`): the Mac, the ROG and a container on loopback.
const PC_SECTORS = [
  {
    name: "macstudios-mac-studio",
    host: "MacStudios-Mac-Studio.local",
    target: "macstudio@MacStudios-Mac-Studio.local",
    state: "connected",
    via: false,
    temporary: false,
  },
  {
    name: "rog",
    host: "laptop-tp0nnl4l",
    target: "prince@100.106.214.69",
    state: "connected",
    via: false,
    temporary: false,
  },
  {
    name: "fc-ubuntu",
    host: "fc-ubuntu",
    target: "ssh://fleet@127.0.0.1:2221",
    state: "connected",
    via: false,
    temporary: false,
  },
  {
    name: "old-box",
    host: "old-box",
    target: "me@old-box",
    state: "disconnected",
    via: false,
    temporary: false,
  },
];

describe("the name every machine knows the home by", () => {
  test("this machine as the home is its host name, not its own Sector name", () => {
    expect(
      fleetWideHomeName(
        "windows",
        { sector: "windows", host: "PRINCE-Desktop" },
        PC_SECTORS,
      ),
    ).toBe("prince-desktop");
  });
  test("another machine is the Sector name this machine knows it by, matched by name or host", () => {
    const here = { sector: "windows", host: "PRINCE-Desktop" };
    expect(fleetWideHomeName("macstudios-mac-studio", here, PC_SECTORS)).toBe(
      "macstudios-mac-studio",
    );
    expect(fleetWideHomeName("laptop-tp0nnl4l", here, PC_SECTORS)).toBe("rog");
  });
  test("the home is spread to connected peers only, never to a container on loopback", () => {
    expect(homePeers(PC_SECTORS).map((m) => m.name)).toEqual([
      "macstudios-mac-studio",
      "rog",
    ]);
  });
});

describe("fleetctl plan home", () => {
  const notARepo = join(base, "not-a-repo");
  mkdirSync(notARepo, { recursive: true });
  const run = async (
    args: string[],
    spread?: (v?: string) => Promise<string[]>,
  ) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runPlanCommand("plan", args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      cwd: notARepo,
      ...(spread === undefined ? {} : { planHomeSpread: spread }),
    });
    return { code, out, err };
  };

  test("answers outside any git repository (FleetView runs it from anywhere)", async () => {
    const r = await run(["home", "--json"]);
    expect(r.err.join("\n")).not.toContain("not inside a git repository");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out[0] as string)).toMatchObject({ home: null });
  });

  test("setting it here sets it on every other machine; --here sets this machine only", async () => {
    const told: (string | undefined)[] = [];
    const spread = async (v?: string) => {
      told.push(v);
      return [`macstudios-mac-studio: plan home ${v}`];
    };
    const set = await run(["home", "windows"], spread);
    expect(set.code).toBe(0);
    expect(planHome()).toBe("windows");
    expect(told).toEqual(["windows"]);
    expect(set.out.join("\n")).toContain(
      "macstudios-mac-studio: plan home windows",
    );

    const here = await run(["home", "prince-desktop", "--here"], spread);
    expect(here.code).toBe(0);
    expect(planHome()).toBe("prince-desktop");
    expect(told).toEqual(["windows"]);

    const shown = await run(["home"], spread);
    expect(shown.code).toBe(0);
    expect(told).toEqual(["windows"]);

    const cleared = await run(["home", "--clear"], spread);
    expect(cleared.code).toBe(0);
    expect(planHome()).toBeUndefined();
    expect(told).toEqual(["windows", undefined]);
  });

  // Task P32.SS1.SH2.T12: with no spread of the test's own, the other machines are real ones.
  test("a throwaway fleet home sets itself only, and says why", async () => {
    const { readRoster } = await import("../src/fleet-roster.ts");
    const fh = join(base, "throwaway");
    const lines: string[] = [];
    const code = await runPlanHomeEverywhere(
      ["windows"],
      { clear: false, json: false, here: false },
      {
        out: (l) => lines.push(l),
        err: (l) => lines.push(l),
        fleetHome: fh,
        env: {},
      },
    );
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain(
      "not set on other machines: this is a throwaway fleet home",
    );
    expect(planHome({ fleetHome: fh })).toBe("windows");
    expect(readRoster(fh).plan_home).toBeUndefined();
  });

  test("a machine that cannot be told says so, and the setting here still stands", async () => {
    const lines: string[] = [];
    const code = await runPlanHomeEverywhere(
      ["windows"],
      { clear: false, json: false, here: false },
      {
        out: (l) => lines.push(l),
        err: (l) => lines.push(l),
        fleetHome: join(base, "fh2"),
        spread: async () => [
          "rog: not set (Usage: fleetctl plan import <file> [--replace]; an older fleetctl there: run fleetctl sync)",
        ],
      },
    );
    expect(code).toBe(0);
    expect(planHome({ fleetHome: join(base, "fh2") })).toBe("windows");
    expect(lines.join("\n")).toContain("rog: not set");
  });
});

describe("screen fleet names the fleet that is the plan home", () => {
  const MAC_SECTORS = [
    { name: "prince-desktop", host: "PRINCE-Desktop" },
    { name: "rog", host: "laptop-tp0nnl4l" },
    { name: "fc-ubuntu", host: "fc-ubuntu" },
  ];
  test("on the home itself the home is this fleet", () => {
    expect(
      resolvePlanHome(
        {
          home: "windows",
          here: true,
          sector: "windows",
          host: "PRINCE-Desktop",
        },
        [],
        PC_SECTORS,
      ),
    ).toMatchObject({ home: "windows", here: true, fleet: "local" });
  });
  test("on the Mac the PC's host name finds the PC's fleet", () => {
    expect(
      resolvePlanHome(
        {
          home: "prince-desktop",
          here: false,
          sector: "macos",
          host: "MacStudios-Mac-Studio.local",
        },
        [],
        MAC_SECTORS,
      ),
    ).toMatchObject({ here: false, fleet: "prince-desktop" });
  });
  test("a machine with no home set learns it from the machine that is the home", () => {
    const r = resolvePlanHome(
      {
        home: null,
        here: true,
        sector: "macos",
        host: "MacStudios-Mac-Studio.local",
      },
      [
        { fleet: "fc-ubuntu", answer: { home: null, here: true } },
        { fleet: "rog", answer: null },
        { fleet: "prince-desktop", answer: { home: "windows", here: true } },
      ],
      MAC_SECTORS,
    );
    expect(r).toMatchObject({
      home: "windows",
      here: false,
      fleet: "prince-desktop",
      from: "prince-desktop",
    });
  });
  test("a peer that names this machine as the home makes this the home", () => {
    const r = resolvePlanHome(
      { home: null, here: true, sector: "windows", host: "PRINCE-Desktop" },
      [
        {
          fleet: "macstudios-mac-studio",
          answer: { home: "prince-desktop", here: false },
        },
      ],
      PC_SECTORS,
    );
    expect(r).toMatchObject({ here: true, fleet: "local" });
  });
  test("no home anywhere: this machine's answer as it is", () => {
    const mine = { home: null, here: true, sector: "macos" };
    expect(resolvePlanHome(mine, [], MAC_SECTORS)).toEqual(mine);
  });
});

describe("a new machine gets the plan home from the fleet's shared list", () => {
  const member = (
    id: string,
    reach: Record<string, { target: string; via?: boolean }>,
  ) => ({
    id,
    name: id,
    removed: false,
    changed_ms: 1,
    changed_by: "x",
    reach: Object.fromEntries(
      Object.entries(reach).map(([k, r]) => [k, { ...r, at_ms: 1 }]),
    ),
  });
  const roster = (
    members: ReturnType<typeof member>[],
    name = "prince-desktop",
  ) => ({
    schema_version: 1 as const,
    members,
    plan_home: { name, changed_ms: 5, changed_by: "windows" },
  });

  test("the newer plan home wins a merge, whichever order, and survives a read", async () => {
    const { mergeRosters, parseRoster } = await import(
      "../src/fleet-roster.ts"
    );
    const a = {
      ...roster([]),
      plan_home: { name: "old", changed_ms: 1, changed_by: "macos" },
    };
    const b = roster([]);
    expect(mergeRosters(a, b).plan_home?.name).toBe("prince-desktop");
    expect(mergeRosters(b, a).plan_home?.name).toBe("prince-desktop");
    expect(parseRoster(JSON.parse(JSON.stringify(b))).plan_home).toEqual(
      b.plan_home,
    );
  });

  test("a real machine with none takes it; a set one, a container and an unreached machine do not", async () => {
    const { adoptPlanHome } = await import("../src/fleet-roster.ts");
    const fh = join(base, "adopt");
    mkdirSync(fh, { recursive: true });
    // The ROG, reached by the PC over the network.
    const rog = roster([
      member("rog-id", { "pc-id": { target: "prince@100.106.214.69" } }),
    ]);
    expect(adoptPlanHome(rog, "rog-id", fh)).toBe("prince-desktop");
    expect(planHome({ fleetHome: fh })).toBe("prince-desktop");
    // Already set: left alone.
    expect(
      adoptPlanHome(
        {
          ...rog,
          plan_home: { name: "other", changed_ms: 9, changed_by: "x" },
        },
        "rog-id",
        fh,
      ),
    ).toBeUndefined();
    expect(planHome({ fleetHome: fh })).toBe("prince-desktop");
    // A test container, reached only on the Mac's loopback or through a via command.
    const box = join(base, "box");
    mkdirSync(box, { recursive: true });
    const boxRoster = roster([
      member("box-id", {
        "mac-id": { target: "ssh://fleet@127.0.0.1:2221" },
        "pc-id": { target: "sh relay", via: true },
      }),
    ]);
    expect(adoptPlanHome(boxRoster, "box-id", box)).toBeUndefined();
    expect(planHome({ fleetHome: box })).toBeUndefined();
    // A machine nobody reaches yet, and a cleared home.
    expect(
      adoptPlanHome(roster([member("new-id", {})]), "new-id", box),
    ).toBeUndefined();
    expect(
      adoptPlanHome(
        roster([member("rog-id", { "pc-id": { target: "p@h" } })], ""),
        "rog-id",
        box,
      ),
    ).toBeUndefined();
  });

  test("setting the home here records it in the shared list under the name every machine knows", async () => {
    const { readRoster } = await import("../src/fleet-roster.ts");
    const fh = join(base, "record");
    mkdirSync(fh, { recursive: true });
    const code = await runPlanHomeEverywhere(
      ["windows"],
      { clear: false, json: false, here: false },
      { out: () => {}, err: () => {}, fleetHome: fh, spread: async () => [] },
    );
    expect(code).toBe(0);
    const name = readRoster(fh).plan_home?.name;
    // On the test machine "windows" is not its own name, so it is kept as given; on the PC it is the host name.
    expect(typeof name).toBe("string");
    expect(name).not.toBe("");
  });
});
