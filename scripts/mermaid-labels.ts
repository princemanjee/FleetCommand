// Mermaid label check (P10.SS1.SH1.T6, bug B5).
//
// Mermaid 11 runs every flowchart and state-diagram label through `marked` and draws only
// paragraphs, plain text, bold, italic, escapes and inline HTML. Anything else is drawn as the words
// "Unsupported markdown: <kind>" in place of the label: a label that starts with "1. " or "- " is a
// list, "# " a heading, "> " a quote, a URL a link, `x` a code span. This module pulls the labels out
// of each ```mermaid block and lexes them with the same `marked` Mermaid uses, so a label Mermaid
// would refuse fails `bun run docs:pages` instead of shipping to the site.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { marked, type Token } from "marked";

/** The token kinds Mermaid's markdownToHTML draws; any other kind becomes "Unsupported markdown". */
const DRAWN = new Set([
  "paragraph",
  "text",
  "strong",
  "em",
  "space",
  "html",
  "escape",
]);

/** The kinds of token in `label` that Mermaid would draw as "Unsupported markdown", in order. */
export function unsupportedMarkdown(label: string): string[] {
  const bad: string[] = [];
  const visit = (t: Token) => {
    if (!DRAWN.has(t.type)) {
      bad.push(t.type);
      return;
    }
    // markdownToHTML recurses only into paragraph, strong and em; a "text" token's own children
    // are not drawn, so they are not checked.
    if (t.type === "paragraph" || t.type === "strong" || t.type === "em")
      for (const c of (t as { tokens?: Token[] }).tokens ?? []) visit(c);
  };
  for (const t of marked.lexer(label)) visit(t);
  return bad;
}

/** Undo the entity codes Mermaid decodes before it lexes a label (#quot;, &lt; and the like). */
function decode(s: string): string {
  return s
    .replace(/#(\w+);/g, (m, n: string) =>
      /^\d+$/.test(n) ? String.fromCharCode(Number(n)) : m,
    )
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Node shapes of a flowchart, longest opener first, as [open, close]. */
const SHAPES: [string, string][] = [
  ["(((", ")))"],
  ["([", "])"],
  ["[[", "]]"],
  ["[(", ")]"],
  ["((", "))"],
  ["{{", "}}"],
  ["[/", "/]"],
  ["[\\", "\\]"],
  ["[/", "\\]"],
  ["[\\", "/]"],
  ["[", "]"],
  ["(", ")"],
  ["{", "}"],
  [">", "]"],
];

/** Strip one pair of surrounding quotes, and a markdown string's backticks, from a label. */
function unquote(s: string): string {
  let t = s.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1);
  if (t.length >= 2 && t.startsWith("`") && t.endsWith("`")) t = t.slice(1, -1);
  return t;
}

/** Read a node's label starting at `i` (just after its id), or undefined when no shape opens there. */
function shapeAt(
  line: string,
  i: number,
): { label: string; end: number } | undefined {
  for (const [open, close] of SHAPES) {
    if (!line.startsWith(open, i)) continue;
    const start = i + open.length;
    // A quoted label may hold the closing bracket; read to the closing quote first.
    let j = start;
    if (line[j] === '"') {
      const q = line.indexOf('"', j + 1);
      if (q < 0) return undefined;
      j = q + 1;
    }
    const end = line.indexOf(close, j);
    if (end < 0) continue;
    return { label: line.slice(start, end), end: end + close.length };
  }
  return undefined;
}

/** The labels of one flowchart line: node shapes, edge labels and subgraph titles. */
export function flowchartLabels(line: string): string[] {
  const out: string[] = [];
  const t = line.trim();
  if (!t || t.startsWith("%%")) return out;
  const sub = /^subgraph\s+(.*)$/.exec(t);
  if (sub) {
    const rest = (sub[1] ?? "").trim();
    const m = /^[\w-]+\s*\[(.*)\]$/.exec(rest);
    out.push(unquote(m ? (m[1] ?? "") : rest));
    return out;
  }
  if (
    /^(classDef|class|style|linkStyle|click|direction|end)\b/.test(t) ||
    /^(flowchart|graph)\b/.test(t)
  )
    return out;
  // Edge labels: -->|text|, and text between an edge's two halves (-- text -->, -. text .->,
  // == text ==>). Taken out first so their words are not read as node ids.
  let rest = t.replace(/\|([^|]*)\|/g, (_m, s: string) => {
    out.push(unquote(s));
    return " ";
  });
  rest = rest.replace(
    /(?:--|==|-\.)\s+("[^"]*"|[^-=.>][^>]*?)\s+(?:-{2,}>|={2,}>|\.-+>|-{3,}|={3,}|-\.-)/g,
    (_m, s: string) => {
      out.push(unquote(s));
      return " --> ";
    },
  );
  // Node shapes: an id followed at once by an opening bracket.
  const id = /[A-Za-z0-9_][\w-]*/g;
  let m: RegExpExecArray | null = id.exec(rest);
  while (m) {
    const at = m.index + m[0].length;
    const shape = shapeAt(rest, at);
    if (shape) {
      out.push(unquote(shape.label));
      id.lastIndex = shape.end;
    }
    m = id.exec(rest);
  }
  return out;
}

/** The labels of one state-diagram line: transition labels, descriptions and named states. */
export function stateLabels(line: string): string[] {
  const t = line.trim();
  if (
    !t ||
    t.startsWith("%%") ||
    /^(stateDiagram|direction|classDef|class|note|end note|\}|state\s+\S+\s*\{)/.test(
      t,
    )
  )
    return [];
  const named = /^state\s+"([^"]*)"/.exec(t);
  if (named) return [named[1] ?? ""];
  const colon = t.indexOf(":");
  if (colon < 0) return [];
  return [t.slice(colon + 1).trim()];
}

export type MermaidProblem = { block: number; label: string; kinds: string[] };

/** Every label in a ```mermaid block of `md` that Mermaid would draw as "Unsupported markdown". */
export function badMermaidLabels(md: string): MermaidProblem[] {
  const problems: MermaidProblem[] = [];
  let block = 0;
  for (const b of md.matchAll(/^```mermaid[^\n]*\n([\s\S]*?)^```/gm)) {
    block++;
    const lines = (b[1] ?? "").split(/\r?\n/);
    const kind = (lines.find((l) => l.trim()) ?? "").trim().split(/\s+/)[0];
    const pick =
      kind === "flowchart" || kind === "graph"
        ? flowchartLabels
        : kind === "stateDiagram" || kind === "stateDiagram-v2"
          ? stateLabels
          : undefined;
    if (!pick) continue;
    for (const line of lines.slice(1))
      for (const label of pick(line)) {
        const kinds = unsupportedMarkdown(decode(label));
        if (kinds.length) problems.push({ block, label, kinds });
      }
  }
  return problems;
}

export type MermaidParseProblem = {
  file: string;
  block: number;
  error: string;
};

/**
 * Every ```mermaid block in `files` that Mermaid's own parser refuses (the browser draws it as
 * "Syntax error in text"). Mermaid parses asynchronously, so it runs in a Bun child process
 * (scripts/mermaid-parse.ts) and this stays a plain synchronous check.
 */
export function mermaidParseProblems(
  dir: string,
  files: string[],
): MermaidParseProblem[] {
  if (files.length === 0) return [];
  const r = spawnSync(
    process.execPath,
    [join(import.meta.dir, "mermaid-parse.ts"), ...files],
    { cwd: dir, encoding: "utf8" },
  );
  if (r.status !== 0)
    return [
      {
        file: "(mermaid parse)",
        block: 0,
        error: `the Mermaid parser did not run: ${(r.stderr || r.stdout || String(r.error)).trim().slice(0, 400)}`,
      },
    ];
  return r.stdout
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as MermaidParseProblem);
}
