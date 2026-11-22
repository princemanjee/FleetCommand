// Plan task 166: after a write (Commission) the next read of the spacedock list is a new answer, also while
// the other spacedocks' snapshots are wanted (the combined refresh). In the owner's window the new spacedock
// came into the list only minutes later, and the form never opened it.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  resetReadTextFileHandler,
  setExecHandler,
  setHomes,
  setReadTextFileHandler,
} from "./herdr-mod-mock.ts";

const docks = ["alpha", "beta"];
let base = "";
let home = "";
const snap = {
  plan: { tasks: [] },
  show: {},
  agents: [],
  ships: [],
  berths: [],
  holds: [],
  health: {},
  reservations: [],
};
function fake(_cmd: string, args: string[] = []) {
  const w = args.map(String);
  if (w[0] === "screen" && w[1] === "fleet") {
    const out: Record<string, unknown> = {
      fleets: {
        fleets: [
          { name: "local", local: true, version: "1", compatible: true },
        ],
        unreachable: [],
      },
      groups: [
        {
          fleet: "local",
          ok: true,
          err: "",
          spacedocks: docks.map((n) => ({
            name: n,
            path: join(home, "repos", n),
          })),
          agents: [],
          bearings: { groups: [] },
        },
      ],
      sectors: { machines: [] },
      here: { name: "this-pc", host: "this-pc", os: "Windows" },
      home: { home },
      supervisor: { updated: "", status: {}, actions: [] },
      secrets: [],
    };
    if (w.includes("--snapshots"))
      out.snapshots = {
        local: Object.fromEntries(docks.map((n) => [n, snap])),
      };
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify(out),
      stderr: "",
    });
  }
  if (w[0] === "commission") {
    docks.push("gamma");
    return Promise.resolve({
      code: 0,
      stdout: "registered spacedock in fleet home registry",
      stderr: "",
    });
  }
  return Promise.resolve({ code: 1, stdout: "", stderr: "not in this test" });
}

describe("Spacedock list after a write (t166)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  let lib: any;
  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "fv-t166-fresh-"));
    home = join(base, "fleet-home");
    mkdirSync(join(home, "screen", "projects"), { recursive: true });
    mkdirSync(join(base, "app", "mods", "fleet-view", ".gen"), {
      recursive: true,
    });
    setHomes({ home: base, appHome: join(base, "app") });
    setReadTextFileHandler(async () => null);
    setExecHandler(fake, { raw: true });
    lib = await import(
      pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", "lib.js"))
        .href
    );
  });
  afterAll(() => {
    setHomes({ home: null, appHome: null });
    resetReadTextFileHandler();
    rmSync(base, { recursive: true, force: true });
  });

  it("lists the new spacedock on the first read after the write, while the others' snapshots are wanted", async () => {
    lib.resetStore();
    const first = await lib.listProjects();
    expect(first.map((p: { name: string }) => p.name)).toEqual([
      "alpha",
      "beta",
    ]);
    await lib.spacedockData(first[0]); // not on screen: the others' snapshots are wanted from now on
    const r = await lib.fleetctlFor("local", [
      "commission",
      join(home, "repos", "gamma"),
    ]);
    expect(r.ok).toBe(true);
    const after = await lib.listProjects();
    expect(after.map((p: { name: string }) => p.name)).toContain("gamma");
  });
});
