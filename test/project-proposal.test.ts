// The shape of a project scan's proposal (task P36.SS3.SH1.T1): what passes the check, and what each refusal names.
import { expect, test } from "bun:test";
import {
  checkProposal,
  ProposalError,
  parseProposal,
} from "../src/project-proposal.ts";

/** A small shop: one area with a built and a promised feature, one area not there yet, and work since removed. */
function good() {
  return {
    areas: [
      {
        title: "Checkout",
        from: ["src/checkout/"],
        sure: true,
        features: [
          {
            title: "Card payment",
            state: "there",
            from: ["src/checkout/card.ts", "test/card.test.ts"],
            sure: true,
            done: [
              {
                title: "Take a card payment",
                date: "2026-03-04",
                from: ["commit 1a2b3c4"],
                sure: true,
              },
            ],
            left: [
              {
                title: "Say why a card was refused",
                from: ["src/checkout/card.ts:88 TODO"],
                sure: false,
                why: "the note may be older than the code beside it",
              },
            ],
          },
          {
            title: "Gift cards",
            state: "new",
            from: ["README.md"],
            sure: true,
            done: [],
            left: [
              { title: "Pay with a gift card", from: ["issue 12"], sure: true },
            ],
          },
        ],
      },
      {
        title: "Reports",
        from: ["issue 15"],
        sure: true,
        features: [
          {
            title: "Monthly sales",
            state: "new",
            from: ["issue 15"],
            sure: true,
            done: [],
            left: [{ title: "Add up a month", from: ["issue 15"], sure: true }],
          },
        ],
      },
      {
        title: "Past work",
        from: ["commit 9f8e7d6"],
        sure: true,
        features: [
          {
            title: "Fax orders",
            state: "gone",
            from: ["commit 9f8e7d6"],
            sure: true,
            done: [
              {
                title: "Take an order by fax",
                date: "2024-02-29",
                from: ["commit 5d6e7f8"],
                sure: true,
              },
            ],
            left: [],
          },
        ],
      },
    ],
  };
}

test("a good proposal passes the check and comes back whole", () => {
  expect(parseProposal(JSON.stringify(good())) as unknown).toEqual(good());
});

/** Every problem the good proposal is refused for once `spoil` has changed it; none when it still passes. */
// biome-ignore lint/suspicious/noExplicitAny: a test spoils the shape in ways its type does not allow
function problemsWhen(spoil: (proposal: any) => void): string[] {
  const proposal = good();
  spoil(proposal);
  try {
    checkProposal(proposal);
    return [];
  } catch (e) {
    if (e instanceof ProposalError) return e.problems;
    throw e;
  }
}

test("a feature with nothing under it is refused by name", () => {
  const problems = problemsWhen((p) => {
    p.areas[0].features[0].done = [];
    p.areas[0].features[0].left = [];
  });
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain('feature "Card payment"');
  expect(problems[0]).toContain("nothing under it");
});

test("a feature that is there with only work left is refused by name", () => {
  const problems = problemsWhen((p) => {
    p.areas[0].features[0].done = [];
  });
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain('feature "Card payment"');
  expect(problems[0]).toContain("at least one piece of done work");
});

test("an entry that names no source is refused by name, in each of the three lists", () => {
  const feature = (p: ReturnType<typeof good>) => p.areas[0]?.features[0];
  const cases: [string, (p: ReturnType<typeof good>) => object | undefined][] =
    [
      ['area "Checkout"', (p) => p.areas[0]],
      ['feature "Card payment"', feature],
      ['done "Take a card payment"', (p) => feature(p)?.done[0]],
      ['left "Say why a card was refused"', (p) => feature(p)?.left[0]],
    ];
  for (const [name, entry] of cases)
    for (const from of [undefined, [], [" "], "src/a.ts"]) {
      const problems = problemsWhen((p) => {
        Object.assign(entry(p) ?? {}, { from });
      });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(`${name} names no source`);
    }
});

test("an entry says whether it is sure, and why when it is not", () => {
  const problems = problemsWhen((p) => {
    delete p.areas[0].features[0].done[0].sure;
    delete p.areas[0].features[0].left[0].why;
  });
  expect(problems).toHaveLength(2);
  expect(problems[0]).toContain('done "Take a card payment"');
  expect(problems[1]).toContain('left "Say why a card was refused"');
  expect(problems[1]).toContain("why");
});

test("a proposal with no area, and an area with no feature, are refused", () => {
  const none = problemsWhen((p) => {
    p.areas = [];
  });
  expect(none).toEqual(["the proposal has no area"]);
  const problems = problemsWhen((p) => {
    p.areas[1].features = [];
  });
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain('area "Reports" has nothing under it');
});

test("a new feature has only work left, and a gone one only work done", () => {
  const problems = problemsWhen((p) => {
    const [there, fresh] = p.areas[0].features;
    fresh.done = there.done;
    p.areas[2].features[0].left = fresh.left;
  });
  expect(problems).toHaveLength(2);
  expect(problems[0]).toContain('feature "Gift cards"');
  expect(problems[1]).toContain('feature "Fax orders"');
  const empty = problemsWhen((p) => {
    p.areas[0].features[1].left = [];
    p.areas[2].features[0].done = [];
  });
  expect(empty).toHaveLength(2);
  expect(empty[0]).toContain('feature "Gift cards" has nothing under it');
  expect(empty[1]).toContain('feature "Fax orders" has nothing under it');
});

test("done work needs the real day it was finished", () => {
  for (const date of [undefined, "", "last spring", "2026-02-30"]) {
    const problems = problemsWhen((p) => {
      p.areas[0].features[0].done[0].date = date;
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('done "Take a card payment"');
  }
});

test("an entry without a usable title is named by its place", () => {
  for (const title of [undefined, " ", "two\nlines", "x".repeat(201)]) {
    const problems = problemsWhen((p) => {
      p.areas[0].features[1].left[0].title = title;
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('area "Checkout", feature "Gift cards"');
    expect(problems[0]).toContain("left 1");
  }
});

test("a misspelt field is refused, so no work is lost in silence", () => {
  const problems = problemsWhen((p) => {
    p.areas[0].features[0].lefft = p.areas[0].features[0].left;
    delete p.areas[0].features[0].left;
  });
  expect(problems.join("\n")).toContain('"lefft"');
  expect(problems.join("\n")).toContain('feature "Card payment"');
});

test("every problem is said at once, in the one message", () => {
  const spoilt = good() as { areas: Record<string, unknown>[] };
  spoilt.areas[0] = { ...spoilt.areas[0], from: [] };
  spoilt.areas[1] = { ...spoilt.areas[1], features: [] };
  expect(() => parseProposal(JSON.stringify(spoilt))).toThrow(
    /"Checkout".*"Reports"/,
  );
});

test("what is not a proposal at all is refused, never a crash", () => {
  expect(() => parseProposal("{ areas")).toThrow(ProposalError);
  for (const value of [null, [], "x", {}, { areas: [null] }, { areas: {} }])
    expect(() => checkProposal(value)).toThrow(ProposalError);
});
