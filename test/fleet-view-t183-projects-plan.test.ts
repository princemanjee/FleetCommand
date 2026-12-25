// Task P10.SS1.SH1.T183: the Projects page counts each project's Tasks from its plan home's plan file, read over
// herdr-core, within seconds, whatever fleetctl's fleet listing does; draws what it saved last at once, marked "as of";
// and a machine that cannot be reached shows "offline" on its row and is asked nothing. The owner, 20 Dec 03:54: "the
// proijects pagee hjas never worked...".
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

setDefaultTimeout(120_000);

// biome-ignore lint/suspicious/noExplicitAny: JSON from the child program and the plain-JS mod
type Any = any;
async function run(mode: string): Promise<Any> {
  const p = Bun.spawn(
    [process.execPath, join(import.meta.dir, "t183-projects-plan-child.ts")],
    {
      stdout: "pipe",
      stderr: "pipe",
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, MODE: mode },
    },
  );
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  expect(code, err).toBe(0);
  return JSON.parse(out);
}
const textOf = (d: Any) => (d.text as string[]).join("\n");
// One card's text: from its name to the next card's name.
const cardOf = (d: Any, name: string, names: string[]) => {
  const t = d.text as string[];
  const at = t.indexOf(name);
  const end = t.findIndex((x, i) => i > at && names.includes(x));
  return t.slice(at, end < 0 ? undefined : end).join("\n");
};
const NAMES = ["Lantern", "Orchard", "Beacon", "Harbor", "Lighthouse", "Quay"];

describe("the Projects page reads each plan file (P10.SS1.SH1.T183)", () => {
  test("every project's done/total from its plan home's plan file, with the fleet listing never answering", async () => {
    const r = await run("fresh");
    // Counted at all (-1 when it never was): the listing never answers, so nothing waited for it.
    expect(r.countedAfterMs).toBeGreaterThanOrEqual(0);
    // The plan home's counts win over this machine's older copies (0 of 1).
    expect(cardOf(r.last, "Lantern", NAMES)).toContain("3 of 4 done · 75%");
    expect(cardOf(r.last, "Orchard", NAMES)).toContain("7 of 10 done · 70%");
    expect(cardOf(r.last, "Beacon", NAMES)).toContain("0 of 2 done · 0%");
    // A project only this machine holds: its own copy. One only the plan home holds: the home's registry names it.
    expect(cardOf(r.last, "Harbor", NAMES)).toContain("5 of 5 done · 100%");
    expect(cardOf(r.last, "Lighthouse", NAMES)).toContain("1 of 3 done · 33%");
    // One only another real machine holds: that machine's registry names it, its plan file read there.
    expect(cardOf(r.last, "Quay", NAMES)).toContain("2 of 6 done · 33%");
    expect(r.calls).toContain("--fleet mac2 spacedock ls --json");
    // A test container's registry is never asked; nor an offline machine's.
    expect(
      r.calls.filter((c: string) => /--fleet (box-ubuntu|rog)/.test(c)),
    ).toEqual([]);
    // One card per project.
    for (const n of NAMES)
      expect((r.last.text as string[]).filter((x) => x === n).length).toBe(1);
    expect(textOf(r.last)).not.toContain("Reading its plan");
    expect(textOf(r.last)).not.toContain("0 of 0 done");
    // The plans came from the plan files over herdr-core, the home's with --on.
    expect(r.hcCalls).toContain(
      "file read --on pc W:/Code/Github/Lantern/.fleet/ledger/plan.json",
    );
    // Each machine's reports, asked without waiting on the screens' queue.
    expect(r.calls).toContain("--fleet pc status --json");
    expect(r.calls).toContain("status --json");
    // Saved for the next start.
    expect(
      r.saved.rows
        .map((x: Any) => `${x.name} ${x.progress.done}/${x.progress.total}`)
        .sort(),
    ).toEqual([
      "Beacon 0/2",
      "Harbor 5/5",
      "Lantern 3/4",
      "Lighthouse 1/3",
      "Orchard 7/10",
      "Quay 2/6",
    ]);
    // A redraw works nothing out. The shortest of five is its own cost (test/least-time.ts).
    expect(r.redraws.map((d: Any) => d.computes)).toEqual([0, 0, 0, 0, 0]);
    expect(Math.min(...r.redraws.map((d: Any) => d.ms))).toBeLessThan(50);
  });

  test("a restart draws the saved cards in its first frame, marked as of, while the plan files have not answered", async () => {
    const r = await run("saved");
    expect(r.first.computes).toBe(0);
    const first = textOf(r.first);
    expect(first).toContain("Lantern");
    expect(first).toContain("3 of 4 done · 75%");
    expect(first).toContain("7 of 10 done · 70%");
    expect(first).toMatch(/as of /);
    expect(r.first.ids).toEqual(expect.arrayContaining(["mp-pj-list"]));
    // A project nothing was saved for says it is being read, never "0 of 0 done" or "Idle".
    const beacon = cardOf(r.last, "Beacon", NAMES);
    expect(beacon).toContain("Reading its plan file…");
    expect(beacon).toContain("counting…");
    expect(beacon).not.toContain("0 of 0 done");
  });

  test("a fleet home in the FleetCommand repository (the PC's) is found with no fleetctl call: the plan home and every project", async () => {
    const r = await run("repohome");
    expect(r.countedAfterMs).toBeGreaterThanOrEqual(0);
    expect(cardOf(r.last, "Lantern", NAMES)).toContain("3 of 4 done · 75%");
    expect(cardOf(r.last, "Harbor", NAMES)).toContain("5 of 5 done · 100%");
    expect(cardOf(r.last, "Lighthouse", NAMES)).toContain("1 of 3 done · 33%");
    expect(r.calls).toContain("--fleet pc spacedock ls --json");
  });

  test("an offline machine shows offline on its row and is asked nothing; a test container folds under the card", async () => {
    const r = await run("offline");
    expect(r.countedAfterMs).toBeGreaterThanOrEqual(0);
    const lantern = cardOf(r.last, "Lantern", NAMES);
    expect(lantern).toContain("3 of 4 done · 75%");
    expect(lantern).toMatch(/rog\noffline/);
    expect(lantern).toContain("Test containers: box-ubuntu");
    expect(r.calls.filter((c: string) => c.includes("--fleet rog"))).toEqual(
      [],
    );
    expect(
      r.calls.filter((c: string) => c.includes("--fleet box-ubuntu")),
    ).toEqual([]);
    expect(r.hcCalls.filter((c: string) => c.includes("--on rog"))).toEqual([]);
  });
});

describe("projectsplan.js (P10.SS1.SH1.T183)", async () => {
  const pp: Any = await import(
    pathToFileURL(
      join(import.meta.dir, "..", "mods", "fleet-view", "projectsplan.js"),
    ).href
  );

  test("a plan file's items: { items } or a bare list, a BOM read past, anything else null", () => {
    expect(pp.planItemsOf('{"items":[{"id":"T1"},null,3]}')).toEqual([
      { id: "T1" },
    ]);
    expect(pp.planItemsOf('\uFEFF[{"id":"T1"}]')).toEqual([{ id: "T1" }]);
    expect(pp.planItemsOf("{")).toBeNull();
    expect(pp.planItemsOf('{"title":"x"}')).toBeNull();
    expect(pp.planItemsOf("")).toBeNull();
  });

  test("machine states: unreachable is offline; a loopback machine is a test container", () => {
    const m = pp.machineStates({
      machines: [
        { name: "pc", state: "connected", target: "princ@10.0.0.12" },
        {
          name: "rog",
          state: "unreachable",
          target: "p@100.1.1.1",
          why: "timed out",
        },
        {
          name: "box",
          state: "connected",
          target: "ssh://fleet@127.0.0.1:2221",
        },
      ],
    });
    expect(m.get("pc")).toEqual({ reach: "online", hosted: false, why: "" });
    expect(m.get("rog")).toEqual({
      reach: "offline",
      hosted: false,
      why: "timed out",
    });
    expect(m.get("box").hosted).toBe(true);
  });

  test("the plan home: the listing's name wins; a name herdr-core does not list is this machine", () => {
    const m = new Map([["pc", {}]]);
    expect(pp.homeFleet("pc", m)).toBe("pc");
    expect(pp.homeFleet("pc", new Map())).toBe("local");
    expect(pp.homeFleet(undefined, m)).toBeNull();
    expect(pp.homeFleet("pc", m, "local")).toBe("local");
  });

  test("copies merged from every source, each fleet and folder once, the listing's slug kept", () => {
    const out = pp.mergeCopies({
      listed: [{ name: "A", fleet: "local", path: "/x/A", slug: "local:A" }],
      homeList: [
        { name: "A", path: "W:\\A" },
        { name: "B", path: "W:\\B" },
      ],
      home: "pc",
      localList: [{ name: "A", path: "/x/A/" }],
      saved: [
        { name: "C", fleet: "rog", path: "C:/C" },
        { name: "B", fleet: "pc", path: "W:/B" },
      ],
    });
    expect(out).toEqual([
      { name: "A", fleet: "local", path: "/x/A", slug: "local:A" },
      { name: "A", fleet: "pc", path: "W:\\A" },
      { name: "B", fleet: "pc", path: "W:\\B" },
      { name: "C", fleet: "rog", path: "C:/C" },
    ]);
  });

  test("plan sources: the home's copy first, then this machine's; no container, no offline machine", () => {
    const copies = [
      { name: "A", fleet: "rog", path: "C:/A" },
      { name: "A", fleet: "local", path: "/x/A" },
      { name: "A", fleet: "box", path: "/b/A", hosted: true },
      { name: "A", fleet: "pc", path: "W:/A" },
      { name: "A", fleet: "mac2", path: "/m/A" },
    ];
    const got = pp.planSources(copies, "pc", {
      reachOf: (f: string) => (f === "rog" ? "offline" : "online"),
    });
    expect(got.map((c: Any) => c.fleet)).toEqual(["pc", "local", "mac2"]);
  });

  test("a saved page read back: every card marked as of; long lists cut but counted", () => {
    const r = {
      key: "pc:W:/A",
      name: "A",
      state: "working",
      progress: { done: 1, total: 2, pct: 50 },
      working: Array.from({ length: 20 }, (_, i) => ({
        id: `T${i}`,
        title: `T${i}`,
      })),
      other: [],
      admiral: [],
    };
    const s = pp.savedPage(
      [r],
      [{ name: "A", fleet: "pc", path: "W:/A" }],
      "pc",
      new Date("2026-12-20T10:00:00Z"),
      "mac",
    );
    const back = pp.readSavedPage(JSON.parse(JSON.stringify(s)));
    expect(back.here).toBe("mac");
    expect(back.rows[0].asOf).toBe("2026-12-20T10:00:00.000Z");
    expect(back.rows[0].working.length).toBe(pp.SAVED_LIST_MAX);
    expect(back.rows[0].counts.working).toBe(20);
    expect(back.copies).toEqual([{ name: "A", fleet: "pc", path: "W:/A" }]);
    expect(pp.readSavedPage({ v: 2 })).toBeNull();
    expect(pp.readSavedPage(null)).toBeNull();
  });
});
