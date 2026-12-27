// Task P4.SS1.SH1.T6: the agent page's Machine access switches sent `fleetctl agent set <name> --machines …
// --sudo …`, which `agent set` refused ("unknown option --machines"), and every click stacked one more red
// "That did not work" toast over the team chat. Now `agent set` (and `agent join`) keep the agent's machines
// and sudo machines in the roster, which `agent list` gives back to the window; and an identical toast while
// the first is still on screen is dropped.
//   bun test test/fleet-view-t6-machine-access.test.ts
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readRoster, runRosterCommand } from "../src/roster.ts";
import { notifyCalls, setTerminalsList } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript; loaded after the herdr stand-in
const lib: any = await import(
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", "lib.js"))
    .href
);

const savedHome = process.env.FLEET_HOME;
const home = mkdtempSync(join(tmpdir(), "fc-t6-"));
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});

function agent(args: string[]): { code: number; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const code = runRosterCommand(args[0] as string, args.slice(1), {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, out, err };
}

// What the window runs when a Machine access switch is clicked (workspace.js saveAccess → hp).
function windowArgs(options: Record<string, unknown>): string[] {
  const [c] = lib.toFleetctlCalls(
    ["agent", "set", "alice"],
    options,
    () => null,
  );
  return lib.buildEngineArgs(c.positional, c.options).slice(1); // drop "agent"
}

describe("agent set --machines / --sudo (Machine access)", () => {
  beforeEach(() => {
    process.env.FLEET_HOME = join(home, String(Math.random()).slice(2));
    expect(agent(["join", "alice"]).code).toBe(0);
  });

  it("accepts the exact arguments the agent page sends and stores them", () => {
    const args = windowArgs({
      p: "demo",
      machines: "fc-arch,macstudios-mac-studio",
      sudo: "fc-arch",
    });
    expect(args).toEqual([
      "set",
      "alice",
      "--machines",
      "fc-arch,macstudios-mac-studio",
      "--sudo",
      "fc-arch",
    ]);
    const r = agent(args);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    const a = readRoster().find((x) => x.name === "alice");
    expect(a?.machines).toEqual(["fc-arch", "macstudios-mac-studio"]);
    expect(a?.sudo).toEqual(["fc-arch"]);
  });

  it("an empty --machines (every machine switched on) clears the list", () => {
    expect(agent(["set", "alice", "--machines", "rog"]).code).toBe(0);
    const r = agent(windowArgs({ p: "demo", machines: "", sudo: "" }));
    expect(r.code).toBe(0);
    const a = readRoster().find((x) => x.name === "alice");
    expect(a?.machines).toEqual([]);
    expect(a?.sudo).toEqual([]);
  });

  it("agent list --json gives the machines back for the window to show", () => {
    agent(["set", "alice", "--machines", "rog, fc-debian,rog"]);
    const r = agent(["list", "--json"]);
    expect(JSON.parse(r.out.join("\n"))[0].machines).toEqual([
      "rog",
      "fc-debian",
    ]);
  });

  it("agent join takes them too", () => {
    expect(
      agent(["join", "bob", "--machines", "rog", "--sudo", "rog"]).code,
    ).toBe(0);
    const b = readRoster().find((x) => x.name === "bob");
    expect(b?.machines).toEqual(["rog"]);
    expect(b?.sudo).toEqual(["rog"]);
  });

  it("other unknown options are still refused", () => {
    const r = agent(["set", "alice", "--nope", "x"]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("unknown option --nope");
  });
});

describe("toast: repeated identical failures show one toast", () => {
  beforeEach(() => {
    notifyCalls.length = 0;
  });

  it("six identical error toasts in a row become one", () => {
    const t0 = 1_000_000_000;
    for (let i = 0; i < 6; i++)
      lib.toast("That did not work", "unknown option --machines", "error", {
        now: t0 + i * 300,
      });
    expect(
      notifyCalls.filter(
        (n) =>
          n.title === "That did not work" &&
          n.body === "unknown option --machines",
      ),
    ).toHaveLength(1);
  });

  it("a different message still shows, and the same one shows again once the first has gone", () => {
    const t0 = 2_000_000_000;
    lib.toast("That did not work", "reason A", "error", { now: t0 });
    lib.toast("That did not work", "reason B", "error", { now: t0 + 10 });
    lib.toast("That did not work", "reason A", "error", {
      now: t0 + lib.TOAST_MS + 1,
    });
    expect(notifyCalls.map((n) => n.body)).toEqual([
      "reason A",
      "reason B",
      "reason A",
    ]);
  });
});

// Supervisor's decision (message 3): a terminal-only agent (the PC's first-mate; the roster is empty) is joined on its
// first switch click with that access, with no error toast; the switches then show its real access. A palette
// command flips a switch so a check can drive the real window.
describe("terminal-only agent: first switch click joins it to the roster", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
  let av: any;
  beforeEach(async () => {
    // Where test files share their modules (Bun 1.4), an earlier file's terminals are still listed, and w1:p1, which is
    // not among them, would count as gone (task P30.SS1.SH1.T97).
    setTerminalsList([]);
    av = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "agentsview.js"),
      ).href
    );
    process.env.FLEET_HOME = join(home, String(Math.random()).slice(2));
  });
  // hp stand-in: the window's real translation and argv, run through the real roster command.
  const hpReal = async (pos: string[], opts: Record<string, unknown>) => {
    const [c] = lib.toFleetctlCalls(pos, opts, () => null);
    const r = agent(lib.buildEngineArgs(c.positional, c.options).slice(1));
    return {
      ok: r.code === 0,
      err: r.err.join("\n").replace(/^fleetctl agent \w+: /, ""),
    };
  };

  it("set fails with no agent named first-mate, so it joins with the same machines and sudo", async () => {
    expect(readRoster()).toEqual([]);
    const r = await av.saveAgentAccess(
      "first-mate",
      { p: "local:FleetCommand", machines: "windows,fc-arch", sudo: "" },
      hpReal,
    );
    expect(r.ok).toBe(true);
    const a = readRoster().find((x) => x.name === "first-mate");
    expect(a?.machines).toEqual(["windows", "fc-arch"]);
    // the next click is a plain set
    const calls: string[][] = [];
    const r2 = await av.saveAgentAccess(
      "first-mate",
      { p: "local:FleetCommand", machines: "windows", sudo: "" },
      async (pos: string[], o: Record<string, unknown>) => {
        calls.push(pos);
        return hpReal(pos, o);
      },
    );
    expect(r2.ok).toBe(true);
    expect(calls).toEqual([["agent", "set", "first-mate"]]);
    expect(readRoster().find((x) => x.name === "first-mate")?.machines).toEqual(
      ["windows"],
    );
  });

  it("other failures are not retried as a join", async () => {
    const calls: string[][] = [];
    const r = await av.saveAgentAccess("x", {}, async (pos: string[]) => {
      calls.push(pos);
      return { ok: false, err: "fleetctl failed" };
    });
    expect(r.ok).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("flipAccess flips one switch as a click does", () => {
    const acc = {
      rog: { on: false, sudo: false },
      windows: { on: true, sudo: true },
    };
    expect(av.flipAccess(acc, "rog")).toBe(true);
    expect(acc.rog).toEqual({ on: true, sudo: false });
    expect(av.flipAccess(acc, "windows")).toBe(true);
    expect(acc.windows).toEqual({ on: false, sudo: false });
    expect(av.flipAccess(acc, "rog", "sudo")).toBe(true);
    expect(acc.rog).toEqual({ on: true, sudo: true });
    expect(av.flipAccess(acc, "nope")).toBe(false);
  });

  it("after the join the roster row and the live terminal are one live agent, showing the stored access", () => {
    const term = { address: "w1:p1", name: "first-mate", machine: null };
    const listed = [{ name: "first-mate", term, app: "claude" }];
    const roster = [
      { name: "first-mate", machines: ["windows"], sudo: [], risk: "medium" },
    ];
    const out = lib.withListed(roster, listed);
    expect(out).toHaveLength(1);
    expect(out[0].term).toBe(term);
    expect(out[0].machines).toEqual(["windows"]);
  });
});

describe("palette access-flip command", () => {
  it("opens the agent page and asks for one flip", async () => {
    const pal = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "palette.js"),
      ).href
    );
    const { sharedStore, resetSharedStore } = await import(
      "./herdr-mod-mock.ts"
    );
    resetSharedStore();
    pal.runCommand("access-flip:local:FleetCommand/first-mate/rog");
    const cmd = sharedStore.get("mp.accessCmd") as
      | Record<string, unknown>
      | undefined;
    expect(cmd?.agent).toBe("first-mate");
    expect(cmd?.machine).toBe("rog");
    expect(cmd?.kind).toBe("on");
    expect((sharedStore.get("mp.view") as Record<string, unknown>).tab).toBe(
      "agent",
    );
  });
});
