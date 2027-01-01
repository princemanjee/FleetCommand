// `fleetctl window check` (task P30.SS2.SH1.T11): a page longer than the window is read in parts. One picture shows a
// long page's first screen only, and every text further down was "not shown": not proven. The page is scrolled
// (`page:bottom`), a picture is taken of each part, and a text is judged in the part that shows it. A text that stands
// in no part, of a page read from its top to its bottom, is covered, crushed or off its side: a fault of the page.
import { join } from "node:path";
import type { EverywhereOptions } from "./new-tests-everywhere.ts";
import {
  type PictureProof,
  provePicture,
  type Read,
  type ReadLine,
  secondLook,
  textsInPicture,
} from "./window-check-proof.ts";

/**
 * Why the window check of `checkout` may not start: its new and changed test files do not pass on every machine that is
 * on (task P32.SS1.SH2.T3). Undefined when it may.
 */
export async function refuseWindowStart(
  checkout: string,
  o: EverywhereOptions = {},
): Promise<string | undefined> {
  const { longCheckRefusal } = await import("./new-tests-everywhere.ts");
  return longCheckRefusal(checkout, o);
}

/**
 * The short run before a whole one (task P32.SS1.SH2.T5): only the pages that show the files the branch of `checkout`
 * changed, with their own buttons, in the looks and windows the whole run was asked for. Its exit code when the whole
 * one may not start; undefined when it may, also when no page could be picked. It is not recorded: the landing gate
 * asks for a whole run.
 */
export async function shortRunFirst(
  checkout: string,
  args: string[],
  out: string,
  run: (args: string[]) => Promise<number>,
  io: { out: (line: string) => void; err: (line: string) => void },
): Promise<number | undefined> {
  if (["--page", "--button", "--bad-days"].some((a) => args.includes(a)))
    return undefined;
  const { changedFiles, namesOf, PAGE_IDS, pickPages } = await import(
    "./window-check-pick.ts"
  );
  let picked: ReturnType<typeof pickPages>;
  try {
    picked = pickPages(checkout, changedFiles(checkout));
  } catch (e) {
    io.out(
      `No short run first: the changed files could not be read (${e instanceof Error ? e.message : String(e)})`,
    );
    return undefined;
  }
  const { pages, files, everywhere } = picked;
  if (pages.length === 0) {
    io.out(
      files.length + everywhere.length === 0
        ? "No short run first: no page is known to show a file this branch changes"
        : "No short run first: more than half of the pages show what this branch changes",
    );
    return undefined;
  }
  io.out(
    `A short run first, of the pages that show what this branch changes: ${namesOf(pages)} (${pages.length} of ${PAGE_IDS.length} pages)`,
  );
  // The frame's buttons are on every page: the whole run presses them.
  const at = args.indexOf("--press");
  const press =
    at < 0 || ["page", "all"].includes(args[at + 1] ?? "") ? "page" : "none";
  const rest = args.filter(
    (a, i) =>
      !["--press", "--out"].includes(a) &&
      !["--press", "--out"].includes(args[i - 1] ?? ""),
  );
  const ids = pages.join(",");
  const code = await run([
    ...rest,
    "--page",
    ids,
    "--press",
    press,
    "--out",
    join(out, "short-run"),
  ]);
  if (code === 0) {
    io.out("The short run is green: the whole check starts");
    return undefined;
  }
  io.err(
    `fleetctl window check: the short run ended with ${code}, so the whole check does not start. Mend it, and look at those pages again with --page ${ids}`,
  );
  return code;
}

/** A further picture of one page, scrolled down from the one before it. */
export interface PagePart {
  /** The picture's file name, beside the report. */
  picture: string;
  /** The page's texts as this picture was taken: a long list may draw only the rows on screen. */
  words: string[];
  read?: Read;
  /** The same picture read at other sizes (needsSecondLook). */
  again?: Read[];
  /** Taken with the chat folded, so that the page has its room too. */
  wide?: true;
}

/** One part as it is judged: the picture's lines, and those of them the page can stand in. */
export interface View {
  read: Read;
  place: Read;
  words: string[];
  again?: Read[];
  wide?: true;
}

/**
 * The pages (PageSpec.id, without its look) that are longer than the window on the made-up fleet, by the pictures of the
 * whole run of 29 Dec 2026. Each further picture costs some seconds, so the others are not scrolled.
 */
export const LONG_PAGES = new Set([
  "dashboard",
  // Longer since its two questions about a refused step (task P31.SS1.SH1.T27).
  "decisions",
  "projects",
  "project-overview",
  "project-plan",
  "project-board",
  "templates",
  "settings",
  "limits",
  // Its lines scroll in a list of their own, which follows the same commands (mods/fleet-view/shipslog.js).
  "shipslog",
]);
export const isLongPage = (id: string): boolean =>
  LONG_PAGES.has(id.split("@")[0] as string);
/**
 * The long pages with a part that is wider than its place beside the chat: the Plan's board has six columns, and the last
 * one, Done, is off its right side. The board scrolls sideways and the window has no command for that, so the chat is
 * folded for one more picture: all six then have room.
 */
export const WIDE_PAGES = new Set(["project-plan"]);
export const isWidePage = (id: string): boolean =>
  WIDE_PAGES.has(id.split("@")[0] as string);

const same = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * How far the page moved between two pictures, in pixels, by the texts that stand once in each: at least three must have
 * moved alike. 0: it did not move. Undefined: the two have no such texts in common, so what lies between them was not
 * read. A text that stands more than once (a button on every row) says nothing: it would fit any distance of the rows.
 */
export function movedBy(a: Read, b: Read): number | undefined {
  const once = (lines: ReadLine[]) => {
    const at = new Map<string, ReadLine | null>();
    for (const l of lines) {
      const k = same(l.text);
      if (k.length >= 5) at.set(k, at.has(k) ? null : l);
    }
    return at;
  };
  const [from, to] = [once(a.lines), once(b.lines)];
  const moves: number[] = [];
  for (const [k, l] of from) {
    const m = to.get(k);
    if (l && m && Math.abs(l.x - m.x) < 8) moves.push(l.y - m.y);
  }
  // The header and the side list stand still while the page moves: they say nothing of it.
  const moved = moves.filter((d) => Math.abs(d) > 4);
  let best: number[] = [];
  for (const d of moved) {
    const alike = moved.filter((e) => Math.abs(e - d) <= 4);
    if (alike.length > best.length) best = alike;
  }
  if (best.length >= 3)
    return Math.round(best.reduce((s, x) => s + x, 0) / best.length);
  // Nearly every text of the first picture stands where it stood.
  const texts = [...from.values()].filter((l) => l !== null).length;
  return texts > 0 && (moves.length - moved.length) / texts >= 0.8
    ? 0
    : undefined;
}

/**
 * provePicture over every part of a page, the first from its top. A text counts as shown when one part shows it whole.
 * A text cut or covered in one part and whole in no other is said, and so are texts over each other in any part. What no
 * part shows is said as before, and its detail says whether the parts meet: only then was the whole page read.
 */
export function proveWhole(
  views: View[],
  o: { head: string; all: string[]; hidden?: string[] },
): PictureProof {
  const first = views[0] as View;
  const words = [...new Set(views.flatMap((v) => v.words))];
  if (views.length === 1)
    return provePicture(first.read, {
      ...o,
      words,
      place: first.place,
      ...(first.again ? { again: first.again } : {}),
    });
  const seen = views.map((v) => {
    const t = textsInPicture(v.place, words, o.hidden, o.all);
    const l = secondLook(t, words, v.again ?? [], o.hidden, o.all, v.place);
    const bad = new Set([...l.cut, ...l.covered]);
    const none = new Set(l.unseen);
    // A cut text is said of the longest text that ends in it ("Checkout" of "launch the new checkout"), so the short one
    // is in neither list: whether it is whole here is asked of it alone.
    for (const w of t.judged) {
      const end = ` ${same(w)}`;
      if (bad.has(w) || ![...l.cut].some((q) => same(q).endsWith(end)))
        continue;
      const alone = textsInPicture(v.place, [w], o.hidden, o.all);
      if (alone.cut.length + alone.covered.length > 0) bad.add(w);
      else if (alone.unseen.length > 0) none.add(w);
    }
    return {
      bad,
      judged: t.judged,
      shown: new Set(t.judged.filter((w) => !bad.has(w) && !none.has(w))),
    };
  });
  const judged = (seen[0] as (typeof seen)[number]).judged;
  const isShown = (w: string) => seen.some((s) => s.shown.has(w));
  // Each text is judged in one part: where it is whole, else where it is cut or covered, else in the first.
  const proofs = views.map((v, i) => {
    const mine = seen[i] as (typeof seen)[number];
    const here = (w: string) =>
      isShown(w)
        ? mine.shown.has(w)
        : mine.bad.has(w) || (i === 0 && !seen.some((s) => s.bad.has(w)));
    return provePicture(v.read, {
      ...o,
      words,
      hidden: [...(o.hidden ?? []), ...judged.filter((w) => !here(w))],
      place: v.place,
      ...(v.again ? { again: v.again } : {}),
    });
  });
  const top = proofs[0] as PictureProof;
  const every = (of: (p: PictureProof) => string[]) => [
    ...new Set(proofs.flatMap(of)),
  ];
  const details: Record<string, string> = {};
  for (const text of new Set(proofs.flatMap((p) => Object.keys(p.details))))
    details[text] = every((p) =>
      p.details[text] === undefined ? [] : [p.details[text]],
    ).join("; ");
  // The wider page wraps its texts elsewhere: how far it moved is read from the others.
  const down = views.filter((v) => !v.wide);
  const moves = down
    .slice(1)
    .map((v, i) => movedBy((down[i] as View).place, v.place));
  const how = moves.includes(undefined)
    ? "the pictures of the page's parts do not meet: what lies between them was not read"
    : moves.every((d) => d === 0)
      ? "the page did not move when it was scrolled"
      : "the page was read from its top to its bottom, and no part shows them: covered, crushed or off its side";
  const gone = judged.filter((w) => !isShown(w));
  for (const text of top.open)
    if (gone.length > 0 && details[text] !== undefined)
      details[text] = `${details[text]}; ${how}`;
  return {
    // The header does not scroll and the first picture has judged it: a further part whose one reading missed it says
    // nothing of the page (task P31.SS1.SH1.T27).
    wrong: [
      ...new Set(
        proofs.flatMap((p, i) =>
          i === 0
            ? p.wrong
            : p.wrong.filter((w) => !w.startsWith("the picture's header ")),
        ),
      ),
    ],
    // What a further part leaves open (few lines, few texts) is no fault: its texts were judged in the others.
    open: top.open,
    proven: [
      ...top.proven.filter(
        (s) =>
          !s.startsWith("the picture shows") &&
          proofs.every((p) => p.proven.includes(s)),
      ),
      `the pictures of the page's ${views.length} parts show ${judged.length - gone.length} of its ${judged.length} texts`,
    ],
    details,
    once: every((p) => p.once),
    ...(top.missed ? { missed: top.missed } : {}),
  };
}
