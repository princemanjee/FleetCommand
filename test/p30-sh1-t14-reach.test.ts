// P30.SS2.SH1.T14: the whole-app check reaches the controls it listed as not on the page.
import { describe, expect, test } from "bun:test";
import {
  lookedFor,
  RULES,
  ruleFor,
  takes,
} from "../src/window-check-buttons.ts";

describe("rules that differ only in what is done first", () => {
  const ok = RULES.filter((r) => r.name === "mp-f-ok");
  test("each takes the button it opened", () => {
    expect(ok.length).toBeGreaterThan(3);
    for (const r of ok)
      expect(
        takes(r, r.page, "form", { kind: "control", name: "mp-f-ok" }),
      ).toBe(true);
  });
  test("a button with a line of its own is not taken", () => {
    const chip = RULES.find(
      (r) => r.name === `mp-pe-${SHOP}-row-prio-*-*`,
    ) as (typeof RULES)[number];
    const menu = `mp-pe-${SHOP}-row-prio-P1-menu`;
    expect(
      takes(chip, "project-epics", "view", { kind: "control", name: menu }),
    ).toBe(false);
  });
});

test("no line that is pressed is claimed by another for every button", () => {
  const lost = RULES.filter(
    (r) =>
      !r.skip &&
      !r.label &&
      !takes(r, r.page, r.part, {
        kind: "control",
        name: r.name.replaceAll("*", "zz"),
      }),
  );
  expect(lost.map((r) => `${r.page} ${r.name}`)).toEqual([]);
});

const firstOf = (page: string, name: string) =>
  RULES.find((r) => r.page === page && r.name === name)?.first?.map(
    (s) => s.name,
  );

describe("what is pressed first brings the control onto the page", () => {
  test('"Show Targets" is pressed on a plan that has Targets', () => {
    // sample-docs, which the page opens on, has none.
    expect(firstOf("plan-tree", "mp-pt-a:*-to-item")).toEqual([
      "mp-art-i-sd-local-sample-shop",
      // Picking a plan goes to its cards: back to the tree.
      "mp-art-tab-tree",
      "mp-pt-a:*-col",
    ]);
    // Last of its page: the plan it picks stays picked.
    expect(
      RULES.find(
        (r) => r.page === "plan-tree" && r.name === "mp-pt-a:*-to-item",
      )?.late,
    ).toBe(1);
    expect(firstOf("project-epics", `mp-pt-${SHOP}-to-item`)).toEqual([
      `mp-pt-${SHOP}-col`,
    ]);
  });
  test("the Orchestrator's place is there once the chat is its own", () => {
    expect(firstOf("frame", "mp-cs-orchestrator")).toEqual([
      "mp-chat-to-orchestrator",
    ]);
  });
});

describe("the window's own buttons", () => {
  const own = RULES.filter((r) =>
    /^(lcars-win-|mp-h-(min|max|close)$)/.test(r.name),
  );
  test("are not looked for on a Mac, which draws its own", () => {
    expect(own.length).toBe(6);
    expect(own.filter((r) => lookedFor(r, "darwin"))).toEqual([]);
    expect(own.filter((r) => lookedFor(r, "win32")).length).toBe(6);
  });
});

const SHOP = "p:local:sample-shop";

describe("a row's priority menu has its own line", () => {
  for (const [page, ns] of [
    ["project-epics", SHOP],
    ["plan-tree", "a:local"],
  ] as const) {
    const at = (tail: string) =>
      ruleFor(page, "view", {
        kind: "control",
        name: `mp-pe-${ns}-row-prio-P1.SS1.SH1.T1${tail}`,
      })?.what;
    test(page, () => {
      expect(at("-menu")).toBe("The priority on a line, with its list open");
      expect(at("-high")).toBe("A priority in a line's list");
      expect(at("")).toBe("The priority of a line");
    });
  }
});
