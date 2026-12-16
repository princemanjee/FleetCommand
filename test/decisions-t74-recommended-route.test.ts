// Task P10.SS1.SH1.T74: the Decisions page never shows a decision whose recommended route is the generic fallback
// (the owner's screenshot of 7 Dec: "Fix bug B45 ..." with Unblock it / Keep it blocked / Drop this task), nor a
// task that is ready for review. Real decisions and outward work still show.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { fallbackOptions } from "../src/decision-options.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const url = pathToFileURL(
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
).href;
// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
const mod: any = await import(url);
// biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
const G = (globalThis as any).__fvDec3;
const rawWas = G.raw;
afterAll(() => {
  G.raw = rawWas;
  G.ver++;
});
beforeEach(() => {
  G.raw = [];
  G.ver++;
});

const PATH = "/nowhere/t74-orchard";
const B45 =
  "Fix bug B45: two Mac spacedocks with one name hide each other on the PC";
const hold = (id: string, choices: object[], extra = {}) => ({
  id,
  prompt: `Blocked in the plan: ${B45}`,
  options: choices.map((c) => (c as { text: string }).text),
  choices,
  reasons: "",
  state: "open",
  gates: { id: id.replace(/\.D\d+$/, ""), title: B45, status: "blocked" },
  ...extra,
});
function shown(holds: object[], tasks: object[] = []) {
  G.raw = mod.bearingsToRaw({
    decisions: [{ spacedock: "t74-orchard", path: PATH, holds }],
  });
  G.ver++;
  const groups = mod.build(
    tasks.length
      ? [{ name: "t74-orchard", path: PATH, agents: [], tasks }]
      : [],
  );
  return groups
    .filter((g: { project: string }) => g.project === "t74-orchard")
    .flatMap(
      (g: { items: { key: string }[]; plan: { x: { id: string } }[] }) => [
        ...g.items.map((i) => i.key),
        ...g.plan.map((i) => i.x.id),
      ],
    );
}
const task = (id: string, title: string, status: string) => ({
  id,
  title,
  status,
});

describe("what never reaches the owner", () => {
  test("the B45 decision: only the fixed options, Unblock it recommended", () => {
    expect(shown([hold("T58.D1", fallbackOptions("task"))])).toEqual([]);
  });

  test("an older fleetctl's plain-text options, the first recommended", () => {
    const texts = fallbackOptions("task").map((o) => o.text);
    expect(
      shown([{ ...hold("T58.D1", []), options: texts, choices: undefined }]),
    ).toEqual([]);
  });

  test("a hold nobody gave options: Yes, go ahead / No / Not now", () => {
    expect(shown([hold("T58.D1", fallbackOptions("hold"))])).toEqual([]);
  });

  test("the B45 task blocked in the plan with no decision on record", () => {
    expect(shown([], [task("T58", B45, "blocked")])).toEqual([]);
  });

  test("a task that is ready for review", () => {
    expect(shown([], [task("T58", B45, "review")])).toEqual([]);
    expect(
      shown([], [task("T59", "Publish the release notes", "review")]),
    ).toEqual([]);
  });

  test("a review decision an older fleetctl held, outward or not", () => {
    expect(
      shown([
        hold("T59.D1", fallbackOptions("task"), {
          prompt: "Ready for review: Publish the release notes",
          gates: {
            id: "T59",
            title: "Publish the release notes",
            status: "review",
          },
        }),
      ]),
    ).toEqual([]);
  });

  test("none of them is counted as waiting", () => {
    shown(
      [hold("T58.D1", fallbackOptions("task"))],
      [task("T60", B45, "blocked"), task("T61", B45, "review")],
    );
    expect(
      mod.openDecisionCount(
        [
          {
            name: "t74-orchard",
            path: PATH,
            agents: [],
            tasks: [task("T60", B45, "blocked"), task("T61", B45, "review")],
          },
        ],
        "all",
      ),
    ).toBe(0);
  });
});

describe("what still shows", () => {
  const real = [
    { text: "Cloudflare", recommended: true, reason: "free" },
    { text: "Bunny", recommended: false, reason: "cheap" },
  ];

  test("a decision with real options", () => {
    expect(shown([hold("T58.D1", real)])).toEqual(["T58.D1"]);
  });

  test("Unblock it recommended beside a real option", () => {
    expect(
      shown([
        hold("T58.D1", [
          fallbackOptions("task")[0] as object,
          real[1] as object,
        ]),
      ]),
    ).toEqual(["T58.D1"]);
  });

  test("Keep it blocked recommended", () => {
    expect(
      shown([
        hold(
          "T58.D1",
          fallbackOptions("task").map((o, i) => ({
            ...o,
            recommended: i === 1,
          })),
        ),
      ]),
    ).toEqual(["T58.D1"]);
  });

  test("Yes, go ahead typed by whoever asked", () => {
    expect(
      shown([
        hold(
          "T58.D1",
          fallbackOptions("hold").map(({ fallback: _f, ...o }) => o),
        ),
      ]),
    ).toEqual(["T58.D1"]);
  });

  test("outward work, as a decision and as a blocked task", () => {
    expect(
      shown([
        hold("T59.D1", fallbackOptions("task"), {
          prompt: "Merge the pull request #12 into main?",
        }),
      ]),
    ).toEqual(["T59.D1"]);
    expect(
      shown([], [task("T59", "Publish the release notes", "blocked")]),
    ).toEqual(["T59"]);
  });

  test("a question a document records", () => {
    expect(
      shown([
        hold("T58.D1", fallbackOptions("hold"), { source: "docs/adr/0001.md" }),
      ]),
    ).toEqual(["T58.D1"]);
  });
});
