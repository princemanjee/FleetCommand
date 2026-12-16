// Bug B28 (task P10.SS1.SH1.T33 on the PC, P2.SS1.SH1.T17 on the Mac): on the PC, a Mac task's decision could
// not be recorded ("not a folder: /Users/macstudio/..."). This PC's FleetCommand and the Mac's are one group on
// the Decisions page (both are `sd:fleetcommand`), and the group took the fleet of whichever came first, so the
// Mac task's hold and answer ran on the PC with the Mac's path. Each task and decision now keeps the fleet that
// owns it, and its answer goes there: `fleetctl --fleet mac ...`.
import { beforeEach, describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, setExecHandler } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const mod: Mod = await import(
  pathToFileURL(
    joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
  ).href
);
// biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
const G = (globalThis as any).__fvDec3;

const PC_PATH = "C:\\Users\\owner\\Documents\\GitHub\\FleetCommand";
const MAC_PATH = "/Users/macstudio/Documents/GitHub/FleetCommand";
const task = (id: string, title: string, status: string) => ({
  id,
  level: "task",
  parent: "P1.SS1.SH1",
  title,
  status,
  desc: `${title}.`,
  ...(status === "blocked" ? { blocked_reason: "waits on the owner" } : {}),
});
// The PC's own FleetCommand is listed first, so it makes the shared group.
const projects = [
  {
    fleet: "local",
    name: "FleetCommand",
    slug: "fleetcommand",
    path: PC_PATH,
    tasks: [task("P10.SS1.SH1.T1", "Release a PC task", "blocked")],
  },
  {
    fleet: "mac",
    name: "FleetCommand",
    slug: "mac/fleetcommand",
    path: MAC_PATH,
    tasks: [
      task("P1.SS1.SH1.T7", "Release Issue 07: Linux containers", "blocked"),
      task("P1.SS1.SH1.T8", "Release a blocked Mac task", "blocked"),
    ],
  },
];

let calls: string[][] = [];
beforeEach(() => {
  resetSharedStore();
  calls = [];
  G.raw = [];
  G.sug = {};
  setExecHandler(async (_c, args = []) => {
    calls.push([...args]);
    const a = args[0] === "--fleet" ? args.slice(2) : args;
    // The PC has no Mac folder: a Mac path run on this machine fails as it did in the bug.
    const root = a[a.indexOf("--root") + 1];
    if (args[0] !== "--fleet" && root === MAC_PATH)
      return { code: 1, stdout: "", stderr: `not a folder: ${MAC_PATH}` };
    // The check after an answer: nothing left open (an unreadable answer is "not confirmed", task P10.SS1.SH1.T75).
    if (a[0] === "hold" && a[1] === "list")
      return { code: 0, stdout: "[]", stderr: "" };
    if (a[0] === "hold" && a[1] === "suggest")
      return { code: 0, stdout: "null", stderr: "" };
    if (a[0] === "hold")
      return { code: 0, stdout: `held ${a[1]}.D1: recorded\n`, stderr: "" };
    if (a[0] === "answer") return { code: 0, stdout: "answered\n", stderr: "" };
    if (a[0] === "fleet" && a[1] === "ls")
      return {
        code: 0,
        stdout: JSON.stringify({ fleets: [{ name: "local", local: true }] }),
        stderr: "",
      };
    return { code: 0, stdout: "{}", stderr: "" };
  });
});

const groupOf = () => {
  const gs = mod.build(projects);
  expect(gs).toHaveLength(1);
  expect(gs[0].fleet).toBe("local");
  return gs[0];
};
const recorded = () =>
  calls.filter((c) => {
    const a = c[0] === "--fleet" ? c.slice(2) : c;
    return (
      (a[0] === "hold" && a[1] !== "suggest" && a[1] !== "list") ||
      a[0] === "answer"
    );
  });

describe("bug B28: a Mac decision on the PC is recorded on the Mac", () => {
  test("a blocked Mac task is held and answered with --fleet mac", async () => {
    const g = groupOf();
    const it = g.plan.find((x: Mod) => x.x.id === "P1.SS1.SH1.T7");
    const d = mod.planDecision(g, it, null);
    expect(d.fleet).toBe("mac");
    expect(d.path).toBe(MAC_PATH);
    const err = await mod.saveDecision(d, d.options[0].text, "");
    expect(err).toBeNull();
    const done = recorded();
    expect(done.map((c) => c.slice(0, 3))).toEqual([
      ["--fleet", "mac", "hold"],
      ["--fleet", "mac", "answer"],
    ]);
    for (const c of done) expect(c).toContain(MAC_PATH);
  });

  test("a blocked Mac task from the plan goes to the Mac; the PC's own stays local", async () => {
    const g = groupOf();
    const mac = mod.planDecision(
      g,
      g.plan.find((x: Mod) => x.x.id === "P1.SS1.SH1.T8"),
      null,
    );
    const pc = mod.planDecision(
      g,
      g.plan.find((x: Mod) => x.x.id === "P10.SS1.SH1.T1"),
      null,
    );
    expect(mac.fleet).toBe("mac");
    expect(pc.fleet).toBe("local");
    expect(await mod.saveDecision(mac, "", "Unblock it")).toBeNull();
    expect(await mod.saveDecision(pc, "", "Go on")).toBeNull();
    expect(recorded().map((c) => c.slice(0, 3))).toEqual([
      ["--fleet", "mac", "hold"],
      ["--fleet", "mac", "answer"],
      ["hold", "P10.SS1.SH1.T1", "--root"],
      ["answer", "P10.SS1.SH1.T1.D1", "--root"],
    ]);
  });

  // Task P8.SS1.SH1.T84: decisions travel in git, so the same decision (same id, task and question) on both
  // machines is one row, answered on this machine; a decision only the Mac has keeps the Mac's fleet.
  test("a Mac decision on record in the shared group keeps its fleet; the same decision on both is one row, local", async () => {
    const hold = (id: string) => ({
      id,
      prompt: `Question ${id}`,
      options: ["Unblock it", "Not now"],
      reasons: "because",
      state: "open",
    });
    G.raw = mod.bearingsToRaw({
      decisions: [
        { spacedock: "FleetCommand", path: PC_PATH, holds: [hold("X.D1")] },
        {
          fleet: "mac",
          spacedock: "FleetCommand",
          path: MAC_PATH,
          holds: [hold("X.D1"), hold("Y.D2")],
        },
      ],
      answered: [],
    });
    const g = groupOf();
    expect(g.items.map((m: Mod) => `${m.fleet}:${m.key}`).sort()).toEqual([
      "local:X.D1",
      "mac:Y.D2",
    ]);
    const m = g.items.find((x: Mod) => x.key === "Y.D2");
    const d = mod.rowDecision(g, m);
    expect(d.fleet).toBe("mac");
    expect(await mod.saveDecision(d, "Unblock it", "")).toBeNull();
    const [ans] = recorded();
    expect(ans).toBeDefined();
    expect(ans?.slice(0, 4)).toEqual(["--fleet", "mac", "answer", "Y.D2"]);
    expect(ans).toContain(MAC_PATH);
  });

  // The supervisor's second sighting: on the Mac itself, `not a folder: /Users/macstudio/Documents/GitHub/wipEout`.
  // The PC's wipEout reached the shared group first (a PC decision on record is read before the plans), so the
  // Mac's own task went `--fleet pc ... --root /Users/macstudio/...`, a folder the PC does not have.
  test("on the Mac: its own task stays local when the PC's copy made the group", async () => {
    const WIP_MAC = "/Users/macstudio/Documents/GitHub/wipEout";
    const WIP_PC = "C:\\Users\\owner\\Documents\\GitHub\\wipEout";
    G.raw = mod.bearingsToRaw({
      decisions: [
        {
          fleet: "pc",
          spacedock: "wipEout",
          path: WIP_PC,
          holds: [
            {
              id: "Q.D1",
              prompt: "A PC question",
              options: ["Yes", "No"],
              reasons: "because",
              state: "open",
            },
          ],
        },
      ],
      answered: [],
    });
    const wip = [
      {
        fleet: "local",
        name: "wipEout",
        slug: "wipeout",
        path: WIP_MAC,
        tasks: [task("P3.SS1.SH1.T4", "Release a Mac wipEout task", "blocked")],
      },
      {
        fleet: "pc",
        name: "wipEout",
        slug: "pc/wipeout",
        path: WIP_PC,
        tasks: [],
      },
    ];
    const gs = mod.build(wip);
    expect(gs).toHaveLength(1);
    expect(gs[0].fleet).toBe("pc");
    const d = mod.planDecision(gs[0], gs[0].plan[0], null);
    expect(d.fleet).toBe("local");
    expect(d.path).toBe(WIP_MAC);
    // This test's stand-in fails a Mac path sent to this machine, as the PC did; here it is this machine's own.
    calls = [];
    setExecHandler(async (_c, args = []) => {
      calls.push([...args]);
      const a = args[0] === "--fleet" ? args.slice(2) : args;
      if (args[0] === "--fleet" && a.includes(WIP_MAC))
        return { code: 1, stdout: "", stderr: `not a folder: ${WIP_MAC}` };
      if (a[0] === "hold" && a[1] === "list")
        return { code: 0, stdout: "[]", stderr: "" };
      if (a[0] === "hold")
        return { code: 0, stdout: `held ${a[1]}.D1: recorded\n`, stderr: "" };
      return { code: 0, stdout: "answered\n", stderr: "" };
    });
    expect(await mod.saveDecision(d, "", "Unblock it")).toBeNull();
    expect(recorded().map((c) => c.slice(0, 2))).toEqual([
      ["hold", "P3.SS1.SH1.T4"],
      ["answer", "P3.SS1.SH1.T4.D1"],
    ]);
  });

  // The supervisor's third sighting, on the Mac: answering the PC Task P10.SS1.SH1.T30 showed
  // `not a folder: W:\\Code\\Github\\FleetCommand`. The Mac's own FleetCommand made the shared group, so the PC
  // Task's hold and answer ran on the Mac with the PC's path. It now goes `--fleet pc`.
  test("on the Mac: a blocked PC Task is held and answered with --fleet pc", async () => {
    const PC_W = "W:\\Code\\Github\\FleetCommand";
    const onMac = [
      {
        fleet: "local",
        name: "FleetCommand",
        slug: "fleetcommand",
        path: MAC_PATH,
        tasks: [task("P2.SS1.SH1.T17", "Release a Mac task", "blocked")],
      },
      {
        fleet: "pc",
        name: "FleetCommand",
        slug: "pc/fleetcommand",
        path: PC_W,
        tasks: [
          task("P10.SS1.SH1.T30", "Release the B25 fix", "blocked"),
          task("P10.SS1.SH1.T31", "Release a blocked PC task", "blocked"),
        ],
      },
    ];
    // On the Mac a PC path does not exist: run here, it fails as it did on the owner's screen.
    setExecHandler(async (_c, args = []) => {
      calls.push([...args]);
      const a = args[0] === "--fleet" ? args.slice(2) : args;
      if (args[0] !== "--fleet" && a.includes(PC_W))
        return { code: 1, stdout: "", stderr: `not a folder: ${PC_W}` };
      if (a[0] === "hold" && a[1] === "list")
        return { code: 0, stdout: "[]", stderr: "" };
      if (a[0] === "hold")
        return { code: 0, stdout: `held ${a[1]}.D1: recorded\n`, stderr: "" };
      return { code: 0, stdout: "answered\n", stderr: "" };
    });
    const gs = mod.build(onMac);
    expect(gs).toHaveLength(1);
    expect(gs[0].fleet).toBe("local");
    const review = mod.planDecision(
      gs[0],
      gs[0].plan.find((x: Mod) => x.x.id === "P10.SS1.SH1.T30"),
      null,
    );
    const blocked = mod.planDecision(
      gs[0],
      gs[0].plan.find((x: Mod) => x.x.id === "P10.SS1.SH1.T31"),
      null,
    );
    expect([review.fleet, review.path]).toEqual(["pc", PC_W]);
    expect([blocked.fleet, blocked.path]).toEqual(["pc", PC_W]);
    expect(
      await mod.saveDecision(review, review.options[0].text, ""),
    ).toBeNull();
    expect(await mod.saveDecision(blocked, "", "Unblock it")).toBeNull();
    const done = recorded();
    expect(done.map((c) => c.slice(0, 4))).toEqual([
      ["--fleet", "pc", "hold", "P10.SS1.SH1.T30"],
      ["--fleet", "pc", "answer", "P10.SS1.SH1.T30.D1"],
      ["--fleet", "pc", "hold", "P10.SS1.SH1.T31"],
      ["--fleet", "pc", "answer", "P10.SS1.SH1.T31.D1"],
    ]);
    for (const c of done) expect(c).toContain(PC_W);
  });
});
