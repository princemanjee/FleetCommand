// `bun run check:public`: nothing private reaches the public pages (task P24.SS3.SH1.T6).
//
// The repository and its site are public. This refuses, in everything under docs/ and assets/, in the site's own
// pages and in README.md:
//   - the name of a project registered on this machine, unless it is in ALLOWED_NAMES,
//   - the folder such projects sit in,
//   - the name of a real machine of this fleet, this computer's host name and this user's account name,
//   - a private network address (the examples are 192.0.2.x, 198.51.100.x and 203.0.113.x, RFC 5737); a whole range
//     (`/12`) names no machine and may stand,
//   - an e-mail address that is no example, and the home folder of a named account (/Users/<name>, /home/<name>),
//   - words the owner typed: a quotation said to be the owner's, and any line of the owner's own input files here;
//     in QUOTE_FILES they may stand, since the owner's words are recorded there exactly. A real name inside such a
//     quotation is still refused, unless the quotation is in ALLOWED_QUOTES,
//   - the file name of a session's transcript, and a MemPalace drawer's id,
//   - a folder of this fleet's computers that is not one FleetCommand itself makes or documents (KNOWN_FOLDERS).
// A path of a file in this repository (test/<name>.test.ts) may hold a machine's name: it is the file's own name.
// The real names are read from this machine's fleet home when it runs and are never written down here, so what it
// knows depends on the machine: `--fleet` also asks every machine this one reaches. A refused line is named by file,
// line and kind of name; the name itself is not printed (`--show` prints it, for the person fixing it).
//
// Pictures: the whole repository is looked through, not the public pages alone (scripts/public-pictures.ts). Every
// picture's content is listed in scripts/public-pictures.json with the file in this repository that made it, or why it
// may be public. One that is new, changed or gone is refused until
// `bun scripts/public-names.ts --list <maker, or why> <picture>...` lists it. The text a picture carries as text (an
// SVG's words, a PNG's text chunks) is read here each time; the words drawn in it are read with tesseract when it is
// listed, and without tesseract nothing is listed. A look at the picture edge to edge is still yours to take.
//
// To add a kind of private text, add a line to TEXT_RULES; a kind of real name, to privateNames.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { getFleetHome } from "../src/fleet-home.ts";
import { isPrivatePage } from "./private-files.ts";
import {
  type Found,
  isPicture,
  type Listed,
  PICTURE_LIST,
  pageHash,
  pictureKind,
  pictureProblem,
  picturesIn,
  readList,
  sha256,
  writeList,
} from "./public-pictures.ts";

/**
 * Registered projects the public pages may name: this product, the public tools it works with or was built from, and
 * the address the site is served from. Keep it short; a project of the owner's never goes here.
 */
export const ALLOWED_NAMES = [
  "FleetCommand",
  "OmniRoute",
  "MemPalace",
  "REA",
  "firstmate",
  "cloudroom",
  "princerehman.com",
];

/** Names many machines give themselves, and the containers scripts/linux-containers.ts makes: not private. */
const GENERIC_MACHINES =
  /^(local|localhost|this-computer|windows|macos|linux|mac|pc|fleet|demo|fc-(arch|debian|fedora|kali|rocky|ubuntu|ubuntu-x64))$/i;

/** docs/, assets/, the site's own pages and the repository's front page. */
const PUBLIC =
  /^(docs\/|assets\/|_data\/|_includes\/|_layouts\/|_config\.yml$|README\.md$|[^/]+\.(md|html)$)/;
/** Where the owner's decisions are recorded in the owner's own words (docs/supervisor-contract.md orders it). */
const QUOTE_FILES =
  /^(CHANGELOG\.md|docs\/(decisions\.md|development\.md|adr\/[^/]+\.md))$/;
/**
 * The owner's exact words that hold a real name and stay as typed, by the start of their SHA-256 (the check prints it).
 * Only the owner or the First Mate adds one: the name in it is then public on purpose.
 */
export const ALLOWED_QUOTES: string[] = [
  "be33fec5727e33f1",
  "e59119c114ee70a0",
];
const FONT = /\.(ttf|otf|woff2?)$/i;

/** The entries `_config.yml` keeps off the site, or none when it has no such list. */
export function siteExcludes(config: string): string[] {
  const at = config.search(/^exclude:\s*$/m);
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of config.slice(at).split("\n").slice(1)) {
    const m = /^\s+-\s+(?:"([^"]+)"|'([^']+)'|(.*?))\s*(?:\s#.*)?$/.exec(l);
    const name = m?.[1] ?? m?.[2] ?? m?.[3];
    if (name) out.push(name.normalize("NFC"));
    else if (/^\S/.test(l) && !l.startsWith("#")) break;
  }
  return out;
}

/**
 * README.md and CHANGELOG.md are not on the site but count: one is the repository's front page, and the other gives
 * each release its notes (scripts/publish-release.ts).
 */
export const isPublic = (file: string, excluded: string[] = []): boolean =>
  PUBLIC.test(file) &&
  (/^(README|CHANGELOG)\.md$/.test(file) ||
    !excluded.includes(file.normalize("NFC")));

export type NameKind =
  | "project name"
  | "project folder"
  | "machine name"
  | "account name";

export interface PrivateName {
  kind: NameKind;
  name: string;
}

export interface Finding {
  file: string;
  line: number;
  what: string;
  /** The private text itself; printed only with --show. */
  text?: string;
}

const PRIVATE_ADDRESS =
  /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|169\.254)\.\d{1,3}\.\d{1,3}(?![\d.]*\d)(?:\/\d{1,2}(?!\d))?/g;
/** A private IPv6 address (fc00::/7 and link-local); a range such as fd7a:115c:a1e0::/48 names no machine. */
const PRIVATE_IPV6 =
  /(?<![\w:.])(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f])(?::[0-9a-f]{0,4}){2,7}(?:\/\d{1,3})?/gi;
/** A machine's name on a tailnet, and the name macOS gives a Mac after its user. */
const TAILNET_NAME = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net\b/gi;
const MAC_NAME =
  /\b(?!My-)[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*-(?:MacBook(?:-Pro|-Air)?|iMac|Mac-mini|Mac-Studio|Mac-Pro)(?:-\d+)?\.local\b/giu;
const VOLUME = /\/Volumes\/(?!Macintosh HD\b)[\p{L}\p{N}_][^\s`"'/<>|)\]]*/gu;

/** A whole range (a network's own address with its mask) names no machine; one machine's address with a mask does. */
const isRange = (hit: string): boolean => {
  const [ip = "", mask] = hit.split("/");
  if (mask === undefined || Number(mask) > 31) return false;
  const n = ip.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
  return n % 2 ** (32 - Number(mask)) === 0;
};

/** The name Windows gives a computer by itself: seven or eight signs after the dash. In small letters a digit tells it from words ("desktop-publish"). */
const WINDOWS_NAME =
  /\b(?:(?:LAPTOP|DESKTOP)-[A-Z0-9]{7,8}|(?:laptop|desktop)-(?=[a-z]*\d)[a-z0-9]{7,8})\b/g;

/** An e-mail address; the example domains, the made-up machines and a code host's own "git@" may stand. */
const EMAIL =
  /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;
const EXAMPLE_EMAIL =
  /^git@|@(?:[\w-]+\.)*(?:example(?:\.(?:com|org|net))?|test|invalid)$|@my-(?:mac|pc|laptop)(?:\.local)?$|\.(?:png|jpe?g|webp|svg|gif)$/i;

/**
 * A session's transcript, as Claude Code and Codex name it, or an id a line says is a session's. Any other UUID may
 * stand; an id of one repeated digit is an example.
 */
const UUID = "(?!([0-9a-f])\\1{7}-)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const SESSION = new RegExp(
  `\\brollout-\\d{4}-\\d{2}-\\d{2}T[\\w-]+|\\b${UUID}(?=\\.jsonl)|(?<=(?:session|transcript|conversation|resume)[^.;|]{0,40})\\b${UUID.replace("\\1", "\\2")}\\b`,
  "gi",
);
/** A MemPalace drawer's id ends in a long hash; an example's (drawer_example_notes_0001) does not. */
const DRAWER = /\bdrawer_\w*?[0-9a-f]{16,}\b/gi;

/** The first folders a page may name: the systems' own, and those FleetCommand and its tools make or suggest. */
export const KNOWN_FOLDERS = [
  "C:/Code/FleetCommand",
  "C:/Code/<",
  "C:/fc-work",
  "C:/fleet-demo",
  "C:/fleetctl-release",
  "C:/Program",
  "C:/Program Files",
  "C:/ProgramData",
  "C:/Users/<",
  "C:/Windows",
  "C:/shots",
  "~/.",
  "~/<",
  "~/AppData",
  "~/Applications",
  "~/bin",
  "~/fc-release-check",
  "~/Desktop",
  "~/Downloads",
  "~/Code/FleetCommand",
  "~/Code/<",
  "~/Documents/GitHub/FleetCommand",
  "~/Documents/GitHub/<",
  "~/FleetCommand",
  "~/fleetctl-release",
  "~/Library",
];
/** Folder names that say nothing about whose computer it is: a path made only of these is an example. */
const PLAIN_FOLDER =
  /^(projects?|work|code|src|repos?|dev|demo|examples?|(my-)?(app|project|repo)|build|data|notes|te?mp)$/;
/** A drive's or the home folder's path. A space belongs to it when a capital follows and the path goes on after. */
const FOLDER =
  /(?<![\w/:.])(?:[A-Za-z]:(?:\\{1,2}|\/)|~\/)\p{L}[^\s`"'|*?,;:()\]]*(?: [\p{Lu}\p{N}][^\s`"'|*?,;:()\]\\/]*(?=[ \\/])(?:[\\/][^\s`"'|*?,;:()\]]*)?)*/gu;
/** The home folder of a named account; the placeholders and the shared folder may stand. */
const HOME_FOLDER =
  /(?<![\p{L}\p{N}_.~}/-])\/(?:Users|home)\/(?!(?:me|you|user|name|username|owner|fleet|Shared)(?![\p{L}\p{N}_-]))[\p{L}\p{N}_][\p{L}\p{N}._-]*/gu;
/** The same on Windows, written without its drive (\Users\x) or as a Unix shell writes it (/c/Users/x). */
const WINDOWS_HOME =
  /(?:(?<![\p{L}\p{N}_.~}-])(?:\/mnt)?\/[a-z]\/Users\/|(?<![:\\\p{L}\p{N}])\\{1,2}Users\\{1,2})(?!(?:me|you|user|name|username|owner|fleet|Shared|Public)(?![\p{L}\p{N}_-]))[\p{L}\p{N}_][\p{L}\p{N}._-]*/giu;
const placeOf = (s: string) =>
  s
    .replace(/\\+/g, "/")
    .replace(/[/.]+$/, "")
    .toLowerCase();
/** Known: under one of KNOWN_FOLDERS, or a folder on the way to one. */
export function knownFolder(path: string): boolean {
  // A built page's search index runs a sentence's next words on ("~/Documents/GitHub Fleet Home").
  const [first = "", ...rest] = path.split(" ");
  if (rest.length && !/[\\/]/.test(rest.join(" ")) && knownFolder(first))
    return true;
  const p = placeOf(path);
  if (
    p
      .split("/")
      .slice(1)
      .every((s) => PLAIN_FOLDER.test(s))
  )
    return true;
  return KNOWN_FOLDERS.some((k) => {
    const known = k.toLowerCase();
    if (/[<.]$/.test(known))
      return p.startsWith(known) || known.startsWith(`${p}/`);
    return (
      p === known || p.startsWith(`${known}/`) || known.startsWith(`${p}/`)
    );
  });
}

/** One kind of private text that needs no knowledge of this machine. */
interface TextRule {
  what: string;
  find: RegExp;
  /** A hit that may stand. */
  allow?: (hit: string) => boolean;
  /** Looked for in the words drawn in a picture too. A made-up fleet's folders are drawn there, so folders are not. */
  drawn?: boolean;
  /** A publish refuses it too, in the commit and in the built site. */
  publish?: boolean;
  /** A name: it may stand in an allowed quotation, in a test file's own name and, the author's, on the author pages. */
  named?: boolean;
}

/** The About and Creator pages, as written and as built: the owner's public name as author stays on them. */
const AUTHOR_PAGE = /^(about|creator)(\.md|\.html|\/index\.html)$/;
const AUTHOR = /Prince Rehman Manjee/g;
/** Words that hold a name and mean someone else. */
const NOT_THE_OWNER = /The Little Prince/g;
const CODE_FILE = /\b(?:test|dev|src|scripts|mods)\/[\w./-]*\.(?:ts|js)\b/g;

/** The line without what a name may stand in. */
function unnamed(file: string, l: string): string {
  let out = l.replace(CODE_FILE, "").replace(NOT_THE_OWNER, "");
  if (AUTHOR_PAGE.test(file)) out = out.replace(AUTHOR, "");
  for (const q of quotesIn(l))
    if (ALLOWED_QUOTES.includes(sha256(q).slice(0, 16)))
      out = out.replace(q, "");
  return out;
}

/** The kinds of private text. A new kind is one more line here. */
export const TEXT_RULES: TextRule[] = [
  {
    what: "private network address",
    find: PRIVATE_ADDRESS,
    allow: isRange,
    drawn: true,
    publish: true,
  },
  {
    what: "machine name made by Windows",
    find: WINDOWS_NAME,
    drawn: true,
    publish: true,
  },
  // Written down, unlike the registered names: these must be refused on a machine whose fleet home knows none.
  {
    what: "the owner's name",
    find: /(?<![A-Za-z0-9])(?:prince?|manjee)(?![A-Za-z0-9])/gi,
    publish: true,
    named: true,
  },
  {
    what: "machine name of this fleet",
    find: /(?<![A-Za-z0-9])(?:rog(?![A-Za-z0-9])|mac[-_ ]?studio)/gi,
    publish: true,
    named: true,
  },
  {
    what: "private network address",
    find: PRIVATE_IPV6,
    allow: (m) => /::\/\d+$/.test(m),
    publish: true,
  },
  { what: "machine name on a tailnet", find: TAILNET_NAME, publish: true },
  { what: "machine name of a Mac", find: MAC_NAME, publish: true },
  { what: "folder of a real computer", find: VOLUME, publish: true },
  { what: "session file or id", find: SESSION, drawn: true },
  { what: "memory drawer id", find: DRAWER, drawn: true },
  {
    what: "folder of a real computer",
    find: FOLDER,
    allow: knownFolder,
    publish: true,
  },
  { what: "folder of a real computer", find: HOME_FOLDER, publish: true },
  { what: "folder of a real computer", find: WINDOWS_HOME, publish: true },
  {
    what: "e-mail address",
    find: EMAIL,
    allow: (m) => EXAMPLE_EMAIL.test(m),
    drawn: true,
    publish: true,
  },
];

/** A line with the characters a link hides behind codes ("%C3%A9", "%20") written out. */
const uncoded = (l: string): string =>
  l.replace(/(?:%[0-9a-f]{2})+/gi, (c) => {
    try {
      return decodeURIComponent(c);
    } catch {
      return c;
    }
  });

/** A line as it is read: codes written out, and a space that does not break counted as a space. */
const asRead = (l: string): string =>
  uncoded(l.normalize("NFC")).replace(
    /&nbsp;|&#160;|[\u00a0\u2007\u202f]/g,
    " ",
  );

/** What the rules find in one line of `file`. */
const ruled = (l: string, rules = TEXT_RULES, file = "") =>
  rules.flatMap((r) =>
    [...(r.named ? unnamed(file, l) : l).matchAll(r.find)]
      .filter((m) => !r.allow?.(m[0]))
      .map((m) => ({ what: r.what, text: m[0] })),
  );

const PUBLISH_RULES = () => TEXT_RULES.filter((r) => r.publish);
const PUBLISHED_TEXT = /\.(md|html?|ya?ml|json|txt|css|js|xml|sh|ps1|cmd)$/i;
/** A library's own code is not ours. */
const MINIFIED = /\.min\.(js|css)$/i;

/**
 * A line of a built page as it is shown: a tag ends a path, and "<" written as a code is "<", so that the example
 * folders ("C:/Users/<name>") are seen for what they are. What a tag holds is still read.
 */
const asShown = (l: string): string =>
  l
    .replace(/<\/?[a-z][^<>]*>/gi, " | $& | ")
    .replace(/\\u003c/gi, "<")
    .replace(/\\u003e/gi, ">")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

/** What a publish refuses in one file's text: by the rules above, and the names this machine knows. */
export function findPublished(
  file: string,
  text: string,
  names: PrivateName[] = [],
): Finding[] {
  if (!PUBLISHED_TEXT.test(file) || MINIFIED.test(file)) return [];
  const rules = PUBLISH_RULES();
  const res = names.map((n) => ({ what: `real ${n.kind}`, find: matcher(n) }));
  const page = /\.(html?|json|js|xml)$/i.test(file);
  return text.split("\n").flatMap((whole, i) => {
    const l = asRead(page ? asShown(whole) : whole);
    return [...ruled(l, rules, file), ...ruled(unnamed(file, l), res)].map(
      (f) => ({ ...f, file, line: i + 1 }),
    );
  });
}

/** What a commit message may not carry, by the same rules as the public pages. Git's own comment lines are left out. */
export function findInMessage(
  message: string,
  names: PrivateName[],
  inRepo: (path: string) => boolean = () => false,
): Finding[] {
  const text = (message.split(/^# -+ >8 -+$/m)[0] ?? "")
    .split("\n")
    .map((l) => (l.startsWith("#") ? "" : l))
    .join("\n");
  return [
    ...findPrivate("COMMIT_MSG", text, names, inRepo),
    ...findPrivateText("COMMIT_MSG", text),
  ];
}

/** The owner named, then a word or mark that brings in what was said. */
const OWNER =
  /\b(?:(?:owner|fleet admiral)(?:'s)?\b.*?(?::|,|\(|\b(?:said|says?|ask(?:ed|s)?|wrote|typed|ordered|answer(?:ed)?|report(?:ed)?|words?|order|rule|request|quot\w+)\b)|his (?:own )?words\b)/i;
/** The quotations of three words or more in a line. */
const quotesIn = (l: string): string[] =>
  [...l.matchAll(/"([^"]{8,})"|\u201c([^\u201d]{8,})\u201d/g)]
    .map((m) => m[1] ?? m[2] ?? "")
    .filter((q) => /^[^\s<>]/.test(q) && q.trim().split(/\s+/).length >= 3);
/** Quotations a line says are the owner's own words: the owner is named shortly before the quotation. */
export function ownerQuotes(l: string): string[] {
  return quotesIn(l).filter((q) => {
    const at = l.indexOf(q);
    return OWNER.test(l.slice(Math.max(0, at - 80), at));
  });
}
/**
 * The owner's quotations in a text, line by line: those a line gives as the owner's, and the block quotation or list
 * right after a line that brings them in ("... words, quoted exactly:").
 */
function quotesByLine(text: string): string[][] {
  let block = false;
  return text.split("\n").map((l) => {
    const quotes = ownerQuotes(l);
    if (/^\s*>\s*\S/.test(l)) {
      if (block) quotes.push(l.replace(/^\s*>\s*/, ""));
    } else if (block && /^\s*[-*]\s/.test(l)) {
      for (const q of quotesIn(l)) if (!quotes.includes(q)) quotes.push(q);
    } else if (l.trim() && !/^\s*>/.test(l))
      block =
        /\bquoted exactly\b.*:\s*$/i.test(l) ||
        (OWNER.test(l) && /\b(?:words|quoted|said|wrote)\b.*:\s*$/i.test(l));
    return quotes;
  });
}
const plainWords = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Text that is private whatever this machine knows: the owner's words, session files, drawers and folders. */
export function findPrivateText(
  file: string,
  text: string,
  typed: string[] = [],
): Finding[] {
  const out: Finding[] = [];
  const said = typed.map(plainWords);
  const theirs = quotesByLine(text);
  const mayQuote = QUOTE_FILES.test(file);
  text.split("\n").forEach((l, i) => {
    const say = (what: string, t: string) =>
      out.push({ file, line: i + 1, what, text: t });
    for (const r of ruled(asRead(l), TEXT_RULES, file)) say(r.what, r.text);
    if (mayQuote) return;
    const quotes = theirs[i] ?? [];
    for (const q of quotes) say("the owner's own words", q);
    if (said.length && !quotes.length) {
      const p = ` ${plainWords(l)} `;
      const hit = said.find((s) => p.includes(` ${s} `));
      if (hit) say("the owner's own words", hit);
    }
  });
  return out;
}

/**
 * What the owner typed in one input. A decision's `choice` is the text of the button pressed, which FleetCommand wrote:
 * it is left out, also where FleetView puts it before the typed words in `text` ("<choice>. <words>").
 */
function typedIn(input: Record<string, unknown> | null): string[] {
  const { kind, choice, words, text } = input ?? {};
  const own = [text];
  if (kind === "decision" && typeof choice === "string" && choice) {
    own[0] = words;
    if (typeof text === "string" && text !== choice)
      own.push(
        text.startsWith(`${choice}. `) ? text.slice(choice.length + 2) : text,
      );
  }
  return own.filter((t) => typeof t === "string");
}

/** The lines the owner typed that this machine's fleet home keeps (five words or more), read when the check runs. */
export function typedHere(home: string): string[] {
  const dir = join(home, "owner-inputs");
  if (!existsSync(dir)) return [];
  const out = new Set<string>();
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".jsonl")))
    for (const l of readFileSync(join(dir, f), "utf8").split("\n")) {
      let own: string[] = [];
      try {
        own = typedIn(JSON.parse(l));
      } catch {}
      for (const text of own)
        for (const part of text.split(/\n|(?<=[.!?])\s/))
          if (plainWords(part).split(" ").length >= 5) out.add(part);
    }
  return [...out];
}

const quoted = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * How a name is looked for: as a whole word. A name that is an ordinary word ("Harbour") counts only written the same
 * way; one with a capital inside, a digit or a mark ("HarbourShop", "harbour-pc") counts in any case.
 */
export function matcher(n: PrivateName): RegExp {
  const slashes = quoted(n.name.normalize("NFC").replace(/\\/g, "/")).replace(
    /\//g,
    "[\\\\/]{1,2}",
  );
  const plain = /^[A-Za-z]?[a-z]+( [A-Za-z]?[a-z]+)*$/.test(n.name);
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${slashes}(?![\\p{L}\\p{N}])`,
    plain && n.kind === "project name" ? "gu" : "giu",
  );
}

const REPO_PATH = /\b(?:test|dev|src|scripts|mods)\/[\w./-]*\w/g;

/** The private text in one file's text. */
export function findPrivate(
  file: string,
  text: string,
  names: PrivateName[],
  inRepo: (path: string) => boolean = () => false,
  allowed: string[] = ALLOWED_QUOTES,
): Finding[] {
  const out: Finding[] = [];
  const res = names.map((n) => ({ kind: n.kind, re: matcher(n) }));
  const theirs = QUOTE_FILES.test(file) ? quotesByLine(text) : [];
  text.split("\n").forEach((whole, i) => {
    const l = asRead(whole).replace(REPO_PATH, (p) => (inRepo(p) ? "" : p));
    let own = l;
    const say = (what: string, text: string) =>
      out.push({ file, line: i + 1, what, text });
    // The owner's words stay as typed; a real name in them is still said, unless that quotation is allowed.
    for (const quote of theirs[i] ?? []) {
      const q = uncoded(quote).normalize("NFC");
      const id = sha256(quote).slice(0, 16);
      own = own.replace(q, "");
      if (allowed.includes(id)) continue;
      for (const { kind, re } of res)
        for (const m of q.matchAll(re))
          say(`real ${kind} in the owner's words (quotation ${id})`, m[0]);
    }
    for (const { kind, re } of res)
      for (const m of own.matchAll(re)) say(`real ${kind}`, m[0]);
  });
  return out;
}

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const TEMPORARY = /[\\/](te?mp|T|scratchpad|fc-live-[^\\/]*)[\\/]/i;

/** The private names among these registry entries, machine names and account names. */
export function privateNames(o: {
  projects: { name?: unknown; path?: unknown }[];
  machines: unknown[];
  users?: unknown[];
}): PrivateName[] {
  const allowed = new Set(ALLOWED_NAMES.map((n) => n.toLowerCase()));
  const out = new Map<string, PrivateName>();
  const add = (kind: NameKind, name: string) =>
    out.set(`${kind}\0${name}`, { kind, name });
  for (const p of o.projects) {
    if (typeof p.name !== "string" || p.name.length < 3) continue;
    const path = typeof p.path === "string" ? p.path : "";
    if (TEMPORARY.test(path)) continue; // a test's own spacedock
    if (!allowed.has(p.name.toLowerCase())) add("project name", p.name);
    const parent = path.replace(/[\\/]+[^\\/]+[\\/]*$/, "");
    if (/[\\/][^\\/]+[\\/]/.test(parent) || /^[A-Za-z]:[\\/]\w/.test(parent))
      add("project folder", parent);
  }
  for (const m of o.machines) {
    if (typeof m !== "string") continue;
    const n = m.replace(/\.local$/i, "");
    if (n.length >= 3 && !GENERIC_MACHINES.test(n)) add("machine name", n);
  }
  for (const u of o.users ?? [])
    if (
      typeof u === "string" &&
      u.length >= 4 &&
      !/^(root|admin|user|fleet|owner|runner|ubuntu)$/i.test(u)
    )
      add("account name", u);
  return [...out.values()];
}

/** What this machine's fleet home knows. A machine with no fleet home still knows its own name and account. */
export function namesHere(home: string): PrivateName[] {
  const list = readJson(join(home, "spacedocks.json"));
  const settings = readJson(join(home, "settings.json")) as Record<
    string,
    unknown
  > | null;
  const members = readJson(join(home, "fleet-members.json")) as {
    members?: { name?: unknown }[];
  } | null;
  let user: string | undefined;
  try {
    user = userInfo().username;
  } catch {}
  return privateNames({
    projects: Array.isArray(list) ? list : [],
    machines: [
      hostname(),
      settings?.name,
      settings?.fleet_name,
      settings?.sector,
      ...(members?.members ?? []).map((m) => m?.name),
    ],
    users: [user],
  });
}

/** What this machine cannot check, in plain words: with no registered project known, their names pass unseen. */
export function notChecked(home: string): string | null {
  const list = readJson(join(home, "spacedocks.json"));
  return Array.isArray(list) && list.length
    ? null
    : "The project names could not be checked: this machine's fleet home lists no project. Run it on a machine that has them.";
}

/** The names every machine this one reaches knows (`--fleet`): its registered projects and host name. */
function namesOfFleet(): PrivateName[] {
  const ask = (a: string[]) => {
    const r = spawnSync("fleetctl", a, {
      encoding: "utf8",
      timeout: 60_000,
      windowsHide: true,
    });
    try {
      return JSON.parse(r.stdout);
    } catch {
      return null;
    }
  };
  const fleets = (ask(["fleet", "ls", "--json"])?.fleets ?? []) as {
    name: string;
    local?: boolean;
  }[];
  return fleets
    .filter((f) => !f.local && !GENERIC_MACHINES.test(f.name))
    .flatMap((f) =>
      privateNames({
        projects: ask(["--fleet", f.name, "spacedock", "ls", "--json"]) ?? [],
        machines: [
          f.name,
          ask(["--fleet", f.name, "sector", "here", "--json"])?.host,
        ],
      }),
    );
}

/** The text a picture carries as text: an SVG's own, a PDF's, a PNG's text chunks, a JPEG's or WebP's comments. */
export function textLayer(bytes: Buffer): string {
  const kind = pictureKind(bytes);
  if (kind === "svg")
    return bytes.toString("utf8").replace(/<\/?[a-z][^>]*>/gi, " ");
  const out: string[] = [];
  if (kind === "pdf") {
    const raw = bytes.toString("latin1");
    out.push(raw);
    for (const m of raw.matchAll(/stream\r?\n/g)) {
      const from = m.index + m[0].length;
      const to = raw.indexOf("endstream", from);
      try {
        out.push(inflateSync(bytes.subarray(from, to)).toString("latin1"));
      } catch {} // an image, or a stream packed another way
    }
  } else if (kind === "png") {
    for (let at = 8; at + 12 <= bytes.length; ) {
      const n = bytes.readUInt32BE(at);
      const type = bytes.toString("latin1", at + 4, at + 8);
      if (/^(tEXt|iTXt|eXIf)$/.test(type))
        out.push(bytes.toString("utf8", at + 8, at + 8 + n));
      at += 12 + n;
    }
  } else if (kind === "webp") {
    for (let at = 12; at + 8 <= bytes.length; ) {
      const type = bytes.toString("latin1", at, at + 4);
      const n = bytes.readUInt32LE(at + 4);
      if (/^(EXIF|XMP )$/.test(type))
        out.push(bytes.toString("utf8", at + 8, at + 8 + n));
      at += 8 + n + (n % 2);
    }
  } else if (kind === "jpeg") {
    for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff; ) {
      const mark = bytes[at + 1] as number;
      if (mark === 0xda) break;
      const n = bytes.readUInt16BE(at + 2);
      if (mark === 0xfe || (mark >= 0xe1 && mark <= 0xef))
        out.push(bytes.toString("utf8", at + 4, at + 2 + n));
      at += 2 + n;
    }
  }
  return out.join("\n");
}

/** What is wrong with the picture list: a picture whose content it does not know, and an entry that names nothing here. */
export function pictureProblems(
  pictures: Found[],
  listed: Listed[],
  exists: (file: string) => boolean,
): Finding[] {
  const out: Finding[] = [];
  const say = (file: string, what: string) => out.push({ file, line: 0, what });
  for (const p of pictures) {
    const what = pictureProblem(p, listed);
    if (what) say(p.file, what);
  }
  const have = new Set(pictures.map((p) => p.sha256));
  const files = new Set(pictures.map((p) => p.file));
  for (const l of listed) {
    // One whose file is here with other content is said above, as changed.
    if (!have.has(l.sha256) && !files.has(l.file))
      say(l.file, `listed in ${PICTURE_LIST} but gone`);
    if (l.made_by ? !exists(l.made_by) : !l.why)
      say(l.file, "the list names no file here that made it, and no reason");
  }
  return out;
}

/** The words drawn in a picture, read with tesseract (twice its size when small); null when it cannot be read here. */
export function drawnWords(path: string): string | null {
  const has = (p: string) =>
    spawnSync(p, ["--version"], { windowsHide: true }).error === undefined;
  if (!has("tesseract")) return null;
  const tmp = mkdtempSync(join(tmpdir(), "fc-words-"));
  try {
    let from = path;
    if (has("ffmpeg")) {
      from = join(tmp, "p.png");
      const r = spawnSync(
        "ffmpeg",
        ["-y", "-loglevel", "error", "-i", path, "-frames:v", "1"].concat([
          "-vf",
          "scale='if(lt(iw,3000),iw*2,iw)':-2",
          from,
        ]),
        { windowsHide: true },
      );
      if (r.status !== 0) from = path;
    }
    const r = spawnSync("tesseract", [from, "-", "--psm", "11"], {
      encoding: "utf8",
      timeout: 120_000,
      windowsHide: true,
    });
    return r.status === 0 ? r.stdout : null;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The files git holds or would add (never an ignored one, such as the generated manuals site). */
export function repoFiles(root: string): string[] {
  const r = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 << 20, windowsHide: true },
  );
  if (r.status !== 0) throw new Error(`git ls-files: ${r.stderr}`);
  return [...new Set(r.stdout.split("\0"))]
    .filter(
      (f) =>
        f &&
        lstatSync(join(root, f), { throwIfNoEntry: false })?.isFile() === true,
    )
    .sort();
}

/** Everything private or unlisted on the public pages of the repository at `root`. */
export function checkPublic(
  root: string,
  names: PrivateName[],
  typed: string[] = [],
): Finding[] {
  const out: Finding[] = [];
  const pictures: Found[] = [];
  const list = readList(root);
  const config = join(root, "_config.yml");
  const excluded = existsSync(config)
    ? siteExcludes(readFileSync(config, "utf8"))
    : [];
  for (const file of repoFiles(root)) {
    const bytes = readFileSync(join(root, file));
    pictures.push(...picturesIn(file, bytes));
    if (isPrivatePage(file, bytes, list.pages))
      out.push({ file, line: 0, what: "the private question set" });
    if (!isPublic(file, excluded)) continue;
    out.push(
      ...[
        ...findPrivate(file, file, names),
        ...findPrivateText(file, file),
      ].map((f) => ({
        ...f,
        line: 0,
        what: `${f.what} in the file name`,
      })),
    );
    if (FONT.test(file)) continue;
    const text = isPicture(file, bytes)
      ? textLayer(bytes)
      : bytes.toString("utf8");
    out.push(
      ...findPrivate(file, text, names, (p) => existsSync(join(root, p))),
      ...findPrivateText(file, text, typed),
    );
  }
  out.push(
    ...pictureProblems(pictures, list.pictures, (f) =>
      existsSync(join(root, f)),
    ),
  );
  return out;
}

const line = (f: Finding, show: boolean) =>
  `  ${f.file}${f.line ? `:${f.line}` : ""}: ${f.what}${show && f.text ? ` (${f.text})` : ""}`;

/**
 * `--list <maker, or why> <picture>...`: put these pictures in the list, their drawn words read first. A text file
 * stands for the pictures inside it. Without a way to read the drawn words, nothing is listed. `namesOk` says why the
 * names drawn in these may stand (`--names-ok "<why>"`, for the program's own built-in words); the list keeps it.
 */
export function listPictures(
  root: string,
  from: string,
  files: string[],
  names: PrivateName[],
  words: (path: string) => string | null = drawnWords,
  namesOk = "",
): Finding[] {
  const no = (file: string, what: string): Finding => ({ file, line: 0, what });
  const made = existsSync(join(root, from));
  if (made && NOT_A_MAKER.test(from))
    return [no(from, "say first what made the pictures, or why they may stay")];
  if (!made && !/\S\s+\S/.test(from))
    return [no(from, "no such file here, and no reason in words")];
  const list = readList(root);
  const by = new Map(list.pictures.map((l) => [l.sha256, l]));
  let pages = list.pages;
  const bad: Finding[] = [];
  for (const given of files) {
    const file = given.replace(/\\/g, "/").replace(/^\.\//, "");
    const path = join(root, file);
    if (existsSync(path) && isPrivatePage(file, readFileSync(path), [])) {
      // The question page, known by its content: the made-up one has the real one's name.
      pages = pages.filter((p) => p.file !== file);
      pages.push({ file, sha256: pageHash(readFileSync(path)), why: from });
      continue;
    }
    const found = existsSync(path) ? picturesIn(file, readFileSync(path)) : [];
    if (!found.length) bad.push(no(file, "no picture here"));
    for (const p of found) {
      const svg = pictureKind(p.bytes) === "svg";
      const drawn = svg ? "" : wordsOf(p, path, words);
      if (drawn === null) {
        bad.push(
          no(file, "its drawn words could not be read (install tesseract)"),
        );
        continue;
      }
      const text = `${textLayer(p.bytes)}\n${drawn}`;
      const said = [
        ...(namesOk ? [] : findPrivate(file, text, names)),
        ...text
          .split("\n")
          .flatMap((l) => ruled(l, DRAWN_RULES).map((f) => ({ ...f, file }))),
      ];
      if (said.length) {
        bad.push(
          ...said.map((f) => ({
            ...f,
            line: 0,
            what: `${f.what} in the picture`,
          })),
        );
        continue;
      }
      for (const [k, l] of by) if (l.file === file && !p.inside) by.delete(k);
      by.set(p.sha256, {
        file,
        sha256: p.sha256,
        ...(made ? { made_by: from } : { why: from }),
        words: svg ? "text" : "tesseract",
        ...(namesOk ? { names_ok: namesOk } : {}),
      });
    }
  }
  const have = new Set(
    repoFiles(root).flatMap((f) =>
      picturesIn(f, readFileSync(join(root, f))).map((p) => p.sha256),
    ),
  );
  writeList(root, {
    pages,
    pictures: [...by.values()].filter((l) => have.has(l.sha256)),
  });
  return bad;
}
const NOT_A_MAKER = /\.(png|jpe?g|webp|gif|mp4|ico)$/i;
const DRAWN_RULES = TEXT_RULES.filter((r) => r.drawn);
/** A picture's drawn words; one that stands inside a text file is written out first. */
function wordsOf(
  p: Found,
  path: string,
  words: (path: string) => string | null,
): string | null {
  if (!p.inside) return words(path);
  const tmp = mkdtempSync(join(tmpdir(), "fc-inside-"));
  try {
    const out = join(tmp, "picture");
    writeFileSync(out, p.bytes);
    return words(out);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const args = process.argv.slice(2);
  const show = args.includes("--show");
  const names = [
    ...namesHere(getFleetHome()),
    ...(args.includes("--fleet") ? namesOfFleet() : []),
  ];
  // The commit-msg hook (.githooks/commit-msg).
  const message = args.indexOf("--message");
  if (message >= 0) {
    const found = findInMessage(
      readFileSync(args[message + 1] ?? "", "utf8"),
      names,
      (p) => existsSync(join(root, p)),
    );
    if (found.length) {
      console.error("Commit refused: the message holds private text:");
      for (const f of found) console.error(line(f, show));
      console.error("Use a made-up name. See docs/what-not-to-commit.md.");
    }
    process.exit(found.length ? 1 : 0);
  }
  const ok = args.indexOf("--names-ok");
  const namesOk = ok < 0 ? "" : (args.splice(ok, 2)[1] ?? "");
  const at = args.indexOf("--list");
  const bad =
    at >= 0
      ? listPictures(
          root,
          args[at + 1] ?? "",
          args.slice(at + 2).filter((a) => !a.startsWith("--")),
          names,
          drawnWords,
          namesOk,
        )
      : checkPublic(root, names, typedHere(getFleetHome()));
  const unseen = notChecked(getFleetHome());
  if (unseen) console.error(unseen);
  if (bad.length) {
    console.error(
      `Public pages check failed: ${bad.length} place(s) hold private text or an unlisted picture:`,
    );
    for (const f of bad) console.error(line(f, show));
    console.error(
      "Use a made-up name (my-mac, my-pc, 192.0.2.x). See docs/what-not-to-commit.md. --show prints the text found.",
    );
    process.exit(1);
  }
  console.log(
    at >= 0
      ? `listed in ${PICTURE_LIST}`
      : `Public pages check passed (${names.length} private names of this machine looked for).`,
  );
}
