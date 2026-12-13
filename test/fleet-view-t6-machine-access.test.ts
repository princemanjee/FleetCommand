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
import { notifyCalls } from "./herdr-mod-mock.ts";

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
