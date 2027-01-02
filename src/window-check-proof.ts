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
  /** The piece of the picture this line was read in: two lines of one piece were seen at once, by one reading. */
  tile?: string;
}
/** What the text reader found in one picture. */
export interface Read {
  width: number;
  height: number;
  lines: ReadLine[];
  /** Every text of every reading, also those left out of `lines` as the same text read twice. */
  texts?: string[];
  /** The same without the lines at a piece's edge: what a covered text is judged by. */
  inner?: string[];
  /** Where the page's own area ends at the bottom, for a reading kept to a page. */
  foot?: number;
  /** The lines of the reading of the whole picture: what one reading saw at once. Two of them on each other are two texts on each other. */
  whole?: ReadLine[];
}

/** A line as the reader gives it: which reading it is from, and the piece of the picture that reading looked at. */
export interface RawLine extends ReadLine {
  pass?: string;
  tx?: number;
  ty?: number;
  tw?: number;
  th?: number;
}

/** A text this short is a name or a number ("P1.2.1"), which the reader now and then ends in dots. */
const SHORT_NAME = 12;

/** How many letters two half pieces must say alike, where they lap, to be read as one line. */
const LAP_LETTERS = 16;

/**
 * A line longer than a half piece is in none of the readings whole: the half that begins it ends at its piece's cut edge
 * and the next one begins at its own. Where the two say the same words where they lap, they are that one line.
 */
function joined(lines: RawLine[]): RawLine[] {
  const halves = lines.filter(
    (l) => l.pass === "half" && l.tx !== undefined && l.tw !== undefined,
  );
  const out: RawLine[] = [];
  for (const a of halves)
    for (const b of halves) {
      const end = (a.tx as number) + (a.tw as number);
      if (a.ty !== b.ty || (b.tx as number) <= (a.tx as number)) continue;
      if (end - (a.x + a.w) >= 10 || b.x - (b.tx as number) >= 10) continue;
      if (Math.min(a.y + a.h, b.y + b.h) <= Math.max(a.y, b.y)) continue;
      // The cut edge may have taken or spoiled the first one's last letters.
      for (let lost = 0; lost <= 3; lost++) {
        const head = a.text.slice(0, a.text.length - lost);
        let n = Math.min(head.length, b.text.length);
        while (n >= LAP_LETTERS && !head.endsWith(b.text.slice(0, n))) n--;
        if (n < LAP_LETTERS) continue;
        out.push({
          ...a,
          text: head + b.text.slice(n),
          y: Math.min(a.y, b.y),
          h: Math.max(a.h, b.h),
          w: b.x + b.w - a.x,
        });
        break;
      }
    }
  return out;
}

/**
 * The reader reads a picture three times: whole, in bands twice enlarged, and in half-width bands (see
 * dev/window-check-read.swift). This joins the readings into one. A line that touches a cut edge of its piece is
 * dropped: it is the piece that ends there, not the text. Of two lines from different pieces that lie on each other
 * the first is kept: they are one text read twice. Two lines of ONE piece are both kept, whatever their boxes: one
 * reading saw them both, so if they lie on each other the texts do (provePicture says so).
 */
export function mergeRead(raw: {
  width: number;
  height: number;
  lines: RawLine[];
}): Read {
  const whole = (l: RawLine) => {
    if (l.tx === undefined || l.ty === undefined) return true;
    const tw = l.tw ?? raw.width;
    const th = l.th ?? raw.height;
    if (l.tx > 0 && l.x - l.tx < 10) return false;
    if (l.tx + tw < raw.width && l.tx + tw - (l.x + l.w) < 10) return false;
    if (l.ty > 0 && l.y - l.ty < 8) return false;
    if (l.ty + th < raw.height && l.ty + th - (l.y + l.h) < 8) return false;
    return true;
  };
  const rank = (l: RawLine) =>
    ["band", "half", "whole"].indexOf(l.pass ?? "whole");
  const ok = raw.lines
    .filter((l) => l.text.trim() !== "" && whole(l))
    .sort((a, b) => rank(a) - rank(b) || b.sure - a.sure || b.w - a.w);
  const lines: ReadLine[] = [];
  // The joined ones first: a shorter reading of the same line, its beginning alone, is then one they already hold.
  for (const l of [...joined(raw.lines), ...ok]) {
    const tile = `${l.pass ?? "whole"}@${l.tx ?? 0},${l.ty ?? 0}`;
    const twice = lines.findIndex((k) => {
      if (k.tile === tile) return false;
      const ix = Math.min(k.x + k.w, l.x + l.w) - Math.max(k.x, l.x);
      const iy = Math.min(k.y + k.h, l.y + l.h) - Math.max(k.y, l.y);
      return ix > 0 && iy > 0 && ix * iy > 0.5 * Math.min(k.w * k.h, l.w * l.h);
    });
    const line = {
      text: l.text,
      x: l.x,
      y: l.y,
      w: l.w,
      h: l.h,
      sure: l.sure,
      tile,
    };
    const kept = lines[twice];
    if (kept === undefined) lines.push(line);
    // The longer reading of one line, where it holds all of the shorter ("sample-mac > Overview" for "sample-mac >").
    else if (
      l.w > kept.w &&
      plain(l.text).length > plain(kept.text).length &&
      plain(l.text).includes(plain(kept.text))
    )
      lines[twice] = line;
  }
  // From the top down, as a person reads the picture: the same order in every run.
  lines.sort((a, b) => a.y - b.y || a.x - b.x);
  return {
    width: raw.width,
    height: raw.height,
    lines,
    // Also of a line at its piece's edge: what a piece read is in the picture, wherever the piece ends.
    texts: raw.lines.map((l) => l.text).filter((t) => t.trim() !== ""),
    inner: ok.map((l) => l.text),
    whole: ok
      .filter((l) => (l.pass ?? "whole") === "whole")
      .map((l) => ({
        text: l.text,
        x: l.x,
        y: l.y,
        w: l.w,
        h: l.h,
        sure: l.sure,
      })),
  };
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
    /**
     * Rows of the page: words that follow each other, with `{name}` where a true value stands
     * (`["P1", "Checkout", "{done:P1}/{total:P1} done"]`). Where the words that are no values are found, each value
     * is compared; a row that is not on the page is not proven. A row that begins with "?" may be missing: it is a card
     * at the foot of the window, which is built in one run and not in another.
     */
    lines?: string[][];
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
    // A Task is named by its number or by its id, as the page had it first: both are that Task.
    else if (key === `ref:${shown}`) out.right++;
    else if (
      figure(shown) === figure(want) ||
      // the same number written with more places: "0.9600" for 0.96
      (/^\d[\d.]*$/.test(figure(shown)) &&
        /^\d[\d.]*$/.test(figure(want)) &&
        Number(figure(shown)) === Number(figure(want)))
    )
      out.right++;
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
  // The rows first: a word that is part of a row found is accounted for.
  const inRow = new Set<number>();
  for (const row of o.lines ?? []) {
    const optional = row[0] === "?";
    const line = optional ? row.slice(1) : row;
    const keys: string[][] = [];
    const finds = line.map((el) => {
      const ks: string[] = [];
      if (el === "*") {
        keys.push(ks);
        return /^[\s\S]*$/;
      }
      const src = el
        .split(/(\{[^}]+\})/)
        .map((bit) => {
          const k = /^\{([^}]+)\}$/.exec(bit);
          if (k) ks.push(k[1] as string);
          return k ? "(\\S+?)" : bit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        })
        .join("");
      keys.push(ks);
      return new RegExp(`^${src}$`);
    });
    let found = 0;
    for (let i = 0; i + line.length <= part.words.length; i++) {
      const ms = finds.map((f, j) =>
        f.exec((part.words[i + j] as string).trim()),
      );
      if (ms.some((m) => m === null)) continue;
      found++;
      ms.forEach((m, j) => {
        // "*" stands for any one word between the row's own: that word is not accounted for by the row.
        if (line[j] === "*") return;
        inRow.add(i + j);
        (keys[j] as string[]).forEach((key, n) => {
          // "{*}" is a place the row does not judge: the time a value was read at.
          if (key === "*") return;
          compare(
            line.filter((el) => !el.includes("{")).join(", ") ||
              (line[j] as string),
            (m as RegExpExecArray)[n + 1] as string,
            key,
          );
        });
      });
    }
    if (found === 0 && !optional)
      out.open.push(
        `the row "${line.join(" · ")}" is not on the page as written`,
      );
  }
  let bare = 0;
  part.words.forEach((raw, i) => {
    const word = raw.trim();
    if (!/\d/.test(word) || inRow.has(i)) return;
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
    // The product's own names first: a short text of the made-up fleet would break "gpt-5.5" in two.
    for (const f of o.fixed)
      rest = rest.replace(
        new RegExp(f.source, f.flags.includes("g") ? f.flags : `${f.flags}g`),
        " ",
      );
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
const ANY_SIGN = [..."abcdefghijklmnopqrstuvwxyz0123456789"];

const plain = (s: string) =>
  s
    .toLowerCase()
    // The reader gives an "i" in small letters now and then without its dot.
    .replaceAll("ı", "i")
    .replace(/[авекмнорстух]/g, (c) => LOOKS[c] ?? c)
    // A zero with a stroke in it.
    .replace(/[θø]/g, "0")
    // "S1.00" is how a reader now and then gives "$1.00".
    .replace(/\bs(?=\d+\.\d\d(?!\d))/g, "$")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Whether `needle` is in `hay` with at most one letter read wrongly for every six ("settinqs" for "settings"). */
export function nearIn(
  hay: string,
  needle: string,
  /** One wrong letter is allowed for every so many; and with `ends`, none in the first or the last three. */
  o: { per?: number; ends?: boolean } = {},
): boolean {
  if (needle === "" || hay.includes(needle)) return true;
  const most = Math.floor(needle.length / (o.per ?? 6));
  if (most === 0) return false;
  const n = needle.length;
  for (let at = 0; at + n <= hay.length; at++) {
    let off = 0;
    for (let i = 0; i < n && off <= most; i++)
      if (hay[at + i] !== needle[i]) {
        // A text cut short differs from what follows it at its end: that is not a letter read wrongly.
        if (o.ends && (i < 3 || i >= n - 3)) off = most;
        off++;
      }
    if (off <= most) return true;
  }
  return false;
}

/**
 * Whether the long text `needle` stands whole in the line `hay`, read with a letter left out, put in or wrong now and
 * then ("the emaili the server" for "the email; the server"): at most one for every twenty. Its first four letters must
 * be there and it must end in its own last four, so a text that is cut, or whose beginning is covered, is never whole.
 */
export function wholeButLetters(hay: string, needle: string): boolean {
  const n = needle.length;
  const most = Math.floor(n / 20);
  if (most === 0 || hay.length < n - most) return false;
  if (!hay.includes(needle.slice(0, 4))) return false;
  const end = needle.slice(-4);
  // How many letters differ between the first i letters of the text and the best run of the line that ends here.
  let col = Array.from({ length: n + 1 }, (_, i) => i);
  for (let at = 1; at <= hay.length; at++) {
    const next = [0];
    for (let i = 1; i <= n; i++)
      next.push(
        Math.min(
          (col[i] as number) + 1,
          (next[i - 1] as number) + 1,
          (col[i - 1] as number) + (needle[i - 1] === hay[at - 1] ? 0 : 1),
        ),
      );
    col = next;
    if ((col[n] as number) <= most && hay.slice(0, at).endsWith(end))
      return true;
  }
  return false;
}

/** Whether two texts are one, read with at most two letters wrong, left out or put in ("starfileet command"). */
function fewApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 2) return false;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next.push(
        Math.min(
          (row[j] as number) + 1,
          (next[j - 1] as number) + 1,
          (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    row = next;
  }
  return (row[b.length] as number) <= 2;
}

/**
 * Whether two lines, the upper and the lower, are one text the window drew, wrapped. A row's age ("1m") stands halfway
 * between the two lines of its text and the reader boxes it with the upper one, now and then as a word ("im", "am"):
 * where the window drew an age, such an end is left off. Each line may have one letter in twelve read wrongly ("idnores
 * the deliverv cost", task P30.SS2.SH1.T23), counted for itself, and none in a shorter one: another text in the lower
 * line's place is never this text's second line.
 */
function twoLinesOfOne(upper: string, lower: string, drawn: string[]): boolean {
  const alike = (s: string) => s.replace(/[ilt]/g, "1").replace(/o/g, "0");
  const near = (read: string, of: string) => {
    if (read.length !== of.length) return false;
    let wrong = 0;
    for (let i = 0; i < read.length; i++) if (read[i] !== of[i]) wrong++;
    return wrong <= Math.floor(read.length / 12);
  };
  const ages = drawn.some((w) => /^\d+[smhd]$/.test(w.trim()));
  const uppers = [
    upper,
    upper.replace(ages ? / [\dilao]{1,3}[smhd]$/ : / \d+[smhd]$/, ""),
  ].map((u) => `${alike(u)} `);
  const under = alike(lower);
  return drawn.some((w) => {
    const p = alike(plain(w));
    return uppers.some((u) => {
      for (let at = 0; at + u.length + under.length <= p.length; at++)
        if (
          p[at + u.length - 1] === " " &&
          near(u, p.slice(at, at + u.length)) &&
          near(under, p.slice(at + u.length, at + u.length + under.length))
        )
          return true;
      return false;
    });
  });
}

export interface PictureProof {
  wrong: string[];
  open: string[];
  /** What the picture proved, for the report. */
  proven: string[];
  /**
   * What belongs to a sentence of `wrong` or `open` and differs from one run to the next (a count, what the reader made
   * of the letters), by that sentence. A known-faults line names the sentence, so nothing that changes may stand in it.
   */
  details: Record<string, string>;
  /** One or two texts of the page that the reader did not find: not the page's finding (FEW_UNSEEN). */
  missed?: string[];
  /** Cut or covered texts that only one reading showed (secondLook): no finding, and said in the report. */
  once: string[];
}

/**
 * The reader takes the round icon before a name for a bullet, and the name's box then has the icon's height and reaches
 * into the line under it. Such a box, taller than the text it is held against, counts with its middle only, where the
 * name stands beside its icon.
 */
function withoutIcon(l: ReadLine, other: ReadLine): ReadLine {
  if (!/^\s*[•●]\s/.test(l.text) || l.h <= 1.3 * other.h) return l;
  const h = 0.55 * l.h;
  return { ...l, y: l.y + (l.h - h) / 2, h };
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
    /** Words of the whole window. */
    all: string[];
    /** Texts the page hands over and does not draw: the choices of a list that is closed. */
    hidden?: string[];
    /** The lines the page can stand in, where the chat is open beside it. Default: all of the picture. */
    place?: Read;
    /** The same picture read at other sizes, each the lines of `place`. */
    again?: Read[];
  },
): PictureProof {
  const out: PictureProof = {
    wrong: [],
    open: [],
    proven: [],
    details: {},
    once: [],
  };
  const say = (to: "wrong" | "open", said: Said[]) => {
    for (const s of said) {
      out[to].push(s.text);
      if (s.detail !== undefined) out.details[s.text] = s.detail;
    }
  };
  if (read === undefined) {
    out.open.push(
      "the picture was not read (no text reader on this machine): overlap, cut-off text and the page in the picture are not proven",
    );
    return out;
  }
  const lines = read.lines.filter((l) => l.text.trim() !== "");
  const top = plain(
    lines
      .filter((l) => l.y < read.height * 0.118)
      .map((l) => l.text)
      .join(" "),
  );
  const first = textsInPicture(o.place ?? read, o.words, o.hidden, o.all);
  const { judged } = first;
  const looked = secondLook(
    first,
    o.words,
    o.again ?? [],
    o.hidden,
    o.all,
    o.place ?? read,
  );
  const { covered, dotted, once } = looked;
  // A wrapped text whose next line lies below the page's edge is not cut: it is further down than the window shows.
  const under = looked.cut.filter((w) => goesOnBelow(o.place ?? read, w));
  const cut = looked.cut.filter((w) => !under.includes(w));
  const unseen = [...looked.unseen, ...under];
  out.once = once;
  const gone = cut.length + covered.length + unseen.length;
  // Small letters over a line are read wrongly more often ("Sn1p's Loq" for "Ship's Log"). Where the page's own texts
  // are in the picture the page is the right one, and the header may then have one wrong letter in every four.
  const itsTexts = judged.length >= 5 && gone / judged.length < 0.2;
  // The reader takes a "&" in small letters for another sign ("Grilling d Spec"): it may be read as any one.
  const heads = o.head.includes("&")
    ? [o.head, ...ANY_SIGN.map((c) => o.head.replaceAll("&", c))]
    : [o.head];
  const headed = heads.some(
    (h) =>
      nearIn(top, plain(h)) ||
      (itsTexts && nearIn(loose(top), loose(plain(h)), { per: 4 })),
  );
  if (!headed)
    out.wrong.push(
      `the picture's header does not say "${o.head}": the picture is of another page`,
    );
  else out.proven.push(`the picture's header says "${o.head}"`);
  say("wrong", sayCovered(covered));
  say("wrong", sayDotted(dotted));
  // A long page holds more below the window's edge than in it: with its header read and 20 of its texts there, it is
  // the right page, and what is not there is said as not shown (unproven).
  const longPage = headed && judged.length - gone >= 20;
  if (judged.length >= 3 && gone / judged.length > 0.4 && !longPage)
    say("wrong", [
      {
        text: "the picture shows too few of the page's texts: it is not a picture of the words that were read",
        detail: `${judged.length - gone} of ${judged.length}`,
      },
    ]);
  else {
    if (cut.length) say("wrong", sayCut(cut));
    else out.proven.push("no text of the page is cut off in the picture");
    say("open", sayUnseen(unseen));
    if (unseen.length > 0 && unseen.length <= FEW_UNSEEN) out.missed = unseen;
    if (judged.length >= 3)
      out.proven.push(
        `the picture shows ${judged.length - gone} of the page's ${judged.length} texts`,
      );
  }
  if (lines.length < 12 && judged.length < 3)
    say("open", [
      {
        text: "the picture holds fewer than 12 lines of text and the page fewer than 3 texts: too little to tell it from an empty page",
        detail: `${lines.length} lines`,
      },
    ]);

  // One finding for each place, named by the text the window drew there: the reader makes other letters of it each time.
  // A place where no drawn text is known again has the sentence without a name, which no named place excuses.
  const drawnAt = (...read: string[]) =>
    [...new Set([...o.words, ...o.all])]
      .filter((w) => {
        const p = plain(w);
        return p.length >= 8 && read.some((r) => nearIn(plain(r), p));
      })
      .sort((a, b) => b.length - a.length || (a < b ? -1 : 1))[0];
  const over = new Map<string, string[]>();
  const seenAtOnce = read.whole ?? lines;
  seenAtOnce.forEach((first, i) => {
    for (const second of seenAtOnce.slice(i + 1)) {
      const a = withoutIcon(first, second);
      const b = withoutIcon(second, first);
      const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ix <= 2 || iy <= 2) continue;
      if (ix * iy <= 0.25 * Math.min(a.w * a.h, b.w * b.h)) continue;
      // One text the reader gave twice, whole and in part, is one text.
      const [pa, pb] = [plain(a.text), plain(b.text)];
      if (pa.length < 4 || pb.length < 4) continue;
      if (nearIn(pa, pb) || nearIn(pb, pa)) continue;
      // The two lines of one wrapped text, whose boxes the reader draws into each other: the upper and then the lower
      // are one text the window drew ("Write the getting-started" over "page", on the plan's map).
      const [upper, lower] = a.y <= b.y ? [pa, pb] : [pb, pa];
      if (
        Math.abs(a.y - b.y) > 0.4 * Math.min(a.h, b.h) &&
        twoLinesOfOne(upper, lower, [...o.words, ...o.all])
      )
        continue;
      const at = drawnAt(a.text, b.text);
      // The rows of a list whose ids take two lines and touch the next row's: one fault of the list. In which rows the
      // reader's boxes meet is chance.
      const ends = (s: string) => /^(\S\s)?\s*\d\.\S{2}\.\S{3}$/.test(s.trim());
      const begins = (s: string) => /^(\S\s)?\s*P\d+\.SS\d+\.SH\b/.test(s);
      const wrapped =
        ((ends(a.text) && begins(b.text)) ||
          (ends(b.text) && begins(a.text))) &&
        o.words.some((w) => /^P\d+\.SS\d+\.SH\d+\.T\d+\.TG\d+$/.test(w.trim()));
      const text = wrapped
        ? "texts lie over each other in the picture: the ids that take two lines, and the rows beside them"
        : `texts lie over each other in the picture${at === undefined ? "" : `, at "${short(withoutFigures(at))}"`}`;
      over.set(text, [
        ...(over.get(text) ?? []),
        `"${a.text.trim()}" and "${b.text.trim()}"`,
      ]);
    }
  });
  if (over.size)
    say(
      "wrong",
      [...over]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([text, pairs]) => ({ text, detail: pairs.join("; ") })),
    );
  else out.proven.push("no text lies over another");
  return out;
}

/** The times of day in a text, "22:20" or "22:20:03". */
const TIME = /\b([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b/g;
const secondsOf = (m: RegExpMatchArray): number =>
  Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0);

/**
 * `line` with each time that is at most a minute from one of `w`'s written as `w` has it. The words are taken a moment
 * after the picture was drawn, and a clock ticks on between the two ("read Mac 22:19:57" in the picture, 22:20:03 in
 * the words): that is the same text. Whether a time can be right is proveNumbers' matter.
 */
function atTimeOf(w: string, line: string): string {
  const times = [...w.matchAll(TIME)];
  if (times.length === 0) return line;
  return line.replace(TIME, (...m) => {
    const at = m as unknown as RegExpMatchArray;
    const same = times.find((t) => {
      if ((t[3] === undefined) !== (at[3] === undefined)) return false;
      const apart = Math.abs(secondsOf(t) - secondsOf(at));
      return Math.min(apart, 86400 - apart) <= 60;
    });
    return same?.[0] ?? (at[0] as string);
  });
}

/**
 * Every text a part drew is looked for in the picture, whatever its length. A text may wrap, so it is looked for in
 * runs of its words. One that is not there is either cut (the picture shows its beginning, with dots or without:
 * red), or not shown at all: covered by another text, crushed, off the edge, or further down than the window shows.
 * The picture cannot tell those apart, so that is NOT PROVEN, never green.
 */
export function textsInPicture(
  read: Read,
  words: string[],
  hide: string[] = [],
  /** Every text of the window, of every part: an end that two texts share is not one text under another. */
  every: string[] = words,
): {
  judged: string[];
  cut: string[];
  covered: string[];
  /** Lines of the picture cut with dots, each with the text it is the beginning of. */
  dotted: string[];
  unseen: string[];
} {
  // The lines at a piece's edge only answer whether a text is cut or not shown. Whether it is covered is judged
  // without them: a piece can read whole what the picture as a whole shows under another text.
  if (read.inner !== undefined) {
    const { inner, ...rest } = read;
    const all = textsInPicture(rest, words, hide, every);
    const { covered } = textsInPicture(
      { ...rest, texts: inner },
      words,
      hide,
      every,
    );
    const others = (w: string) => !covered.includes(w);
    return {
      ...all,
      cut: all.cut.filter(others),
      covered,
      unseen: all.unseen.filter(others),
    };
  }
  const lines = read.lines.filter((l) => l.text.trim() !== "");
  // Every reading's texts: a text one reading left out, another found.
  const text = plain((read.texts ?? lines.map((l) => l.text)).join(" "));
  const textLoose = loose(text);
  const strict = { per: 8, ends: true };
  const inPic = (s: string) =>
    nearIn(text, s, strict) || nearIn(textLoose, loose(s), strict);
  // A text is shown whole where one line of one reading holds all of it; or where it wraps, or the reader split its
  // line: then its words, in runs, stand in lines that follow each other, each next one on the same row to the right
  // or below with its box under the one before. Words found anywhere else in the picture are not the text: a title
  // cut to "Show the deli" is not whole because the chat beside it says "the delivery date" (the third review).
  const each = [
    ...new Set((read.texts ?? lines.map((l) => l.text)).map(plain)),
  ];
  const inOne = (hay: string, s: string) =>
    nearIn(hay, s, strict) || nearIn(loose(hay), loose(s), strict);
  const boxed = [...lines, ...(read.whole ?? [])].map((l) => ({
    ...l,
    p: plain(l.text),
  }));
  type Boxed = (typeof boxed)[number];
  const follows = (a: Boxed, b: Boxed): boolean => {
    const sameRow =
      Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) >
      0.5 * Math.min(a.h, b.h);
    if (sameRow) return b.x >= a.x + a.w - 4 && b.x - (a.x + a.w) < 12 * a.h;
    const below = b.y > a.y && b.y - (a.y + a.h) < 2.5 * Math.max(a.h, b.h);
    const under = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0;
    // A wrapped text begins its next line at its box's left edge: not to the right of where the line above ends.
    return below && (under || Math.abs(b.x - a.x) < 3 * a.h);
  };
  const shown = (w: string): boolean => {
    const p = plain(w);
    if (each.some((t) => inOne(t, p) || wholeButLetters(t, p))) return true;
    if (
      w.search(TIME) >= 0 &&
      (read.texts ?? lines.map((l) => l.text)).some((t) =>
        inOne(plain(atTimeOf(w, t)), p),
      )
    )
      return true;
    if (!read.lines.some((l) => l.w > 0)) return inPic(p);
    return inRuns(p);
  };
  /** The text's words in lines that follow each other: it wraps, or the reader split its line in two boxes. */
  const inRuns = (p: string, exact = false): boolean => {
    const t = p.split(" ");
    if (t.length < 2) return false;
    // From word i, after the line `from`: the longest run a following line holds, then the rest.
    const rest = (i: number, from: Boxed | undefined, few: number): boolean => {
      if (i >= t.length) return true;
      for (let j = t.length; j > i; j--) {
        const run = t.slice(i, j).join(" ");
        for (const l of boxed) {
          // One short run at most, for it may be found anywhere; but a line that is nothing else is that run ("Other"
          // over "options").
          const short = run.length < 8 && l.p !== run ? 1 : 0;
          if (few + short > 1) continue;
          if (from && (l === from || !follows(from, l))) continue;
          // The last line of a wrapped text, which every box misreads and another pass read letter for letter
          // ("waits for vour do_" for "waits for your go.", task P30.SS2.SH1.T14): the box says where it stands.
          const readRight = () =>
            Boolean(from) &&
            j === t.length &&
            run.length >= 8 &&
            each.includes(run) &&
            nearIn(l.p, run, { per: 6 });
          if (exact ? !l.p.includes(run) : !inOne(l.p, run) && !readRight())
            continue;
          if (rest(j, l, few + short)) return true;
        }
      }
      return false;
    };
    return rest(0, undefined, 0);
  };
  const hidden = new Set(hide.map(plain));
  const judged = [...new Set(words.map((w) => w.trim()))].filter(
    (w) =>
      plain(w).length >= 4 &&
      !hidden.has(plain(w)) &&
      !/<run folder>|<withheld>/.test(w),
  );
  const gone = judged.filter((w) => !shown(w));
  // The beginning of a text, and no more: its box cut it.
  // A line of the picture that ends in the first letters of the text: with dots after them, or stopping in the middle
  // of a word, or holding at least half of the text. A label that happens to be the text's first words is not that.
  // Nor is a line that holds another text of the window whole: "Starfleet Command" is no beginning of "commander · …".
  const drawn = [...new Set([...words, ...every].map(plain))].filter(
    (q) => q.length >= 5,
  );
  // The reader takes 1, l and i for each other, and gives the dots behind a cut id as one ("cmd-pl.ss." for "cmd-p1.ss…").
  const like = (s: string) => s.replace(/[il|]/g, "1").replace(/o/g, "0");
  const cutId = (l: string) => {
    const t = like(plain(l));
    return (
      /^\S*[a-z0-9]\.$/i.test(l.trim()) &&
      t.length >= 5 &&
      drawn.some((q) => q.length > t.length + 1 && like(q).startsWith(t))
    );
  };
  const endsInMoreOf = (lead: string, p: string, k: number) =>
    drawn.some((q) => {
      if (q === p) return false;
      for (let j = Math.min(lead.length, q.length - 1); j > k; j--)
        if (lead.endsWith(q.slice(0, j))) return true;
      return false;
    });
  const leads = lines.map((l) => {
    const lead = plain((l.text.split(/…|\.{2,}/)[0] as string).trim());
    return {
      at: l,
      dots: /…|\.{2,}/.test(l.text) || cutId(l.text),
      lead,
      are: drawn.filter((q) => fewApart(lead, q)),
    };
  });
  // A row hands its text over whole and in parts ("#P1.SS1.SH1.T1 Write the notes" and "Write the notes"), and which of
  // the two a cut line is taken for goes by where the reader begins the line: it is said of the longer one.
  const longest = (w: string): string =>
    gone
      .filter((q) => plain(q).endsWith(` ${plain(w)}`))
      .sort((a, b) => b.length - a.length)[0] ?? w;
  // The reader boxed a whole row in two: a box that goes on from this one, on its row, ends another text that begins
  // as this one does. The row is that text, read whole, and no cut start of one that is not in the picture.
  const goesOn = (l: (typeof lines)[number], lead: string, p: string) => {
    const begun = drawn.filter(
      (q) => q !== p && like(q).startsWith(like(lead)),
    );
    return (
      begun.length > 0 &&
      boxed.some((m) => {
        const end = l.x + l.w;
        if (m.x <= l.x || m.x > end + 2 * l.h || m.x + m.w <= end) return false;
        if (Math.min(l.y + l.h, m.y + m.h) - Math.max(l.y, m.y) <= 0)
          return false;
        const rest = like(m.p.replace(/^[^a-z0-9]+/i, ""));
        return rest.length >= 5 && begun.some((q) => like(q).endsWith(rest));
      })
    );
  };
  const cutAsRead = gone.filter((w) => {
    const p = plain(w);
    return leads.some(({ at, dots, lead, are }) => {
      if (!dots && are.some((q) => q !== p)) return false;
      if (!dots && goesOn(at, lead, p)) return false;
      for (let k = Math.min(lead.length, p.length - 1); k >= 5; k--) {
        if (!like(lead).endsWith(like(p.slice(0, k)))) continue;
        // The line is the beginning of another text, and only its last word is this one's first.
        if (
          k < lead.length &&
          drawn.some(
            (q) =>
              q !== p &&
              q.length > lead.length &&
              nearIn(q.slice(0, lead.length), lead),
          )
        )
          return false;
        // The line ends in more of another text ("2 working in sample…"): it is that one that is cut, not this.
        if (endsInMoreOf(lead, p, k)) return false;
        return dots || p[k] !== " " || k >= p.length / 2;
      }
      return false;
    });
  });
  const cut = [...new Set(cutAsRead.map(longest))];
  // The end of a text, after letters that are not its beginning, on one line of the picture: something is drawn over
  // its beginning. (Two texts on each other are read as one line of mixed letters, not as two boxes.) A text that
  // wraps, or begins above what is shown, has its end at the start of a line: that is not this.
  // The letters before that end must be mixed up, not the text's own beginning with a letter read wrongly: at least
  // three wrong, and more than one in four. Looked for in every text the picture does not show letter for letter.
  const all = (read.whole ?? lines).map((l) => plain(l.text));
  const others = [...new Set([...words, ...every].map(plain))];
  const covered = judged.filter((w) => {
    if (cut.includes(w)) return false;
    const p = plain(w);
    // A text that stands whole in the picture is not covered (the third review: both Map rows were red for one).
    // Not by letters read nearly right in one line, though: that is what a text over another looks like.
    // One letter in twenty is less than that.
    if (
      text.includes(p) ||
      inRuns(p, true) ||
      each.some((t) => wholeButLetters(t, p))
    )
      return false;
    const least = Math.max(12, Math.ceil(p.length / 2));
    for (let k = p.length - 6; k >= least; k--) {
      const tail = p.slice(-k);
      const head = p.slice(0, p.length - k);
      if (others.some((q) => q !== p && q.includes(tail.trim()))) return false;
      for (const t of all) {
        const at = t.indexOf(tail);
        if (at < 4) continue;
        const before = t.slice(Math.max(0, at - head.length), at);
        let wrong = head.length - before.length;
        for (let i = 0; i < before.length; i++)
          if (
            loose(before[before.length - 1 - i] as string) !==
            loose(head[head.length - 1 - i] as string)
          )
            wrong++;
        // The longest end that is there decides: its beginning is mixed up, or only read a little wrongly.
        return wrong >= 3 && wrong > head.length / 4;
      }
    }
    return false;
  });
  // A line of the picture that ends in dots after the first letters of a text, where the window handed the text over
  // whole: its box cut it, though the same text may stand whole elsewhere in the picture ("This f..." for
  // "This fleet"). A text the window itself shortened or ends in dots is not that.
  // Only this part's own texts: another part's cut text is said of that part, so the frame's is the frame's.
  const whole = [...new Set(words)].filter((w) => !/…|\.{3}/.test(w));
  const own = [...words, ...every].filter((w) => /…|\.{3}/.test(w)).map(plain);
  const dotted: string[] = [];
  // A piece the reader hardly trusts ("CPU 2......." at 0.3) beside a surer line of the same picture that has the whole
  // text at the same place: a text that is cut can be read whole nowhere there. Where a text stands in a line is reckoned
  // from its letters.
  const surerWhole = (l: ReadLine, upTo: string, w: string) => {
    const named = w.toLowerCase();
    let k = Math.min(upTo.length, named.length);
    while (k > 0 && !upTo.toLowerCase().endsWith(named.slice(0, k))) k--;
    if (k === 0) return false;
    const placed = (m: { x: number; w: number; text: string }, i: number) =>
      m.x + (m.w * i) / m.text.length;
    const from = placed({ ...l, text: l.text.trim() }, upTo.length - k);
    return boxed.some((m) => {
      const i = m.text.toLowerCase().indexOf(named);
      return (
        i >= 0 &&
        m.sure > l.sure &&
        Math.abs(m.y + m.h / 2 - (l.y + l.h / 2)) < 0.5 * Math.min(m.h, l.h) &&
        Math.abs(placed(m, i) - from) < 2 * Math.min(m.h, l.h)
      );
    });
  };
  // The dots may stand in the middle of a line, before the next text on it, and the reader gives two dots or three.
  for (const l of [...(read.whole ?? []), ...lines]) {
    const t = l.text.trim();
    for (const m of t.matchAll(/[A-Za-z0-9](?:\.*…[.…]*|\.{2,})(?=\s|$)/g)) {
      const upTo = t.slice(0, (m.index ?? 0) + 1);
      const lead = plain(upTo);
      if (lead.length < 4 || own.some((q) => q.includes(lead.slice(-8))))
        continue;
      // The chat field's own hint, which the window does not hand over: its dots are part of it.
      if (/^message the (team|first mate)$/.test(lead)) continue;
      // The beginning of another part's text ("3 requests · through StarFleet…" is no cut "Starfleet Command"): it is
      // said of that part.
      const begins = (w: string) => {
        const p = plain(w);
        return p.length > lead.length && nearIn(p.slice(0, lead.length), lead);
      };
      if (every.some(begins) && !whole.some(begins)) continue;
      const found = whole.find((w) => {
        const p = plain(w);
        // Four letters are enough where the line is nothing else ("samp..."); after other words, six: the end of
        // a field's hint ("Message the team…") is the first word of many texts.
        for (let k = Math.min(lead.length, p.length - 1); k >= 4; k--)
          if (lead.endsWith(p.slice(0, k)))
            return (
              (k === lead.length ||
                (k >= 6 && lead[lead.length - k - 1] === " ")) &&
              !endsInMoreOf(lead, p, k)
            );
        return false;
      });
      const of = found === undefined ? undefined : longest(found);
      // Said already, where the text is nowhere whole in the picture; and once for each text.
      const tail = ` (of "${short(of ?? "")}")`;
      if (
        of !== undefined &&
        !cut.includes(of) &&
        !surerWhole(l as ReadLine, upTo, of) &&
        !dotted.some((d) => d.endsWith(tail))
      )
        dotted.push(`${upTo}…${tail}`);
    }
  }
  return {
    judged,
    cut,
    covered,
    dotted,
    unseen: gone.filter(
      (w) => !cut.includes(w) && !cutAsRead.includes(w) && !covered.includes(w),
    ),
  };
}

/**
 * The cut and covered texts of one reading, held against the same picture read again at other sizes (`again`). The reader
 * makes the same mistake each time in the same pixels, and another size gives it other pixels: a text that is whole in
 * EVERY one of them was read wrongly the first time, and is named in `once`. A text that is cut, covered or not found in any
 * one of them stays a finding, and without a second look every one does.
 */
/**
 * Whether the reading shows `w` only as a first line at the page's bottom edge: every line that begins it ends at the end
 * of a word and lies within one and a half line heights of the edge (`Read.foot`), where the next line would be below.
 */
function goesOnBelow(read: Read, w: string): boolean {
  const { foot } = read;
  if (foot === undefined) return false;
  const p = plain(w);
  const starts = read.lines.filter((l) => {
    const t = plain(l.text);
    return t.length >= 20 && p.startsWith(`${t} `);
  });
  return (
    starts.length > 0 && starts.every((l) => foot - (l.y + l.h) <= 1.5 * l.h)
  );
}

export function secondLook(
  first: {
    cut: string[];
    covered: string[];
    dotted: string[];
    unseen?: string[];
  },
  words: string[],
  again: Read[],
  hide: string[] = [],
  every: string[] = words,
  /** The first reading itself, to know where its cut lines stand. */
  read?: Read,
): {
  cut: string[];
  covered: string[];
  dotted: string[];
  once: string[];
  /** The texts of `first.unseen` that no larger reading has whole, and that are not cut in every one. */
  unseen: string[];
} {
  const once: string[] = [];
  // A text this short is a name or a number ("P1.2.1"), which the reader now and then ends in dots.
  const SHORT_NAME = 12;
  // The reader also stops half way along a row it could read at another size. A text that is really cut can never be
  // read whole at its own place, so the text itself, every letter of it, read there at any size beats a size that reads
  // it cut. A whole copy elsewhere, or another text that begins the same, shows nothing.
  const readWholeThere = (w: string): boolean => {
    const p = plain(w);
    // A line that is wholly another text of the window (a template's name over its row) is that text, not this one's start.
    const others = new Set(every.map(plain).filter((q) => q !== p));
    const starts = (read?.lines ?? []).filter((l) => {
      const t = plain(l.text);
      // Only what textsInPicture takes for a cut: it stops in a word, or holds at least half of the text.
      return (
        t.length >= 5 &&
        t !== p &&
        p.startsWith(t) &&
        (p[t.length] !== " " || t.length >= p.length / 2) &&
        !others.has(t)
      );
    });
    return (
      starts.length > 0 &&
      starts.every((l) =>
        again.some((r) => {
          const k = r.width / (read as Read).width;
          return r.lines.some(
            (m) =>
              Math.abs(m.x / k - l.x) < 2 * l.h &&
              Math.abs(m.y / k - l.y) < l.h &&
              plain(m.text).includes(p),
          );
        }),
      )
    );
  };
  const wholeIn = (r: Read, w: string): boolean => {
    const t = textsInPicture(r, [w], hide, every);
    return (
      t.judged.length > 0 &&
      t.cut.length + t.covered.length + t.dotted.length + t.unseen.length === 0
    );
  };
  const wholeInAll = (w: string): boolean =>
    again.length > 0 && again.every((r) => wholeIn(r, w));
  // A text the first reading missed: small letters on a dark ground, which the reader takes for others at the picture's
  // own size ("orking inis fleet • sample snop plan"). One larger reading that has it whole shows that it is there and
  // not cut; cut, it must be in every one, for nothing was seen of it before.
  const missed = (first.unseen ?? []).filter(
    (w) => !again.some((r) => wholeIn(r, w)),
  );
  const cutIn =
    missed.length === 0
      ? []
      : again.map((r) => {
          const { cut } = textsInPicture(r, words, hide, every);
          return cut.filter((w) => !goesOnBelow(r, w));
        });
  const cutInAll = missed.filter(
    (w) => cutIn.length > 0 && cutIn.every((cut) => cut.includes(w)),
  );
  const keep = (what: string) => (w: string) => {
    if (!wholeInAll(w)) return true;
    once.push(`"${short(w)}" was read as ${what}`);
    return false;
  };
  const cutOnce = keep("cut off");
  const stillCut = (w: string): boolean => {
    if (!readWholeThere(w)) return cutOnce(w);
    once.push(`"${short(w)}" was read as cut off`);
    return false;
  };
  // A short name ("P1.2.1" on the chat's strip, task P30.SS2.SH1.T14) that one reading of a size took for cut while
  // an enlarged one reads it whole as often as the page draws it: none of those drawn is cut.
  const readWholeEachTime = (w: string): boolean => {
    const p = plain(w);
    const drawn = Math.max(1, words.filter((x) => x === w).length);
    return (
      w.length <= SHORT_NAME &&
      again.some(
        (r) => r.lines.filter((l) => plain(l.text) === p).length >= drawn,
      )
    );
  };
  return {
    cut: [...first.cut.filter(stillCut), ...cutInAll],
    unseen: missed.filter((w) => !cutInAll.includes(w)),
    covered: first.covered.filter(keep("covered at its beginning")),
    dotted: first.dotted.filter((d) => {
      const of = / \(of "([\s\S]*)"\)$/.exec(d)?.[1];
      const w = words.find((x) => short(x) === of);
      if (w !== undefined && readWholeEachTime(w)) {
        once.push(`"${short(w)}" was read as cut off`);
        return false;
      }
      return w === undefined || cutOnce(w);
    }),
    once,
  };
}

/** A sentence that is the same in every run, and beside it what is not. */
export interface Said {
  text: string;
  detail?: string;
}
/**
 * A number nothing is held against, without its figures: "66 GB / 96 GB" is "# GB / # GB". It is not proven whatever it
 * says, and it says something else in the next run. An id keeps its digits ("P1.SS2"), and so does a row's pattern.
 */
export const withoutFigures = (open: string): string =>
  open.startsWith('the row "')
    ? open
    : open.replace(/(?<![A-Za-z\d.])\d[\d.,:]*/g, "#");
/** `how`: the text as the picture shows it, where that was read. A count in it is in the detail, not in the sentence. */
const eachText = (
  list: string[],
  say: (w: string) => string,
  how: (w: string) => string | undefined = () => undefined,
): Said[] => {
  const by = new Map<string, Said>();
  for (const w of [...new Set(list)].sort()) {
    const named = short(withoutFigures(w));
    const text = say(named);
    if (by.has(text)) continue;
    const detail = [
      ...(named === short(w) ? [] : [`"${short(w)}"`]),
      ...[how(w)].filter((s) => s !== undefined),
    ].join("; ");
    by.set(text, { text, ...(detail ? { detail } : {}) });
  }
  return [...by.values()];
};
/**
 * One finding for each text whose beginning only is in the picture: a line for one text excuses no other. Whether the
 * reader saw the dots behind it is chance (they are three pixels), so that is in the detail.
 */
const cutOff = (w: string) =>
  `a text is cut off in the picture, only its beginning is shown: "${w}"`;
export const sayCut = (cut: string[]): Said[] => eachText(cut, cutOff);
/** One finding for each text whose end is in the picture and whose beginning is under something else. */
export const sayCovered = (covered: string[]): Said[] =>
  eachText(
    covered,
    (w) =>
      `texts lie over each other in the picture: the end of a text is shown and its beginning is covered: "${w}"`,
  );
/** One finding for each text the picture cuts with dots. `dotted`: what the picture reads, and the text it is of. */
export const sayDotted = (dotted: string[]): Said[] => {
  const by = new Map<string, string>();
  for (const d of dotted) {
    const m = /^([\s\S]*) \(of "([\s\S]*)"\)$/.exec(d);
    by.set(m?.[2] ?? d, m?.[1] ?? d);
  }
  return eachText(
    [...by.keys()],
    cutOff,
    (of) => `the picture reads "${by.get(of)}"`,
  );
};
/** So few texts of one part are the reader's own misses (a small label over a line), and which they are is chance. */
export const FEW_UNSEEN = 2;
/** The one finding for texts that are not in the picture at all: which they are differs with the height of a list. */
export const sayUnseen = (unseen: string[]): Said[] =>
  unseen.length <= FEW_UNSEEN
    ? []
    : [
        {
          text: "the picture does not show every text that was drawn (covered, crushed, off the edge, or further down than the window shows), so cut text is not checked for those",
          detail: `${unseen.length}: ${[...unseen]
            .sort()
            .map((w) => `"${short(w)}"`)
            .join(", ")}`,
        },
      ];

/** A long text, shortened for a finding: the finding names it, the report's words hold all of it. */
const short = (w: string) => (w.length > 60 ? `${w.slice(0, 57)}…` : w);

/** Letters the reader takes for each other: "CREW OO" for "CREW 00", "shl" for "sh1", "SH1.11" for "SH1.T1". */
const loose = (s: string) =>
  s
    .replace(/ /g, "")
    .replace(/[ilt|]/g, "1")
    .replace(/o/g, "0");
