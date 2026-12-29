// P30.SS2.SH1.T14: the whole-app check reaches the controls it listed as not on the page.
import { describe, expect, test } from "bun:test";
import { lookedFor, RULES, ruleFor } from "../src/window-check-buttons.ts";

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
