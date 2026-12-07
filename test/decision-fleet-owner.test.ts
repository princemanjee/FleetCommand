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
    tasks: [task("P10.SS1.SH1.T1", "A PC task", "blocked")],
  },
  {
    fleet: "mac",
    name: "FleetCommand",
    slug: "mac/fleetcommand",
    path: MAC_PATH,
    tasks: [
      task("P1.SS1.SH1.T7", "Install Issue 07: Linux containers", "review"),
      task("P1.SS1.SH1.T8", "A blocked Mac task", "blocked"),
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
  test("a Mac decision on record in the shared group keeps its fleet; one with the PC's id stays apart", async () => {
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
      "mac:X.D1",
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
});
