// `fleetctl window check` (task P30.SS2.SH1.T1): what must be PROVEN before a page may be green. The review of the first
// version turned the rule round: a page is green only when everything on it was proven; what is wrong is red, and what
// could not be proven is NOT PROVEN, never green. This file holds the proofs that look at one part's words or at the
// picture; src/window-check.ts puts them together for a page.
//
//   raw error    a TypeError, "undefined", "NaN", "[object", a parser's message or a path shown to the person
//   cut off      a text that ends in an ellipsis, in the words or in the picture
//   number       every number has an expected value from the made-up fleet; one without is listed as not proven
//   age          a time more than a minute old beside a sign that says the values are live
//   picture      the picture is read (the Mac's own text reader): it must show the page asked for, text that does not
//                lie over other text, and no text cut short
// Standard library only.

/** One line of text the reader found in a picture, with its box in pixels from the top left. */
export interface ReadLine {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** How sure the reader is, 0 to 1. */
  sure: number;
}
/** What the text reader found in one picture. */
export interface Read {
  width: number;
  height: number;
  lines: ReadLine[];
}

/** The true values of the made-up fleet: numbers, or texts such as "2.24" and "2/2". */
export type Truth = Record<string, number | string>;

/** What the driver knows it put into the made-up fleet, and when. */
export interface Known {
  /** Texts the driver wrote itself: ids, titles, names, dates, folders. A number inside one is accounted for. */
  texts: string[];
  /** The time of the oldest thing the made-up fleet holds, in milliseconds: nothing on a page can be older. */
  began?: number;
}

/** A number in a line of text: group 1 (and 2, 3) are the numbers shown, each with the true value's name. */
export interface Reading {
  what: string;
  /** The part to look in, by the start of its name; every part when left out. */
  in?: string;
  find: RegExp;
  /** The true value's name for each group, in order. */
  truth: string[];
}

/** What a raw error looks like on a page. */
const RAW: [RegExp, string][] = [
  [/\b(Type|Reference|Syntax|Range|Eval|URI)Error\b/, "a program's error name"],
  [/\bundefined\b/, '"undefined"'],
  [/\bNaN\b/, '"NaN"'],
  [/\bnull\b/, '"null"'],
  [/\[object\b/, '"[object"'],
  [
    /\b(Unexpected (token|end of|identifier)|JSON\.parse|is not a function|is not defined|Cannot read propert|in JSON at position)\b/,
    "a parser's or the program's own message",
  ],
  [/\b(ENOENT|EACCES|EPERM|ECONN[A-Z]+|ETIMEDOUT)\b/, "a system error code"],
  [/\bat [\w$.<>]+ \(.*:\d+:\d+\)/, "a line of a stack"],
  [/(^|[\s"'(=:])(\/[\w.@-]+){3,}/, "a path"],
  [/(^|[\s"'(=:])[A-Za-z]:\\[\w.-]+\\/, "a path"],
];

/** Why this word is a raw error shown to the person, or undefined. A folder the driver made itself is not one. */
export function rawError(word: string, known?: Known): string | undefined {
  let w = word;
  for (const t of known?.texts ?? [])
    if (t.length > 3) w = w.split(t).join(" ");
  for (const [find, why] of RAW) if (find.test(w)) return why;
  return undefined;
}

/** A line that says the part is still being read. A text cut short with "…" is not one. */
export function isLoading(word: string): boolean {
  const w = word.trim();
  if (w === "…" || w === "..." || w.startsWith("… ")) return true;
  if (!/(…|\.\.\.)$/.test(w)) return false;
  return /\b(reading|loading|checking|hailing|fetching|starting|connecting|waiting|working out|looking|asking|counting)\b/i.test(
    w,
  );
}

/** A field's own hint ("Filter…", "Message the team… (@ to ask one agent)") or a choice that opens something ("Custom…"): its dots are part of the text. */
const HINT =
  /^(Custom|Browse|More|Rename|Import|Export|Open|New|Filter|Search|Find|Type|Message|Ask|Name|Add|Reply|Say|Write|Describe|Paste|Pick|Choose)\b[^….]*(…|\.{3})( \(.*)?$/;

/** A word and then an ellipsis: three dots and no more. A run of bars and dots ("II...") is a small chart read as text. */
const CUT =
  /(?:^|[\s(#"])(?![Il|!1.]+(?:…|\.{3}))[^\s…]*[A-Za-z0-9](…|\.{3})(?!\.)/;

/** A text that was cut short: it ends in an ellipsis, or has one in its middle, and is no loading line and no hint. */
export function isCutOff(word: string): boolean {
  const w = word.trim();
  if (!/…|\.\.\./.test(w) || isLoading(w) || HINT.test(w)) return false;
  return CUT.test(w);
}

const BARE = /^[~≈]?[$€£]?\d[\d.,]*[%kKMB]?(\/\d[\d.,]*)?$/;
/** A word that is nothing but a figure: "3", "~$2.24", "2/2", "1.1M", "89%". */
export const isFigure = (word: string): boolean => BARE.test(word.trim());
/** The figure as it is compared: no "~", "$" or thousands' comma. */
export const figure = (v: number | string): string =>
  String(v)
    .trim()
    .replace(/^[~≈]?[$€£]?/, "")
    .replace(/,(?=\d{3})/g, "")
    .replace(/^0+(?=\d)/, "");

const CLOCK = /\b([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b/g;
const AGE = /\b(\d+)\s?(s|sec|m|min|h|d)\b(?: ago)?/g;
const UNIT: Record<string, number> = {
  s: 1,
  sec: 1,
  m: 60,
  min: 60,
  h: 3600,
  d: 86400,
};

/** The least number of seconds ago the clock time `hh:mm[:ss]` was, seen from `now` (a time of the same day or the day before). */
export function clockAge(
  now: number,
  h: number,
  m: number,
  s?: number,
): number {
  const d = new Date(now);
  d.setHours(h, m, s ?? 59, s === undefined ? 999 : 0);
  let age = (now - d.getTime()) / 1000;
  if (age < -43200) age += 86400;
  return age;
}

export interface NumberProof {
  /** Red: a number that is wrong, or a time that cannot be. */
  wrong: string[];
  /** Not proven: numbers nothing says the true value of. */
  open: string[];
  /** How many numbers were compared with a true value and were right. */
  right: number;
}

/**
 * Account for every number in one part's words. A number is right when a reading or a label names its true value and
 * they are equal; it is accounted for when it is inside a text the driver wrote, a fixed label of the product, a clock
 * time that can be, or an age no longer than the run. What is left is not proven.
 */
export function proveNumbers(
  part: { part: string; words: string[] },
  o: {
    truth: Truth;
    known?: Known;
    /** When the words were taken, in milliseconds. */
    clock?: number;
    readings: Reading[];
    /** The true value's name for the figure drawn after a label: "Agents working" → "working". */
    under: Record<string, string>;
    /** Texts of the product itself that hold a digit: "Ctrl K", "30 days". */
    fixed: RegExp[];
    skip?: RegExp[];
  },
): NumberProof {
  const out: NumberProof = { wrong: [], open: [], right: 0 };
  const role = part.part.split(" ")[0] as string;
  const texts = [...(o.known?.texts ?? [])]
    .filter((t) => /\d/.test(t))
    .sort((a, b) => b.length - a.length);
  const compare = (what: string, shown: string, key: string) => {
    const want = o.truth[key];
    if (want === undefined)
      out.open.push(`${what}: "${shown}" (no true value "${key}" was read)`);
    else if (figure(shown) === figure(want)) out.right++;
    else if (/^range:/.test(String(want))) {
      // A true value that is a bound ("range:1..76"): what the window shows of it has no one right number.
      const m = /^range:(-?[\d.]+)\.\.(-?[\d.]+)$/.exec(String(want));
      const v = Number(figure(shown));
      if (m && v >= Number(m[1]) && v <= Number(m[2])) out.right++;
      else
        out.wrong.push(
          `${what}: the window says ${shown}, which is not between ${m?.[1]} and ${m?.[2]}`,
        );
    } else
      out.wrong.push(
        `${what}: the window says ${shown}, and the made-up fleet has ${want}`,
      );
  };
  let bare = 0;
  part.words.forEach((raw, i) => {
    const word = raw.trim();
    if (!/\d/.test(word)) return;
    if (o.skip?.some((s) => s.test(word))) return;
    // A figure standing alone is the value of the label drawn before it.
    if (isFigure(word)) {
      // The label is the word right before the figure. A second figure after one label has no label of its own.
      const before = (part.words[i - 1] ?? "").trim();
      let label =
        i > 0 && !isFigure(before) && !/^[–—-]$/.test(before) ? before : "";
      // The figures a part begins with (the badges on the icons of the side strip) are named by their place.
      if (label === "" && part.words.slice(0, i).every((w) => isFigure(w)))
        label = `#${++bare}`;
      const named =
        o.under[`${part.part}:${label}`] ??
        o.under[`${role}:${label}`] ??
        o.under[label];
      // A percentage after a label that counts things ("Online" on a machine's card, then its load) is not that count.
      const key =
        word.endsWith("%") &&
        named !== undefined &&
        !/^range:|^seen$/.test(named)
          ? undefined
          : named;
      // Compared by an older rule of the page already: accounted for, and not said twice.
      if (key === "seen") return;
      // A figure of this computer itself (its load, its disk) has no fixed true value: it is held to a range.
      const range = /^range:(-?[\d.]+)\.\.(-?[\d.]+)$/.exec(key ?? "");
      if (range) {
        const v = Number(figure(word).replace(/[%kKMB]$/, ""));
        if (v >= Number(range[1]) && v <= Number(range[2])) out.right++;
        else
          out.wrong.push(
            `${label}: the window says ${word}, which is not between ${range[1]} and ${range[2]}`,
          );
        return;
      }
      if (key !== undefined) {
        const [a, b] = word.split("/");
        const [ka, kb] = key.split("/");
        compare(label, a as string, ka as string);
        if (b !== undefined && kb !== undefined) compare(label, b, kb);
        else if (b !== undefined || kb !== undefined)
          out.open.push(`"${label}" "${word}"`);
        return;
      }
    }
    let rest = word;
    for (const r of o.readings) {
      if (r.in !== undefined && !part.part.startsWith(r.in)) continue;
      const find = new RegExp(
        r.find.source,
        r.find.flags.includes("g") ? r.find.flags : `${r.find.flags}g`,
      );
      rest = rest.replace(find, (...m) => {
        r.truth.forEach((key, n) => {
          const shown = m[n + 1] as string | undefined;
          if (shown !== undefined) compare(r.what, shown, key);
        });
        return " ";
      });
    }
    for (const t of texts) rest = rest.split(t).join(" ");
    // A text the product shortened itself ("cmd-p1…t3"): its two ends are those of a text the driver wrote. It is
    // said as cut off elsewhere; its digits are not numbers of their own.
    rest = rest.replace(/(\S+)(?:…|\.{3})(\S*)/g, (all, head, tail) =>
      texts.some(
        (t) =>
          t.toLowerCase().startsWith(String(head).toLowerCase()) &&
          t.toLowerCase().endsWith(String(tail).toLowerCase()),
      )
        ? " "
        : all,
    );
    for (const f of o.fixed)
      rest = rest.replace(
        new RegExp(f.source, f.flags.includes("g") ? f.flags : `${f.flags}g`),
        " ",
      );
    rest = rest.replace(CLOCK, (all, h, m, s) => {
      if (o.clock === undefined) return all;
      const age = clockAge(
        o.clock,
        Number(h),
        Number(m),
        s === undefined ? undefined : Number(s),
      );
      const most =
        o.known?.began === undefined
          ? 86400
          : (o.clock - o.known.began) / 1000 + 120;
      if (age < -90 || age > most) {
        out.wrong.push(
          `the time ${all} in "${word}" is ${age < 0 ? "after the picture was taken" : "older than anything in the made-up fleet"}`,
        );
      }
      return " ";
    });
    // An age: a word that is nothing else ("3m"), or one that says "ago". "7d" inside a label is a period, not an age.
    const anAge = /^\d+\s?(s|sec|m|min|h|d)( ago)?$/.test(word);
    rest = rest.replace(AGE, (all, n, unit) => {
      if (!anAge && !/ ago$/.test(all)) return all;
      if (o.clock === undefined || o.known?.began === undefined) return all;
      const age = Number(n) * (UNIT[unit as string] ?? 1);
      const most = (o.clock - o.known.began) / 1000 + 120;
      if (age > most + (UNIT[unit as string] ?? 1))
        out.wrong.push(
          `the age ${all} in "${word}" is longer than the made-up fleet has been there`,
        );
      return " ";
    });
    if (/\d/.test(rest)) {
      const before = isFigure(word) ? (part.words[i - 1] ?? "").trim() : "";
      out.open.push(before ? `"${before}" "${word}"` : `"${word}"`);
    }
  });
  return out;
}

/** A sign that says the values beside it are live. */
const LIVE = /^(Live|live|LIVE)\b/;

/** Times more than a minute old in a part that says its values are live. */
export function staleBesideLive(
  part: { part: string; words: string[] },
  clock: number | undefined,
): string[] {
  if (clock === undefined || !part.words.some((w) => LIVE.test(w.trim())))
    return [];
  const out: string[] = [];
  for (const w of part.words)
    for (const m of w.matchAll(CLOCK)) {
      const age = clockAge(
        clock,
        Number(m[1]),
        Number(m[2]),
        m[3] === undefined ? undefined : Number(m[3]),
      );
      if (age > 60)
        out.push(
          `"${w.trim()}" is ${Math.round(age)} seconds old beside "Live"`,
        );
    }
  return out;
}

/** Letters of other alphabets that look like Latin ones: the reader now and then gives "М" for "M". */
const LOOKS: Record<string, string> = {
  а: "a",
  в: "b",
  е: "e",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  с: "c",
  т: "t",
  у: "y",
  х: "x",
};
const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[авекмнорстух]/g, (c) => LOOKS[c] ?? c)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Whether `needle` is in `hay` with at most one letter read wrongly for every six ("settinqs" for "settings"). */
export function nearIn(hay: string, needle: string): boolean {
  if (needle === "" || hay.includes(needle)) return true;
  const most = Math.floor(needle.length / 6);
  if (most === 0) return false;
  for (let at = 0; at + needle.length <= hay.length; at++) {
    let off = 0;
    for (let i = 0; i < needle.length && off <= most; i++)
      if (hay[at + i] !== needle[i]) off++;
    if (off <= most) return true;
  }
  return false;
}

export interface PictureProof {
  wrong: string[];
  open: string[];
  /** What the picture proved, for the report. */
  proven: string[];
}

/**
 * Read against the picture: the page asked for is the one in the picture (its title is in the top band and most of its
 * words are in the picture), no two texts lie over each other, and no text is cut short.
 */
export function provePicture(
  read: Read | undefined,
  o: {
    /** The words the header must show. */
    head: string;
    /** The page's own words, as the window drew them. */
    words: string[];
    /** Words of the whole window, to tell a text the product shortened itself from one its box cut. */
    all: string[];
  },
): PictureProof {
  const out: PictureProof = { wrong: [], open: [], proven: [] };
  if (read === undefined) {
    out.open.push(
      "the picture was not read (no text reader on this machine): overlap, cut-off text and the page in the picture are not proven",
    );
    return out;
  }
  const lines = read.lines.filter((l) => l.text.trim() !== "");
  const text = plain(lines.map((l) => l.text).join(" "));
  const top = plain(
    lines
      .filter((l) => l.y < read.height * 0.118)
      .map((l) => l.text)
      .join(" "),
  );
  if (!nearIn(top, plain(o.head)))
    out.wrong.push(
      `the picture's header does not say "${o.head}": the picture is of another page`,
    );
  else out.proven.push(`the picture's header says "${o.head}"`);
  // The page's own words must be in the picture: at least 6 in 10 of those long enough to read safely.
  const own = [
    ...new Set(
      o.words.map(plain).filter((w) => w.length >= 5 && w.length <= 40),
    ),
  ];
  const found = own.filter((w) => nearIn(text, w)).length;
  if (own.length >= 3 && found / own.length < 0.6)
    out.wrong.push(
      `the picture shows ${found} of the page's ${own.length} texts: it is not a picture of the words that were read`,
    );
  else if (own.length >= 3)
    out.proven.push(
      `the picture shows ${found} of the page's ${own.length} texts`,
    );
  if (lines.length < 12 && own.length < 3)
    out.open.push(
      `the picture holds only ${lines.length} lines of text and the page fewer than 3 texts: too little to tell it from an empty page`,
    );
  // Two texts whose boxes lie over each other.
  const over: string[] = [];
  lines.forEach((a, i) => {
    for (const b of lines.slice(i + 1)) {
      const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ix > 2 && iy > 2 && ix * iy > 0.25 * Math.min(a.w * a.h, b.w * b.h))
        over.push(`"${a.text.trim()}" and "${b.text.trim()}"`);
    }
  });
  if (over.length)
    out.wrong.push(
      `texts lie over each other in the picture: ${over.slice(0, 4).join("; ")}${over.length > 4 ? ` and ${over.length - 4} more` : ""}`,
    );
  else out.proven.push("no text lies over another");
  // A text the picture ends in dots. Where the words hold the same dots, the product shortened it itself (also cut off).
  const all = o.all.map(plain);
  const cut = lines
    .map((l) => l.text.trim())
    .filter((t) => CUT.test(t) && !isLoading(t) && !HINT.test(t))
    .filter((t) => {
      const lead = plain(t.split(/…|\.{3}/)[0] as string);
      // a hint of a field whose text the picture shows in full
      return !o.all.some(
        (w) => HINT.test(w.trim()) && plain(w).startsWith(lead) && lead !== "",
      );
    });
  if (cut.length)
    out.wrong.push(
      `text is cut off in the picture: ${[...new Set(cut)]
        .slice(0, 6)
        .map((t) => `"${t}"`)
        .join(
          ", ",
        )}${new Set(cut).size > 6 ? ` and ${new Set(cut).size - 6} more` : ""}`,
    );
  else out.proven.push("no text in the picture is cut off");
  // Not judged: a text cut by its box with NO ellipsis (the chat's hint ends "(@ to ask o"). It was tried as "a line
  // that is the beginning of a longer text of the window, whose rest is nowhere in the picture"; on the run of 25 Dec
  // every hit was a line the reader had only read part of (it gave "Live · 74 values" and left out "as of 14:04"). The
  // reader does not read every text, so the rule called whole texts cut. A person still has to look for these.
  // A line the reader could not read, that is none of the window's words: text under other text, or too small.
  // A small graph beside a text is read as a few letters after it ("CPU 19% IIHt."): the text itself was read.
  const beforeGraph = (t: string): boolean => {
    const lead = t.split(" ").slice(0, -1).join(" ");
    return lead.length >= 6 && all.some((w) => w === lead);
  };
  const unread = lines.filter(
    (l) =>
      l.sure < 0.5 &&
      l.h >= 6 &&
      plain(l.text).length >= 6 &&
      !all.some((w) => w.includes(plain(l.text))) &&
      !beforeGraph(plain(l.text)),
  );
  if (unread.length)
    out.open.push(
      `the reader could not read ${unread.length} line${unread.length === 1 ? "" : "s"} of the picture (text under other text, or too small): ${unread
        .slice(0, 3)
        .map((l) => `at ${l.x},${l.y}`)
        .join("; ")}`,
    );
  return out;
}
