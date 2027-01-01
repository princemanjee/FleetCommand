// The word census (task P38.SS3.SH1.T1): every place the old word "Task" stands, by file, line and kind.
//
//   bun scripts/word-census.ts                          counts by kind and folder, and the list of what stays
//   bun scripts/word-census.ts --list [<path>...]       every place, as file:line: kind: text
//   bun scripts/word-census.ts --comment-only [<path>...]  the files where only comments are left to change
//   bun scripts/word-census.ts --check <path>... [--comments]
//                                                       fails (1) on prose outside the list of what stays;
//                                                       --comments fails on comments too
//   --at <commit>                                       read the files as that commit has them
//
// Kinds: "stored key" (a value or name programs read), "command" (what is typed), "prose" (words a person reads),
// "comment", "citation" (the word before a ticket number), "record" (a record of the past, by its file).
// The list of what stays is scripts/word-census-stays.json: a path (a folder ends in "/"), the text the line must
// hold if not the whole file stays, and the reason.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import stayList from "./word-census-stays.json";

const KINDS = [
  "stored key",
  "command",
  "prose",
  "comment",
  "citation",
  "record",
] as const;
type Kind = (typeof KINDS)[number];

type Stay = { path: string; text?: string; reason: string };
type Place = {
  file: string;
  line: number;
  kind: Kind;
  text: string;
  stays?: Stay;
};

const stays: Stay[] = stayList.stays;
const root = resolve(import.meta.dir, "..");
const WORD = /\b[Tt]asks?\b/g;
const TICKET = /^["'`]?\s+(?:<id>\s+)?P\d+(?:\.[A-Z]+\d+)*\.T\d+/;
const RECORD =
  /^(?:CHANGELOG\.md$|docs\/decisions\.md$|docs\/adr\/|\.scratch\/|\.fleet\/)/;
const CODE = /\.(?:[cm]?[jt]sx?|json)$/;
const HASH_COMMENTS = /\.(?:ya?ml|toml|sh|ps1|py)$/;

/** A stretch of a file that the language reads as one thing: a string or a comment. */
type Span = {
  from: number;
  to: number;
  as: "string" | "comment" | "regex" | "name";
  node?: ts.Node;
};

/** The strings and comments of a TypeScript, JavaScript or JSON file; anything outside them is code. */
function codeSpans(file: string, text: string): Span[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const spans: Span[] = [];
  const comment = (r: ts.CommentRange) =>
    spans.push({ from: r.pos, to: r.end, as: "comment" });
  const visit = (node: ts.Node) => {
    if (
      node.kind >= ts.SyntaxKind.FirstJSDocNode &&
      node.kind <= ts.SyntaxKind.LastJSDocNode
    )
      return;
    const from = node.getStart(source);
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      const parent = node.parent;
      const isName = ts.isPropertyAssignment(parent) && parent.name === node;
      spans.push({ from, to: node.end, as: isName ? "name" : "string", node });
    } else if (ts.isRegularExpressionLiteral(node)) {
      spans.push({ from, to: node.end, as: "regex" });
    }
    const children = node.getChildren(source);
    if (children.length === 0) {
      ts.getLeadingCommentRanges(text, node.pos)?.forEach(comment);
      ts.getTrailingCommentRanges(text, node.end)?.forEach(comment);
    }
    children.forEach(visit);
  };
  visit(source);
  return spans;
}

/** The comments of a file that is not code; in a document, also its `code spans`. */
function textSpans(file: string, text: string): Span[] {
  const spans: Span[] = [];
  const add = (pattern: RegExp, as: Span["as"]) => {
    for (const m of text.matchAll(pattern))
      spans.push({ from: m.index, to: m.index + m[0].length, as });
  };
  if (HASH_COMMENTS.test(file)) add(/^[ \t]*#.*$/gm, "comment");
  add(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, "comment");
  add(/(?<!`)`[^`\n]+`(?!`)/g, "string");
  return spans;
}

/** The run of characters with no space around the word at `at`, without the punctuation around it. */
function tokenAt(content: string, at: number, length: number): string {
  const before = /[^\s]*$/.exec(content.slice(0, at))?.[0] ?? "";
  const after = /^[^\s]*/.exec(content.slice(at + length))?.[0] ?? "";
  return before + content.slice(at, at + length) + after;
}

const bare = (token: string) =>
  token.replace(/^[.,:;!?()[\]{}"'`*…]+|[.,:;!?()[\]{}"'`*…]+$/g, "");

/** HTML tags blanked, so "Task.</p>" is the word at a sentence's end and not a path. `<task>` is no tag. */
const untagged = (content: string) =>
  content.replace(
    /<\/[a-z][\w-]*>|<[a-z][\w-]*\s+[^<>]*=[^<>]*>|<(?:p|b|i|a|em|li|ul|ol|tr|td|th|br|h[1-6]|div|span|code|small|strong)\s*\/?>/g,
    (tag) => " ".repeat(tag.length),
  );

function isCommand(content: string, at: number, token: string): boolean {
  if (/--tasks?\b|<[^>\s]*\btasks?\b[^>\s]*>|\btasks?\||\|tasks?\b/.test(token))
    return true;
  return /\bfleetctl\s+$/.test(content.slice(0, at));
}

/** `n === 1 ? "task" : "tasks"`: the word alone, and still read by a person. */
function isPlural(node: ts.Node | undefined): boolean {
  const pick = node?.parent;
  if (!pick || !ts.isConditionalExpression(pick)) return false;
  return [pick.whenTrue, pick.whenFalse].every(
    (side) => ts.isStringLiteralLike(side) && /^tasks?$/.test(side.text),
  );
}

/** The kind of a word inside a string of a program. */
function inString(text: string, span: Span, at: number, word: string): Kind {
  const node = span.node as ts.Node;
  const whole =
    ts.isTemplateLiteralToken(node) &&
    !ts.isNoSubstitutionTemplateLiteral(node);
  // A template is one sentence around its ${...}; a line break written as \n separates words.
  const sentence = whole
    ? (ts.isTemplateSpan(node.parent) ? node.parent.parent : node.parent)
        .getText()
        .replace(/\$\{[^}]*\}/g, "_")
    : text.slice(span.from, span.to);
  const raw = text.slice(
    span.from + 1,
    span.to - (text[span.to - 1] === "{" ? 2 : 1),
  );
  const content = untagged(raw.replace(/\\[ntr]/g, "  "));
  const pos = at - span.from - 1;
  const token = tokenAt(content, pos, word.length);
  if (isCommand(content, pos, token)) return "command";
  const alone = !/\s|\\n/.test(sentence.slice(1, -1));
  const name = bare(token);
  if (/[._/\\=:#@]/.test(name) || (alone && name.includes("-")))
    return "stored key";
  if (alone && /^tasks?$/.test(name) && !isPlural(node)) return "stored key";
  return "prose";
}

/** The kind of a word in a document, or inside one of its `code spans`. */
function inText(
  text: string,
  span: Span | undefined,
  at: number,
  word: string,
): Kind {
  const from = span ? span.from + 1 : text.lastIndexOf("\n", at) + 1;
  const newline = text.indexOf("\n", at);
  const to = span ? span.to - 1 : newline < 0 ? text.length : newline;
  const content = untagged(text.slice(from, to));
  const pos = at - from;
  const token = tokenAt(content, pos, word.length);
  if (isCommand(content, pos, token)) return "command";
  const name = bare(token);
  if (/[._/\\=#@]|\w:\w/.test(name)) return "stored key";
  if (
    span &&
    (/^tasks?$/.test(content.trim()) || /^\S*-\S*$/.test(content.trim()))
  )
    return "stored key";
  // A quoted word, or the key of a line of settings.
  if (
    /^tasks?$/.test(word) &&
    /^["']$/.test(text[at - 1] ?? "") &&
    text[at + word.length] === text[at - 1]
  )
    return "stored key";
  if (
    /^tasks?$/.test(word) &&
    /^\s*(?:-\s+)?$/.test(content.slice(0, pos)) &&
    /^\s*[:=]/.test(content.slice(pos + word.length))
  )
    return "stored key";
  return "prose";
}

function placesIn(file: string, text: string): Place[] {
  const words = [...text.matchAll(WORD)];
  if (words.length === 0 || text.includes("\0")) return [];
  const record = RECORD.test(file);
  const code = CODE.test(file);
  const spans = record
    ? []
    : code
      ? codeSpans(file, text)
      : textSpans(file, text);
  const lines = text.split("\n");
  let line = 0;
  let next = 0;
  return words.map((m) => {
    const at = m.index;
    const word = m[0];
    while (next <= at) next += (lines[line++]?.length ?? 0) + 1;
    const span = spans.find((s) => s.from <= at && at < s.to);
    let kind: Kind;
    if (record) kind = "record";
    else if (TICKET.test(text.slice(at + word.length, at + word.length + 60)))
      kind = "citation";
    else if (span?.as === "comment") kind = "comment";
    else if (!code) kind = inText(text, span, at, word);
    else if (span?.as === "string") kind = inString(text, span, at, word);
    else kind = "stored key";
    const full = lines[line - 1] ?? "";
    const stay = stays.find(
      (s) =>
        (s.path.endsWith("/") ? file.startsWith(s.path) : file === s.path) &&
        (s.text === undefined || full.includes(s.text)),
    );
    return { file, line, kind, text: full.trim(), stays: stay };
  });
}

function git(args: string[], input?: string): Buffer {
  const r = spawnSync("git", ["-C", root, ...args], {
    input,
    maxBuffer: 512 * 1024 * 1024,
  });
  if (r.status !== 0)
    throw new Error(`git ${args[0]}: ${r.stderr.toString().trim()}`);
  return r.stdout;
}

/** A path as the list of what stays names it: from the repository's root, or whole when outside it. */
function named(path: string): string {
  const rel = relative(root, path);
  return rel.startsWith("..") ? path : rel.split(sep).join("/");
}

/** The files under `path`: in the repository the ones git knows or would add, elsewhere every file. */
function filesUnder(path: string): string[] {
  if (!existsSync(path)) throw new Error(`no such file or folder: ${path}`);
  if (!statSync(path).isDirectory()) return [path];
  const fromRoot = relative(root, path);
  if (!fromRoot.startsWith("..") && !isAbsolute(fromRoot)) {
    const listed = git([
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      named(path) || ".",
    ]);
    return listed
      .toString()
      .split("\0")
      .filter(Boolean)
      .map((f) => join(root, f))
      .filter((f) => existsSync(f) && statSync(f).isFile());
  }
  return readdirSync(path, { withFileTypes: true }).flatMap((e) =>
    filesUnder(join(path, e.name)),
  );
}

function readNow(paths: string[]): Place[] {
  const files = (paths.length ? paths.map((p) => resolve(p)) : [root]).flatMap(
    filesUnder,
  );
  return [...new Set(files)].flatMap((f) =>
    placesIn(named(f), readFileSync(f, "utf8")),
  );
}

function readAt(commit: string, paths: string[]): Place[] {
  const names = git([
    "ls-tree",
    "-r",
    "-z",
    "--name-only",
    commit,
    "--",
    ...paths,
  ])
    .toString()
    .split("\0")
    .filter(Boolean);
  const out = git(
    ["cat-file", "--batch"],
    names.map((n) => `${commit}:${n}\n`).join(""),
  );
  let from = 0;
  return names.flatMap((name) => {
    const head = out.indexOf("\n", from);
    const size = Number(out.subarray(from, head).toString().split(" ")[2]);
    const text = out.subarray(head + 1, head + 1 + size).toString();
    from = head + size + 2;
    return placesIn(name, text);
  });
}

function folderOf(file: string): string {
  const [first = file, second] = file.split("/");
  if (second === undefined) return first;
  return first === "docs" || first === "mods" ? `${first}/${second}` : first;
}

function byKey(
  places: Place[],
  key: (p: Place) => string,
): Map<string, Place[]> {
  const groups = new Map<string, Place[]>();
  for (const p of places) {
    const group = groups.get(key(p));
    if (group) group.push(p);
    else groups.set(key(p), [p]);
  }
  return groups;
}

const lineCount = (places: Place[]) =>
  new Set(places.map((p) => `${p.file}:${p.line}`)).size;

function counts(places: Place[]): string {
  const folders = byKey(places, (p) => folderOf(p.file));
  const width = Math.max(
    6,
    ...[...folders.keys(), "total"].map((f) => f.length),
  );
  const heads = [...KINDS, "lines", "files"];
  const row = (name: string, of: Place[]) => {
    const cells = [
      ...KINDS.map((k) => lineCount(of.filter((p) => p.kind === k))),
      lineCount(of),
      new Set(of.map((p) => p.file)).size,
    ];
    return [
      name.padEnd(width),
      ...cells.map((c, i) => String(c).padStart(heads[i]?.length ?? 0)),
    ].join("  ");
  };
  const held = places.filter((p) => p.stays);
  return [
    "Lines holding the old word, by folder and kind (a line with two kinds counts under both).",
    "",
    ["folder".padEnd(width), ...heads].join("  "),
    ...[...folders]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([f, of]) => row(f, of)),
    row("total", places),
    "",
    `What stays (scripts/word-census-stays.json), ${lineCount(held)} lines:`,
    ...stays.map((s) => {
      const of = held.filter((p) => p.stays === s);
      return `  ${s.path}${s.text ? ` lines with ${s.text}` : ""} (${lineCount(of)}): ${s.reason}`;
    }),
    "Records of the past stay as written: CHANGELOG.md, docs/decisions.md, docs/adr/, .scratch/, .fleet/.",
  ].join("\n");
}

/** One line of output per line and kind. */
function listed(places: Place[]): string[] {
  const seen = new Map<string, string>();
  for (const p of places) {
    const key = `${p.file}:${p.line}: ${p.kind}`;
    seen.set(
      key,
      `${key}${p.stays ? " (stays)" : ""}: ${p.text.slice(0, 160)}`,
    );
  }
  return [...seen.values()];
}

function main(argv: string[]): number {
  const args = [...argv];
  const flag = (name: string) => {
    const i = args.indexOf(name);
    if (i >= 0) args.splice(i, 1);
    return i >= 0;
  };
  let commit: string | undefined;
  const at = args.indexOf("--at");
  if (at >= 0) commit = args.splice(at, 2)[1];
  const check = flag("--check");
  const comments = flag("--comments");
  const list = flag("--list");
  const commentOnly = flag("--comment-only");
  const unknown = args.find((a) => a.startsWith("--"));
  if (unknown || (check && args.length === 0) || (at >= 0 && !commit)) {
    console.error(
      "usage: bun scripts/word-census.ts [--list | --comment-only | --check [--comments]] [--at <commit>] [<path>...]",
    );
    return 2;
  }
  const places = commit ? readAt(commit, args) : readNow(args);
  if (check) {
    const bad = places.filter(
      (p) =>
        !p.stays && (p.kind === "prose" || (comments && p.kind === "comment")),
    );
    if (bad.length === 0) {
      console.log(
        `word census: no prose holds the old word in ${args.join(" ")}`,
      );
      return 0;
    }
    console.error(listed(bad).join("\n"));
    console.error(
      `word census: ${lineCount(bad)} lines still hold the old word`,
    );
    return 1;
  }
  if (list) console.log(listed(places).join("\n"));
  else if (commentOnly) {
    const left = places.filter(
      (p) => !p.stays && (p.kind === "prose" || p.kind === "comment"),
    );
    for (const [file, of] of byKey(left, (p) => p.file))
      if (of.every((p) => p.kind === "comment")) console.log(file);
  } else console.log(counts(places));
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(`word census: ${(error as Error).message}`);
  process.exitCode = 2;
}
