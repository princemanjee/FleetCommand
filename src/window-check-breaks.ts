// `fleetctl window check` (task P30.SS2.SH1.T1): the check's test of itself. The review of the first version broke
// seven pages and six stayed green. Each of those breaks, and an overlap, is put here into the record of one page, one
// at a time, and the check must turn red for each, with the rule that names the break. A break the check does not see
// fails the run: a check that cannot see a broken page proves nothing about a whole one.
//
// A break is put into the RECORD of the page (its words, its marks, what the reader found in its picture), not into the
// window's own code: nothing of the check may live in the product. The page asked for and the page shown are compared
// on the real window in every run.
import type {
  Capture,
  Finding,
  Known,
  PageSpec,
  Rule,
  Truth,
} from "./window-check.ts";
import { asShown, judgeRun, LIMITS } from "./window-check.ts";

export interface Break {
  id: string;
  /** What is broken, in plain words. */
  what: string;
  /** The rule that must say it. */
  rule: Rule;
  /** The record with the break in it. Undefined: this record has nothing the break can be put into. */
  put(c: Capture, spec: PageSpec): Capture | undefined;
}

const isPage = (part: string) => part.startsWith("view");
const withParts = (
  c: Capture,
  change: (p: Capture["parts"][number]) => Capture["parts"][number],
): Capture => ({ ...c, parts: c.parts.map((p) => change({ ...p })) });
const two = (n: number) => String(n).padStart(2, "0");

/** The reviewer's seven breaks, and an overlap. */
export const BREAKS: Break[] = [
  {
    id: "wrong-page",
    what: "another page opened than the one asked for",
    rule: "wrong page",
    put: (c) =>
      withParts(c, (p) =>
        isPage(p.part) ? { ...p, part: "view some-other-page" } : p,
      ),
  },
  {
    id: "never-loads",
    what: "the page never loads: grey bars and no words at the limit",
    rule: "loading",
    put: (c) =>
      withParts(c, (p) =>
        isPage(p.part) ? { ...p, words: [], marks: ["skeleton"] } : p,
      ),
  },
  {
    id: "no-live-store",
    what: "the page says that the live store is not answering",
    rule: "live store",
    put: (c) =>
      withParts(c, (p) =>
        isPage(p.part)
          ? {
              ...p,
              words: [
                "The live store is not answering. This machine is current, from its own records; the other machines are as of earlier",
                ...p.words,
              ],
            }
          : p,
      ),
  },
  {
    id: "raw-error",
    what: "a raw error is drawn on the page",
    rule: "raw error",
    put: (c) =>
      withParts(c, (p) =>
        isPage(p.part)
          ? {
              ...p,
              words: [
                ...p.words,
                "TypeError: undefined is not an object (evaluating 'row.name')",
              ],
            }
          : p,
      ),
  },
  {
    id: "wrong-count",
    what: "a count differs from the made-up fleet: one more working agent in the bottom line",
    rule: "count",
    put: (c) => {
      let done = false;
      const out = withParts(c, (p) => {
        if (p.part !== "lcars-bottom") return p;
        return {
          ...p,
          words: p.words.map((w) => {
            const m = /^(\d+) WORKING$/.exec(w.trim());
            if (!m || done) return w;
            done = true;
            return `${two(Number(m[1]) + 1)} WORKING`;
          }),
        };
      });
      return done ? out : undefined;
    },
  },
  {
    id: "cut-off",
    what: "a text is cut off with no way to read it all",
    rule: "cut off",
    put: (c) =>
      withParts(c, (p) =>
        isPage(p.part)
          ? {
              ...p,
              words: [
                ...p.words,
                "Check the email in the form and on the ser…",
              ],
            }
          : p,
      ),
  },
  {
    id: "old-as-live",
    what: 'an old value beside "Live": the status bar says a time ten minutes back',
    rule: "old value",
    put: (c) => {
      if (c.clock === undefined) return undefined;
      const then = new Date(c.clock - 10 * 60_000);
      const said = `${two(then.getHours())}:${two(then.getMinutes())}`;
      let done = false;
      const out = withParts(c, (p) => {
        if (p.part !== "status") return p;
        return {
          ...p,
          words: p.words.map((w) => {
            if (done || !/^Live\b/.test(w.trim()) || !/\d\d:\d\d/.test(w))
              return w;
            done = true;
            return w.replace(/\d\d:\d\d(:\d\d)?/, said);
          }),
        };
      });
      return done ? out : undefined;
    },
  },
  {
    id: "wrong-header",
    what: "the header names another page",
    rule: "wrong page",
    put: (c, spec) => {
      if (spec.head === undefined) return undefined;
      return withParts(c, (p) =>
        p.part === "header"
          ? {
              ...p,
              words: p.words.map((w) =>
                w.trim() === spec.head ? "Some other page" : w,
              ),
            }
          : p,
      );
    },
  },
  {
    id: "overlap",
    what: "a label lies over another text in the picture",
    rule: "picture",
    put: (c) => {
      const under = c.read?.lines.find((l) => l.w > 60 && l.text.length > 6);
      if (!c.read || !under) return undefined;
      const over = {
        ...under,
        text: "A label drawn over it",
        x: under.x + 4,
        y: under.y + 2,
      };
      // Two boxes on each other in the reading of the whole picture: what one reading saw at once.
      return {
        ...c,
        read: {
          ...c.read,
          lines: [...c.read.lines, over],
          whole: [...(c.read.whole ?? c.read.lines), under, over],
        },
      };
    },
  },
];

export interface BreakResult {
  id: string;
  what: string;
  rule: Rule;
  /** Whether the check turned red for it, with a finding of the rule that was not there before. */
  red: boolean;
  /** The finding that said it; or why the break was not seen, or could not be put in. */
  said: string;
  /** The page has nothing this break is about (a header, on a page that shows none): it is neither seen nor missed. */
  skipped?: boolean;
}

const reds = (
  spec: PageSpec,
  captures: Capture[],
  truth: Truth,
  known?: Known,
): Finding[] =>
  judgeRun([{ spec, captures }], truth, known).rows.flatMap((r) =>
    r.findings.filter((f) => f.level !== "unproven"),
  );

/**
 * Put each break into the record of one page, alone, and judge it again. A break is seen when the check says a fault
 * of the break's rule that it did not say of the unbroken record.
 */
export function selfTest(
  spec: PageSpec,
  shots: Capture[],
  truth: Truth,
  known?: Known,
): BreakResult[] {
  // The breaks go into the record as the screen showed it: at full width the chat is the page.
  const captures = asShown(spec, shots);
  const before = new Set(
    reds(spec, captures, truth, known).map(
      (f) => `${f.rule}|${f.second}|${f.text}`,
    ),
  );
  return BREAKS.map((b) => {
    const base = { id: b.id, what: b.what, rule: b.rule };
    if (b.id === "wrong-header" && spec.full)
      return {
        ...base,
        red: false,
        skipped: true,
        said: "this page shows no header: the chat covers it",
      };
    let put = false;
    const broken = captures.map((c) => {
      if (c.second < LIMITS.complete) return c;
      const x = b.put(c, spec);
      if (x) put = true;
      return x ?? c;
    });
    if (!put)
      return {
        ...base,
        red: false,
        said: "the break could not be put into this page's record: the check was not tested for it",
      };
    const after = reds(spec, broken, truth, known);
    const now = after.filter(
      (f) =>
        f.rule === b.rule && !before.has(`${f.rule}|${f.second}|${f.text}`),
    );
    // The page was broken this way already (it never loaded in the run itself): the record did not change, and the
    // check says the fault of this rule already.
    const same = JSON.stringify(broken) === JSON.stringify(captures);
    const had = after.find(
      (f) => f.rule === b.rule && f.second >= LIMITS.complete,
    );
    if (!now[0] && same && had)
      return {
        ...base,
        red: true,
        said: `the page was so already in this run: ${had.text}`,
      };
    return now[0]
      ? { ...base, red: true, said: now[0].text }
      : {
          ...base,
          red: false,
          said: `the check did not turn red: it said no new fault of the rule "${b.rule}"`,
        };
  });
}
