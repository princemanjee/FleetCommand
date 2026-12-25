// Task P30.SS1.SH1.T37: what the watcher keeps of the machines its core is connected to, and the one announcement when a
// machine is back: once per return, not for a short drop, not per watcher start, not for the machine that looks.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AWAY_MS,
  containerSelf,
  type Look,
  look,
  type Presence,
  readPresence,
  SETTLE_MS,
  worthWriting,
  writePresence,
} from "../src/fleet-presence.ts";
import {
  emptyRoster,
  mergeReturns,
  mergeRosters,
  noteLiveStore,
  observeCore,
  parseRoster,
  RETURNS_KEPT,
  type ReturnRecord,
  readRoster,
  writeRoster,
} from "../src/fleet-roster.ts";
import type { MachineView } from "../src/herdr/types.ts";

const T0 = Date.parse("2026-12-24T16:00:00.000Z");
const MIN = 60_000;
const self = { id: "PC", name: "pc" };
const tmp = mkdtempSync(join(tmpdir(), "fc-presence-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const link = (
  name: string,
  up: boolean,
  target = `me@${name}`,
): MachineView => ({
  id: name.toUpperCase(),
  name,
  host: name,
  target,
  state: up ? "connected" : "unreachable",
  version: "1",
});

/** Looks one after another, each at its minute, with the machines that are connected then. */
function run(
  steps: [minute: number, machines: MachineView[], o?: Partial<Look>][],
  from: Presence | null = null,
) {
  let presence = from;
  const returned: ReturnRecord[] = [];
  for (const [minute, machines, o] of steps) {
    const r = look(presence, machines, {
      now: T0 + minute * MIN,
      self,
      online: true,
      hosted: false,
      ...o,
    });
    presence = r.presence;
    returned.push(...r.returned);
  }
  return { presence: presence as Presence, returned };
}

describe("a machine that is back", () => {
  test("is announced once, with since when it was away", () => {
    const { returned } = run([
      [0, [link("mac", true), link("rog", true)]],
      [1, [link("mac", true), link("rog", false)]],
      [61, [link("mac", true), link("rog", true)]],
      [62, [link("mac", true), link("rog", true)]],
    ]);
    expect(returned).toEqual([
      {
        id: "ROG",
        name: "rog",
        since_ms: T0 + MIN,
        heard_ms: T0,
        at_ms: T0 + 61 * MIN,
        by: "pc",
      },
    ]);
  });

  test("a drop shorter than two minutes is none", () => {
    const at = AWAY_MS / MIN;
    const drop = (m: number) =>
      run([
        [0, [link("rog", true)]],
        [1, [link("rog", false)]],
        [1 + m, [link("rog", true)]],
      ]).returned.length;
    expect(drop(0.1)).toBe(0);
    expect(drop(at - 0.1)).toBe(0);
    expect(drop(at)).toBe(1);
  });

  test("a watcher that starts again neither repeats it nor misses it", () => {
    const home = join(tmp, "restart");
    writeRoster(emptyRoster(), home);
    const away = run([
      [0, [link("rog", true)]],
      [1, [link("rog", false)]],
    ]).presence;
    writePresence(away, home);
    const back = run([[30, [link("rog", true)]]], readPresence(home));
    expect(back.returned).toHaveLength(1);
    writePresence(back.presence, home);
    expect(
      run([[31, [link("rog", true)]]], readPresence(home)).returned,
    ).toEqual([]);
  });

  test("a watcher that did not run says nothing of machines connected before and after", () => {
    expect(
      run([
        [0, [link("mac", true), link("rog", true)]],
        [600, [link("mac", false), link("rog", false)]],
        [600.5, [link("mac", true), link("rog", true)]],
      ]).returned,
    ).toEqual([]);
  });

  test("one never seen before, away since the core says, is announced too", () => {
    const off = { ...link("rog", false), since_ms: T0 - 60 * MIN };
    const [r] = run([
      [0, [off]],
      [1, [link("rog", true)]],
    ]).returned;
    expect(r).toMatchObject({ since_ms: T0 - 60 * MIN, heard_ms: null });
  });

  test("one taken off the fleet is forgotten, one the core lists no more is not", () => {
    const steps = run([
      [0, [link("mac", true), link("rog", true)]],
      [1, [link("mac", true)]],
    ]);
    expect(steps.presence.members.ROG).toMatchObject({
      connected: false,
      heard_ms: T0,
      away_ms: T0 + MIN,
    });
    const gone = run(
      [[2, [link("mac", true)], { removed: new Set(["ROG"]) }]],
      steps.presence,
    );
    expect(gone.presence.members.ROG).toBeUndefined();
  });
});

describe("the machine that looks may be the one that was away", () => {
  const both = (up: boolean) => [link("mac", up), link("rog", up)];
  test("with no network address it does not look", () => {
    const r = run([
      [0, both(true)],
      [1, both(false), { online: false }],
      [60, both(false), { online: false }],
    ]);
    expect(r.presence.members.MAC?.connected).toBe(true);
  });

  test("all went together and are back together: nothing is announced", () => {
    expect(
      run([
        [0, both(true)],
        [1, both(false)],
        [30, [link("mac", true), link("rog", false)]],
        [30.2, both(true)],
        [40, both(true)],
      ]).returned,
    ).toEqual([]);
  });

  test("all went together and one is back alone: it is announced, a minute later, with its own time", () => {
    const one = [link("mac", true), link("rog", false)];
    const r = run([
      [0, both(true)],
      [1, both(false)],
      [30, one],
      [30.5, one],
      [30 + SETTLE_MS / MIN, one],
      [32, one],
      [90, both(true)],
      [92, both(true)],
    ]);
    expect(r.returned.map((x) => [x.name, (x.at_ms - T0) / MIN])).toEqual([
      ["mac", 30],
      ["rog", 90],
    ]);
  });

  test("a container says nothing of the machines behind its host; the containers of a host do not count as its network", () => {
    expect(
      run([
        [0, [link("rog", true)], { hosted: true }],
        [1, [link("rog", false)], { hosted: true }],
        [30, [link("rog", true)], { hosted: true }],
      ]).returned,
    ).toEqual([]);
    const box = link("fc-kali", true, "ssh://fleet@127.0.0.1:2227");
    expect(
      run([
        [0, [...both(true), box]],
        [1, [...both(false), box]],
        [30, [...both(true), box]],
      ]).returned,
    ).toEqual([]);
    const reach = (target: string, via?: true) => ({
      ...emptyRoster(),
      members: [
        {
          id: "PC",
          name: "pc",
          removed: false,
          changed_ms: 0,
          changed_by: "",
          reach: { MAC: { target, at_ms: 1, ...(via ? { via } : {}) } },
        },
      ],
    });
    expect(containerSelf(reach("ssh://f@127.0.0.1:1"), "PC")).toBe(true);
    expect(containerSelf(reach("sh via.sh pc", true), "PC")).toBe(true);
    expect(containerSelf(reach("me@pc"), "PC")).toBe(false);
    expect(containerSelf(emptyRoster(), "PC")).toBe(false);
  });
});

describe("what is written", () => {
  test("the file changes when a machine does, and else twice a minute", () => {
    const a = run([[0, [link("rog", true)]]]).presence;
    const at = (s: number, up: boolean) =>
      run([[s / 60, [link("rog", up)]]], a).presence;
    expect(worthWriting(null, a)).toBe(true);
    expect(worthWriting(a, at(10, true))).toBe(false);
    expect(worthWriting(a, at(10, false))).toBe(true);
    expect(worthWriting(a, at(30, true))).toBe(true);
  });

  const ret = (id: string, since: number, at: number, by: string) => ({
    id,
    name: id.toLowerCase(),
    since_ms: T0 + since * MIN,
    heard_ms: null,
    at_ms: T0 + at * MIN,
    by,
  });

  test("two machines that saw one return keep one record, the same in any order", () => {
    const pc = [ret("ROG", 0, 60, "pc")];
    const mac = [ret("ROG", 0.2, 60.1, "mac"), ret("ROG", 100, 130, "mac")];
    expect(mergeReturns(pc, mac)).toEqual([pc[0], mac[1]] as ReturnRecord[]);
    expect(mergeReturns(mac, pc)).toEqual(mergeReturns(pc, mac));
    expect(
      mergeReturns(
        [],
        Array.from({ length: 80 }, (_, i) =>
          ret("ROG", i * 10, i * 10 + 5, ""),
        ),
      ),
    ).toHaveLength(RETURNS_KEPT);
  });

  test("returns and the place in the live store travel with the member list", () => {
    const home = join(tmp, "list");
    const seen = observeCore(emptyRoster(), self, [link("rog", true)], 5);
    const mine = noteLiveStore(seen, self, "pc", 9);
    expect(noteLiveStore(mine, self, "pc", 20)).toBe(mine);
    writeRoster({ ...mine, returns: [ret("ROG", 0, 60, "pc")] }, home);
    const r = parseRoster(JSON.parse(JSON.stringify(readRoster(home))));
    expect(r.returns).toHaveLength(1);
    expect(r.members.find((m) => m.id === "PC")?.live_store).toEqual({
      name: "pc",
      at_ms: 9,
    });
    // It left the store later: the newer word wins from either side.
    const left = noteLiveStore(mine, self, null, 30);
    for (const m of [mergeRosters(mine, left), mergeRosters(left, mine)])
      expect(m.members.find((x) => x.id === "PC")?.live_store?.name).toBeNull();
  });
});
