// Task P10.SS1.SH1.T231 (decision D35): on 21 Dec 2026 the PC window sat on "the live store is not answering" from 08:08,
// its pages empty and the PC itself shown Offline. The window now polls the store like a feed (test/livestore-window.test.ts);
// these are the rules around it: this machine is never Offline, the pages read this machine alone until the store's values
// can be drawn (`screen fleet --local` asks no other machine), and a copy of last.json saved part way is never drawn.
import { beforeEach, describe, expect, test } from "bun:test";
import { runScreenFleet } from "../src/screen-fleet.ts";
import "./herdr-mod-mock.ts";

// @ts-expect-error plain JS module of the FleetView mod
const lib: any = await import("../mods/fleet-view/lib.js");
// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");
// @ts-expect-error plain JS module of the FleetView mod
const read: any = await import("../mods/fleet-view/livestore-read.js");

describe("this machine is never Offline while its window runs", () => {
  beforeEach(() => lib.setLiveWho({ here: "prince-desktop" }));
  test("its own row: Online whatever its stats read said", () => {
    const here = {
      name: "prince-desktop",
      here: true,
      local: true,
      state: "here",
    };
    expect(lib.vmHealth(undefined, here)[0]).toBe("Online");
    expect(lib.vmHealth({ ok: false, err: "Measuring…" }, here)[0]).toBe(
      "Online",
    );
    expect(lib.machineOnline(here, {})).toBe(true);
  });
  test("the live store's row for it (by the join's machine name) too", () => {
    const row = { name: "prince-desktop", state: "connected" };
    expect(lib.isHereMachine(row)).toBe(true);
    expect(lib.vmHealth({ ok: false, err: "x" }, row)[0]).toBe("Online");
  });
  test("another machine that cannot be read is still Offline", () => {
    const mac = { name: "macstudios-mac-studio", state: "unreachable" };
    expect(lib.isHereMachine(mac)).toBe(false);
    expect(lib.vmHealth({ ok: false, err: "x" }, mac)[0]).toBe("Not connected");
    expect(
      lib.machineOnline(mac, { "macstudios-mac-studio": { ok: false } }),
    ).toBe(false);
  });
});

describe("this machine's own reads until the store's values can be drawn", () => {
  test("screen fleet --local is not a cross-machine read, so it runs while the store is down", () => {
    expect(
      lib.isCrossMachineRead(["screen", "fleet", "--json", "--local"]),
    ).toBe(false);
    expect(lib.isCrossMachineRead(["screen", "fleet", "--json"])).toBe(true);
  });

  test("screen fleet --local lists and asks no other machine", async () => {
    const lines: string[] = [];
    const asked: string[] = [];
    const code = await runScreenFleet(
      ["--local", "--json"],
      {
        run: async (args, out) => {
          out(
            args[0] === "spacedock"
              ? JSON.stringify([
                  { name: "FleetCommand", path: "W:/Code/Github/FleetCommand" },
                ])
              : "[]",
          );
          return 0;
        },
        out: (l) => lines.push(l),
        err: () => {},
      },
      {
        listing: async () => {
          asked.push("listing");
          return null;
        },
        run: async (fleet, args) => {
          asked.push(`${fleet} ${args.join(" ")}`);
          return { code: 0, stdout: "[]", stderr: "" };
        },
        close: () => {},
      },
    );
    expect(code).toBe(0);
    expect(asked).toEqual([]);
    const out = JSON.parse(lines.join("\n"));
    expect(out.groups.map((g: { fleet: string }) => g.fleet)).toEqual([
      "local",
    ]);
    expect(out.groups[0].spacedocks[0].name).toBe("FleetCommand");
  });
});

describe("live/last.json", () => {
  test("a copy saved part way through a load is not drawn; a whole one is", () => {
    const v = new store.LiveValues();
    v.set("fleet", "pc._.machine", { reachable: true }, 1);
    const part = JSON.stringify(v.toJSON(2));
    expect(read.seedValues(new store.LiveValues(), part)).toBe(false);
    v.complete = true;
    const whole = JSON.stringify(v.toJSON(2));
    const target = new store.LiveValues();
    expect(read.seedValues(target, whole)).toBe(true);
    expect(target.complete).toBe(true);
  });

  test("saved only after a poll that changed something", async () => {
    const saves: string[] = [];
    const values = new store.LiveValues();
    const c = await store.startLive({
      readJoin: async () =>
        JSON.stringify({ machine: "pc", host: "127.0.0.1", wsPort: 1 }),
      connect: async () => {
        throw new Error("no store in this test");
      },
      password: async () => ({ ok: true, value: "x" }),
      values,
      sleep: () => new Promise(() => {}),
      saveFile: async (t: string) => {
        saves.push(t);
      },
      saveEvery: 0,
      onLive: () => {},
    });
    expect(c).not.toBeNull();
    c.stop();
    // nothing was read, so nothing was saved
    await Bun.sleep(10);
    expect(saves).toEqual([]);
    values.set("fleet", "pc._.machine", { v: 1 });
    await Bun.sleep(10);
    expect(saves).toEqual([]); // a change alone (no finished poll) saves nothing
  });
});
