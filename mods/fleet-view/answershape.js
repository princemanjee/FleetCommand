// The shape of an agent's answer in the chat (task P30.SS2.SH4.T10). An answer copied from a turn is one message with the
// lines it was written with (src/chat-text.ts answerText); here is what the chat needs to show it as it was written: the
// Markdown for a TextView, with a table that does not fit written as rows of name and value, and the pieces an older
// fleetctl cut an answer into joined again. Pure (no UI imports), so the tests use it as it is.
//
// The words are an agent's: they are shown and nothing in them runs. A picture is not fetched, HTML stands as typed, and a
// link opens only on a click (selectable.js answerView).

/** An older fleetctl cut an answer into ledger lines of at most this many characters (lib.js CHAT_LINE_MAX). */
const PIECE_MAX = 480;
/** The pieces were written within this time of each other. */
const PIECE_MS = 60 * 1000;

/**
 * Whether `b` is the next piece of the answer that ended with `a`: the cut was made where the next word had no room, so it
 * can be told from two messages.
 */
function follows(a, b) {
  const n = a.text.length;
  if (n < PIECE_MAX / 2 || n > PIECE_MAX || a.text.includes("\n") || b.text.length > PIECE_MAX) return false;
  const word = /^\S*/.exec(b.text)[0].length;
  const gap = Date.parse(b.ts) - Date.parse(a.ts);
  return n + 1 + word > PIECE_MAX && gap >= 0 && gap <= PIECE_MS;
}

/**
 * `events` (oldest first) with the pieces of one answer as one message: the first piece's id and time, `pieces` the ids of
 * all of them. The owner's own lines stay as they are. `threads` false: the list does not know its threads.
 */
export function joinPieces(events, { threads = true } = {}) {
  const last = new Map(); // from, to and thread -> { at: place in `out`, end: the last piece }
  const out = [];
  let joined = false;
  for (const e of events) {
    if (e?.type !== "message" || e.from === "ty" || typeof e.text !== "string") { out.push(e); continue; }
    const key = `${e.from}|${e.to}|${threads ? e.thread : ""}`, was = last.get(key);
    if (was && follows(was.end, e)) {
      const head = out[was.at];
      out[was.at] = { ...head, text: `${head.text} ${e.text}`, pieces: [...(head.pieces ?? [head.id]), e.id] };
      was.end = e;
      joined = true;
      continue;
    }
    last.set(key, { at: out.length, end: e });
    out.push(e);
  }
  return joined ? out : events;
}

/** `text` on one line without the marks of bold and code, for a row or a notice that has room for one. */
export const oneLine = (text) => String(text ?? "").replace(/\*\*(?=\S)(.+?)\*\*/g, "$1").replace(/`([^`\n]+)`/g, "$1").replace(/\s+/g, " ").trim();

const MARKS = /[\n`*_#|>~<[\]\\]|https?:|^\s*(?:[-+]|\d+[.)])\s/;
/** Whether `text` reads the same with and without Markdown. */
export const isPlain = (text) => !MARKS.test(text);

const FENCE = /^\s*(`{3,}|~{3,})/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const HEADING = /^\s{0,3}#{1,6}\s/;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const QUOTE = /^\s*>/;
const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const BOX = /^\s*[┌├└│]/;

const cellsOf = (line) => line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim());
const isTable = (lines, i) => lines[i].includes("|") && String(lines[i + 1] ?? "").includes("-") && SEPARATOR.test(lines[i + 1])
  && cellsOf(lines[i]).length === cellsOf(lines[i + 1]).length;
/** How many characters of a cell are seen. */
const seen = (cell) => cell.replace(/\*\*|`|\\(?=\|)/g, "").length;

/** What Markdown would do to an agent's words and the terminal does not: fetch a picture, lose a path's backslash, strike words out. */
const safe = (line) => line.split(/(`+[^`]*`+)/).map((part, i) => (i % 2 ? part : part
  .replace(/(?<!\\)!\[/g, "\\![")
  .replace(/(?<=[\w:])\\(?=[.$@-])/g, "\\\\")
  .replace(/(?<![~\\])~(?!~)/g, "\\~"))).join("");

/** A table: as one when its columns have room in `cols` characters, else each row as lines of name and value. */
function table(rows, cols) {
  const [head, ...body] = rows.map((r) => r.map(safe));
  const n = head.length;
  const width = head.reduce((sum, h, c) => sum + 3 + Math.max(3, seen(h), ...body.map((r) => seen(r[c] ?? ""))), 0);
  const row = (cells) => `| ${Array.from({ length: n }, (_, c) => cells[c] ?? "").join(" | ")} |`;
  if (width <= cols || !body.length) return [row(head), row(head.map(() => "---")), ...body.map(row)];
  return body.map((r) => head.flatMap((h, c) => {
    const name = h.replace(/\*\*/g, ""), value = r[c] ?? "";
    return !value ? [] : [name ? `**${name}:** ${value}` : value];
  }).join("\\\n")).filter(Boolean).join("\n\n").split("\n");
}

/** The rows of a table the terminal drew with lines: what stands between two of them is one row. */
function boxRows(lines) {
  const rows = [];
  let open = null;
  for (const l of lines) {
    if (!/^\s*│/.test(l)) { open = null; continue; }
    const cells = l.trim().replace(/^│/, "").replace(/│$/, "").split("│").map((c) => c.trim().replace(/\|/g, "\\|"));
    if (!open) rows.push((open = cells));
    else cells.forEach((c, i) => { open[i] = [open[i], c].filter(Boolean).join(" "); });
  }
  return rows;
}

function shape(text, cols) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const out = [];
  const gap = () => { if (out.length && out.at(-1).trim()) out.push(""); };
  const block = (rows) => { gap(); out.push(...rows); };
  let after = false; // a table was just written: what follows is not a row of it
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (after && line.trim()) gap();
    after = false;
    const fence = FENCE.exec(line);
    if (fence) {
      do out.push(lines[i++]); while (i < lines.length && !(lines[i].trim().startsWith(fence[1]) && !lines[i].trim().slice(fence[1].length).trim()));
      if (i < lines.length) out.push(lines[i++]);
      continue;
    }
    if (isTable(lines, i)) {
      const rows = [cellsOf(line)];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) rows.push(cellsOf(lines[i]));
      block(table(rows, cols));
      after = true;
      continue;
    }
    if (BOX.test(line)) {
      const from = i;
      while (i < lines.length && BOX.test(lines[i])) i++;
      const rows = boxRows(lines.slice(from, i));
      if (rows.length) block(table(rows, cols));
      after = true;
      continue;
    }
    i++;
    if (!line.trim()) { out.push(""); continue; }
    if (RULE.test(line)) { gap(); out.push(line); continue; }
    const next = lines[i] ?? "";
    const words = !HEADING.test(line) && !QUOTE.test(line);
    const own = !next.trim() || FENCE.test(next) || RULE.test(next) || HEADING.test(next) || QUOTE.test(next) || ITEM.test(next) || BOX.test(next) || isTable(lines, i);
    // The terminal keeps a line break inside a paragraph; Markdown would run the two lines together.
    out.push(words && !own ? `${safe(line).trimEnd()}\\` : safe(line));
    if (words && !ITEM.test(line) && ITEM.test(next) && !/^\s/.test(line) && !/^\s/.test(next)) out.push("");
  }
  return out.join("\n");
}

const KEEP = 4000;
const kept = new Map();
/** The Markdown of `text` for a column of `cols` characters, worked out once for each text and width. */
export function answerMarkdown(text, cols) {
  const had = kept.get(text);
  if (had?.cols === cols) return had.md;
  if (kept.size >= KEEP) kept.clear();
  const md = shape(text, cols);
  kept.set(text, { cols, md });
  return md;
}

/** The width of a letter of the chat's words, in pixels: the font has one width for all of them. */
export const LETTER_PX = 6.2;
/** The pixels of a cell that are not its words. */
export const CELL_PX = 16;
// What would make a list, a heading or a rule of a cell that stands by itself.
const BLOCK_MARK = /^(?:[-+*#>](?=[\s#>]|$)|([-*_=])\1{2,}$)/;
const cellMd = (cell) => cell.replace(BLOCK_MARK, "\\$&").replace(/^(\d+)([.)])(?=\s|$)/, "$1\\$2");
const parts = new Map();
/**
 * The Markdown of `text` in the parts it is drawn in: `{ md }`, or `{ rows, widths }` for a table that fits: the Markdown of
 * each cell, the head first, and each column's width in pixels. A TextView breaks a cell's words at a width it guesses from
 * the number of letters, too small even in a wide column ("Pier" over "1"), so the chat gives the columns their widths.
 */
export function answerParts(text, cols) {
  const md = answerMarkdown(text, cols), had = parts.get(md);
  if (had) return had;
  const out = [], lines = md.split("\n");
  let words = [], fence = null;
  const flush = () => { const s = words.join("\n").replace(/^\n+|\s+$/g, ""); if (s) out.push({ md: s }); words = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], mark = FENCE.exec(line)?.[1];
    if (fence ? line.trim().startsWith(fence) && !line.trim().slice(fence.length).trim() : mark) fence = fence ? null : mark;
    else if (!fence && line.startsWith("| ") && isTable(lines, i)) {
      flush();
      const rows = [cellsOf(line)];
      for (i += 2; i < lines.length && lines[i].startsWith("| "); i++) rows.push(cellsOf(lines[i]));
      i--;
      out.push({
        rows: rows.map((r) => r.map(cellMd)),
        widths: rows[0].map((_, c) => Math.ceil(Math.max(3, ...rows.map((r) => seen(r[c] ?? ""))) * LETTER_PX) + CELL_PX + 2),
      });
      continue;
    }
    words.push(line);
  }
  flush();
  if (parts.size >= KEEP) parts.clear();
  parts.set(md, out);
  return out;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./answershape.js";
import { registerMod } from "./modreg.js";
registerMod("answershape", SELF_MOD);
