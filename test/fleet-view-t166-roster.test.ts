// Plan task 166: after the last roster agent is removed, the next read of the spacedock list no longer
// shows it. In the owner's window removing scratch1 (scratch2 still joined) updated within seconds, but
// removing scratch2, the last one, left it on screen as the team lead.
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
  setTerminalsList,
} from "./herdr-mod-mock.ts";

let base = "";
let home = "";
const roster = ["one", "two"];
const snap = () => ({
  plan: { tasks: [] },
  show: {},
  agents: roster.map((name) => ({ name, risk: "medium", lead: false })),
  ships: [],
  berths: [],
  holds: [],
  health: {},
  reservations: [],
});
let delay = 0;
function fake(
  _cmd: string,
  args: string[] = [],
): Promise<{ code: number; stdout: string; stderr: string }> {
  const w = args.map(String);
  if (w[0] === "screen" && w[1] === "fleet") {
    // What fleetctl read when it started: a slow answer still names the agents of that moment.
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
          spacedocks: [{ name: "alpha", path: join(home, "repos", "alpha") }],
          agents: roster.map((name) => ({ name, risk: "medium", lead: false })),
          bearings: { groups: [] },
        },
      ],
      sectors: { machines: [] },
      here: { name: "this-pc", host: "this-pc", os: "Windows" },
      home: { home },
      supervisor: { updated: "", status: {}, actions: [] },
      secrets: [],
    };
    if (w.includes("--snapshots")) out.snapshots = { local: { alpha: snap() } };
    const answer = { code: 0, stdout: JSON.stringify(out), stderr: "" };
    return delay
      ? new Promise<typeof answer>((r) => setTimeout(() => r(answer), delay))
      : Promise.resolve(answer);
  }
  if (w[0] === "screen" && w[1] === "snapshot")
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify(snap()),
      stderr: "",
    });
  if (w[0] === "agent" && w[1] === "rm") {
    const i = roster.indexOf(w[2] as string);
    if (i >= 0) roster.splice(i, 1);
    return Promise.resolve({ code: 0, stdout: "", stderr: "" });
  }
  return Promise.resolve({ code: 1, stdout: "", stderr: "not in this test" });
}

describe("Roster after Remove (t166)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  let lib: any;
  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "fv-t166-roster-"));
    home = join(base, "fleet-home");
    mkdirSync(join(home, "screen", "projects"), { recursive: true });
    mkdirSync(join(base, "app", "mods", "fleet-view", ".gen"), {
      recursive: true,
    });
    setHomes({ home: base, appHome: join(base, "app") });
    setReadTextFileHandler(async () => null);
    setTerminalsList([]); // another file's terminals must not add a Commander to this roster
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

  it("drops each removed agent, the last one too", async () => {
    lib.resetStore();
    const names = async () => {
      const p = (await lib.listProjects())[0];
      const full = await lib.loadProject(p.slug);
      return {
        list: p.agents.map((a: { name: string }) => a.name),
        page: full.agents.map((a: { name: string }) => a.name),
      };
    };
    expect(await names()).toEqual({
      list: ["one", "two"],
      page: ["one", "two"],
    });
    expect((await lib.hp(["agent", "rm", "one"], { p: "alpha" })).ok).toBe(
      true,
    );
    expect(await names()).toEqual({ list: ["two"], page: ["two"] });
    expect((await lib.hp(["agent", "rm", "two"], { p: "alpha" })).ok).toBe(
      true,
    );
    expect(await names()).toEqual({ list: [], page: [] });
  });

  it("does not keep the answer of a read that started before the change ended", async () => {
    lib.resetStore();
    lib.resetReads();
    roster.splice(0, roster.length, "one", "two");
    expect(
      (await lib.listProjects())[0].agents.map((a: { name: string }) => a.name),
    ).toEqual(["one", "two"]);
    // A timed refresh starts while the Remove runs: fleetctl reads the roster before the agent goes.
    lib.resetReads(); // the kept answer is older than READ_TTL by now
    delay = 50;
    lib.storeChanged();
    const early = lib.fleetData();
    await new Promise((r) => setTimeout(r, 5));
    expect((await lib.hp(["agent", "rm", "two"], { p: "alpha" })).ok).toBe(
      true,
    );
    await early;
    delay = 0;
    const after = (await lib.listProjects())[0].agents.map(
      (a: { name: string }) => a.name,
    );
    expect(after).toEqual(["one"]);
  });
});
