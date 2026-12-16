// Task P10.SS1.SH1.T107: the Map and Topology read the same on the PC, the Mac and the ROG.
//   - a stood-down agent of another machine's project (no terminal, no machine of its own) is on that project's
//     machine, not on whichever machine draws it;
//   - the Map's read-time strip names the members reached through another machine (the containers behind the Mac)
//     on every machine, through their relay;
//   - the screen check's stand-in for Herdr answers `hc ls` with the real terminal core, so the strip is drawn;
//   - a member Topology cannot read says why (its relay's refusal), not only "fleetctl exited 1".
import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";
import { hcProgramFor } from "../src/screen-check-host.ts";
import { topologyFailure } from "../src/topology.ts";

const dir = join(import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(join(dir, f)).href);

const MAC = "macstudios-mac-studio";
const PC = "prince-desktop";

describe("an agent of another machine's project is on that machine", () => {
  it("a PC project's stood-down first-mate is on the PC, wherever it is drawn", async () => {
    const lib = await load("lib.js");
    const p = {
      slug: `${PC}:Hope`,
      name: "Hope",
      local: false,
      fleet: PC,
      agents: [{ name: "first-mate", app: "claude" }],
    };
    expect(lib.agentMachine(p, p.agents[0], null)).toBe(PC);
  });
  it("this machine's own project still has no machine named (it is this one)", async () => {
    const lib = await load("lib.js");
    const p = { slug: "Hope", name: "Hope", local: true, fleet: "local" };
    expect(lib.agentMachine(p, { name: "first-mate" }, null)).toBe(null);
  });
  it("a machine the agent or its terminal names still wins", async () => {
    const lib = await load("lib.js");
    const p = { slug: `${PC}:Hope`, local: false, fleet: PC };
    expect(lib.agentMachine(p, { name: "a", machine: MAC }, null)).toBe(MAC);
    expect(lib.agentMachine(p, { name: "a" }, { address: "rog/t5" })).toBe(
      "rog",
    );
  });
});

describe("the Map's read-time strip names the members behind another machine", () => {
  const listing = {
    fleets: {
      fleets: [
        { name: "local", local: true },
        { name: MAC, reachable: true },
        { name: PC, reachable: true },
        { name: "fc-arch", reachable: true, via: MAC },
        { name: "fc-rocky", reachable: false, via: MAC },
      ],
      unreachable: [],
    },
  };
  it("adds each through its relay, read when the relay is read", async () => {
    const lib = await load("lib.js");
    const sync: Record<string, Mod> = {
      "": { machine: null, at: 5, ok: true },
      [MAC]: { machine: MAC, at: 5, ok: true },
      [PC]: { machine: PC, at: 5, ok: true },
    };
    lib.relayedSync(sync, listing, 5);
    expect(sync["fc-arch"]).toEqual({
      machine: "fc-arch",
      at: 5,
      ok: true,
      via: MAC,
    });
    expect(sync["fc-rocky"]?.ok).toBe(false);
    // A machine this core reaches itself is not doubled.
    expect(Object.keys(sync).sort()).toEqual(
      ["", MAC, PC, "fc-arch", "fc-rocky"].sort(),
    );
  });
  it("a member whose relay cannot be read is not read either", async () => {
    const lib = await load("lib.js");
    const sync: Record<string, unknown> = {
      "": { machine: null, at: 5, ok: true },
      [MAC]: { machine: MAC, at: 1, ok: false, err: "herdr-core: offline" },
    };
    lib.relayedSync(sync, listing, 5);
    expect(sync["fc-arch"]).toMatchObject({
      ok: false,
      via: MAC,
      at: null,
    });
  });
  it("the Mac, whose core reaches the containers itself, gets no relayed rows", async () => {
    const lib = await load("lib.js");
    const sync = {
      "": { machine: null, at: 5, ok: true },
      "fc-arch": { machine: "fc-arch", at: 5, ok: true },
    };
    lib.relayedSync(
      sync,
      { fleets: { fleets: [{ name: "fc-arch", reachable: true }] } },
      5,
    );
    expect(Object.keys(sync)).toEqual(["", "fc-arch"]);
  });
});

describe("the screen check answers hc ls with the real terminal core", () => {
  it("uses the program it is given, and none when drawing another machine's data", () => {
    expect(hcProgramFor({ hcProgram: "/x/hc" })).toBe("/x/hc");
    expect(hcProgramFor({ hcProgram: null })).toBe(null);
  });
});

describe("Topology says why a member could not be read", () => {
  it("gives its fleetctl's last line", () => {
    const stderr = new TextEncoder().encode(
      "fleet fc-arch runs fleetctl 0.7.3 (f00725f 2026-12-08), this is 0.10.2 (379f1c6 2026-12-16): refusing to command it\n",
    );
    expect(topologyFailure({ code: 1, stderr })).toContain(
      "refusing to command it",
    );
  });
  it("falls back to the exit code, and says a timeout", () => {
    expect(topologyFailure({ code: 1, stderr: "" })).toBe("fleetctl exited 1");
    expect(topologyFailure({ timedOut: true, code: null })).toBe("timed out");
  });
});
