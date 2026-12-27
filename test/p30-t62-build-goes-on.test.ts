// Task P30.SS1.SH1.T62: the window builds its list of projects a slice at a time, and the runtime ends a task whose slice runs
// over its limit with nothing to catch. On a busy PC the loop ended so and the window listed 1 project of 14 for good. These
// hold that the loop starts again and goes on, and that ordering a plan stays cheap. They count work, not time.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (file: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href
  );
const lib = await load("lib.js");
const starts = await load("livestart.js");
const edit = await load("planedit.js");

const never = () => new Promise<void>(() => {}); // what a task the runtime ended looks like from outside
const realNow = Date.now;
// What the window holds is one object for every test file in the process: these use values of their own, and put it back.
const LIVE = (globalThis as Any).__fvLive;
let before: Any;
beforeEach(() => {
  before = { ...LIVE };
  LIVE.values = new LIVE.values.constructor();
});
afterEach(() => {
  Date.now = realNow;
  LIVE.dirty?.unsub?.();
  for (const k of Object.keys(LIVE)) if (!(k in before)) delete LIVE[k];
  Object.assign(LIVE, before);
});

describe("the loop that builds the projects", () => {
  /** Runs keepBuilding on a clock of its own; the first `cut` builds end as the runtime ends them. */
  async function run(
    cut: number,
    seconds: number,
    work?: (
      n: number,
      sleep: (ms: number) => Promise<void>,
      say: (line: string) => void,
    ) => Promise<void>,
  ) {
    let clock = 0;
    let done = false;
    let wanted = true;
    const said: string[] = [];
    let builds = 0;
    const waits: { at: number; go: () => void }[] = [];
    starts.keepBuilding({
      spawn: (f: () => Promise<void>) => void f(),
      sleep: (ms: number) =>
        new Promise<void>((go) => waits.push({ at: clock + ms, go })),
      alive: () => !done,
      wanted: () => wanted,
      lost: () => said.push("lost"),
      build: async (sleep: (ms: number) => Promise<void>) => {
        if (++builds <= cut) await never();
        await work?.(builds, sleep, (line) => said.push(line));
        said.push("built");
        wanted = false;
      },
      now: () => clock,
    });
    while (clock < seconds * 1000) {
      waits.sort((a, b) => a.at - b.at);
      const w = waits.shift();
      if (!w) break;
      clock = Math.max(clock, w.at);
      w.go();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }
    done = true;
    return { said, builds };
  }

  it("starts again after the runtime ended it, twice if need be", async () => {
    expect((await run(1, 20)).said).toEqual(["lost", "built"]);
    expect((await run(2, 20)).said).toEqual(["lost", "lost", "built"]);
  });

  it("lets a build that lost its turn write nothing more when it wakes", async () => {
    // The PC slept, or paused for long: the first build was silent for 8 s but still lives, and a second one took over.
    const { said } = await run(0, 20, async (n, sleep, say) => {
      say(`begin ${n}`);
      await sleep(n === 1 ? 8000 : 1);
      say(`write ${n}`);
    });
    expect(said).toEqual(["begin 1", "lost", "begin 2", "write 2", "built"]);
  });

  it("is left alone while it runs", async () => {
    expect((await run(0, 60)).said).toEqual(["built"]);
  });
});

it("a build that was ended goes on after what it had built, with the changes it had taken", async () => {
  const names = ["Anvil", "Beacon", "Compass", "Ferry", "Lagoon"];
  const v = lib.liveValues();
  const title = (n: string, t: string) => {
    v.set("spacedocks", `mac.${n}.listing`, { name: n });
    v.set("tasks", `mac.${n}.plan`, { title: t });
  };
  for (const n of names) title(n, "first");
  lib.setLiveWho({ here: "mac", home: "mac" });
  lib.setLiveState({ phase: "live" });
  lib.setLiveStepper({ sleep: async () => {} });
  const listed = () =>
    lib
      .liveProjectsNow()
      .filter((p: Any) => names.includes(p.name))
      .map((p: Any) => `${p.name} ${p.desc}`);
  let clock = realNow();
  Date.now = () => {
    clock += 30; // every step fills a slice
    return clock;
  };
  const slices = async (stopAfter: number) => {
    let n = 0;
    const build = lib.runProjectsBuild(() =>
      ++n > stopAfter ? never() : Promise.resolve(),
    );
    await Promise.race([build, new Promise<void>((go) => setTimeout(go, 30))]);
    return n;
  };

  listed();
  const whole = await slices(Number.POSITIVE_INFINITY);
  expect(listed()).toEqual(names.map((n) => `${n} first`));

  title("Anvil", "second");
  title("Lagoon", "second");
  listed();
  await slices(1); // ended before it built either
  expect(listed()).toContain("Anvil first");
  lib.projectsBuildLost();
  expect(lib.projectsBuildWanted()).toBe(true);
  const rest = await slices(Number.POSITIVE_INFINITY);
  expect(listed()).toEqual([
    "Anvil second",
    "Beacon first",
    "Compass first",
    "Ferry first",
    "Lagoon second",
  ]);
  expect(rest).toBeLessThan(whole); // the three that did not change were not built again
});

it("hundreds of Tasks under one Ship are put in order without going through all of them for each", () => {
  let reads = 0;
  const task = (i: number) => ({
    id: `P1.SS1.SH1.T${i}`,
    level: "task",
    parent: "P1.SS1.SH1",
    get ref() {
      reads++;
      return i % 7 === 0 ? undefined : i; // some have no number: they go last, by id
    },
  });
  const n = 300;
  const items = [
    { id: "P1", level: "epic", parent: null },
    { id: "P1.SS1", level: "feature", parent: "P1" },
    { id: "P1.SS1.SH1", level: "sprint", parent: "P1.SS1" },
    ...Array.from({ length: n }, (_, i) => task(n - i)),
  ];
  const order = [...edit.workPlaces(edit.planView(null, items)).keys()];
  const numbers = order.map((id) => Number(id.split(".T")[1]));
  const all = Array.from({ length: n }, (_, i) => i + 1);
  expect(numbers).toEqual([
    ...all.filter((i) => i % 7 !== 0),
    ...all.filter((i) => i % 7 === 0),
  ]);
  expect(reads).toBeLessThan(n * 60); // it was over 150,000
});
