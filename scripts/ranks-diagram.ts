// The ranks diagram (task P10.SS1.SH1.T215): the chain of command from the Fleet Admiral down to a
// Fighter, drawn as one SVG beside the plan levels (Epic > Feature > Sprint > Task > Work item) and the
// machines (Sectors) that give the agents compute, memory and models. Each rank shows what it gets
// (context, skills and tools) and what it hands down.
//
// The ranks, how many of each there are and the context each holds come from src/chain.ts (decisions
// D4, D5 and D18), so the picture follows the code. The rest of the words are in EXTRA below.
// It also writes the infographic's placeholder, which stands in the docs until the art is made.
//
// Run with: bun scripts/ranks-diagram.ts            (writes both files)
//           bun scripts/ranks-diagram.ts --check    (writes nothing; exits 1 when a file is stale)
// The check is `bun test test/ranks-diagram.test.ts`.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHAIN_RANKS, type ChainRank, RANKS } from "../src/chain.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const IMG = join(root, "docs", "manuals", "instructions", "img");
export const DIAGRAM_FILE = join(IMG, "chain-of-command.svg");
export const PLACEHOLDER_FILE = join(IMG, "ranks-infographic.svg");

type Row = {
  key: "fleet-admiral" | ChainRank;
  title: string;
  /** How many there are. */
  one: string;
  /** What it does, in a few words. */
  role: string;
  plan: string;
  planSub: string;
  /** The context it is given. */
  context: string;
  skills: string;
  handsDown: string;
};

/** The words src/chain.ts does not hold. */
const EXTRA: Record<
  ChainRank,
  Pick<Row, "role" | "plan" | "planSub" | "skills" | "handsDown">
> = {
  orchestrator: {
    role: "The one agent you talk to.",
    plan: "Every project",
    planSub: "all fleets",
    skills: "fleetctl orchestrator order and report",
    handsDown: "Orders to each fleet's First Mate",
  },
  "first-mate": {
    role: "Plans, dispatches, reviews and answers.",
    plan: "Spacedocks",
    planSub: "the projects on its machine",
    skills:
      "the supervisor contract, the rule pack, fleetctl dispatch, review and accept",
    handsDown:
      "Each Planet's brief to its Admiral; answers to routine questions",
  },
  admiral: {
    role: "Leads one epic.",
    plan: "Epic and its Features",
    planSub: "Planet, Space Stations",
    skills: "fleetctl admiral and captain send, the plan health checks",
    handsDown: "Ship orders to each Captain",
  },
  captain: {
    role: "Leads one sprint.",
    plan: "Sprint",
    planSub: "Ship",
    skills: "fleetctl captain send, the Ship's log, each Task's inbox",
    handsDown: "Each Task, with its instructions, to a Commander",
  },
  commander: {
    role: "Builds one Task in its own copy.",
    plan: "Task",
    planSub: "in its own Berth",
    skills:
      "its agent template: skills, tools and MCP servers, a model, its own branch",
    handsDown: "One Target to a Fighter, when it asks for help",
  },
  fighter: {
    role: "Flown by a Lieutenant.",
    plan: "Work item",
    planSub: "Target",
    skills:
      "a Fighter template (code search, test runner, data entry) in its Commander's copy",
    handsDown: "Nothing: it reports its result to its Commander",
  },
};

export function rows(): Row[] {
  const top: Row = {
    key: "fleet-admiral",
    title: "Fleet Admiral",
    one: "you, the only person",
    role: "Decisions and stakeholders.",
    plan: "Needs and specs",
    planSub: "goals, wish list",
    context:
      "the Decisions page, the logs and the status every rank has surfaced",
    skills: "the screens, and one button to talk to the Orchestrator",
    handsDown: "Needs, specs, standing orders and decisions",
  };
  return [
    top,
    ...CHAIN_RANKS.map((rank) => ({
      key: rank,
      title: RANKS[rank].title,
      one: RANKS[rank].one,
      context: RANKS[rank].holds,
      ...EXTRA[rank],
    })),
  ];
}

// --- Drawing --------------------------------------------------------------------------------------

const W = 1200;
const C = {
  bg: "#0b0f1a",
  card: "#141a2b",
  line: "#2c3554",
  violet: "#8f7cff",
  cyan: "#5ad1e6",
  gold: "#e9c46a",
  text: "#e8eaf2",
  muted: "#a3abc2",
};
const COL = {
  plan: { x: 24, w: 160 },
  rank: { x: 200, w: 232 },
  gets: { x: 448, w: 340 },
  down: { x: 804, w: 196 },
  sect: { x: 1020, w: 156 },
};
const PAD = 14;
const LINE = 17;
const GAP = 34;

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Splits text into lines that fit `width` pixels at `size`, by an average letter width. */
export function wrap(text: string, width: number, size: number): string[] {
  const max = Math.max(8, Math.floor(width / (size * 0.56)));
  const out: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/)) {
    if (cur && `${cur} ${word}`.length > max) {
      out.push(cur);
      cur = word;
    } else cur = cur ? `${cur} ${word}` : word;
  }
  if (cur) out.push(cur);
  return out;
}

function text(
  x: number,
  y: number,
  lines: string[],
  cls: string,
  lh = LINE,
): string {
  return lines
    .map(
      (l, i) =>
        `<text x="${x}" y="${y + i * lh}" class="${cls}">${esc(l)}</text>`,
    )
    .join("");
}

type Laid = {
  row: Row;
  y: number;
  h: number;
  parts: Record<string, string[]>;
};

function layout(all: Row[], top: number): Laid[] {
  let y = top;
  return all.map((row) => {
    const parts = {
      plan: wrap(row.plan, COL.plan.w - 2 * PAD, 15),
      planSub: wrap(row.planSub, COL.plan.w - 2 * PAD, 12),
      one: wrap(row.one, COL.rank.w - 2 * PAD, 12),
      role: wrap(row.role, COL.rank.w - 2 * PAD, 13),
      context: wrap(`Context: ${row.context}`, COL.gets.w - 2 * PAD, 13),
      skills: wrap(`Skills and tools: ${row.skills}`, COL.gets.w - 2 * PAD, 13),
      down: wrap(row.handsDown, COL.down.w - 2 * PAD, 13),
    };
    const lines = Math.max(
      parts.plan.length + parts.planSub.length,
      1 + parts.one.length + parts.role.length,
      parts.context.length + parts.skills.length + 0.5,
      parts.down.length,
    );
    const h = Math.ceil(2 * PAD + lines * LINE);
    const laid = { row, y, h, parts };
    y += h + GAP;
    return laid;
  });
}

function rowSvg({ row, y, h, parts }: Laid): string {
  const human = row.key === "fleet-admiral";
  const edge = human ? C.gold : C.violet;
  const t = y + PAD + 13;
  const box = (x: number, w: number, stroke = C.line) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${C.card}" stroke="${stroke}"/>`;
  const out: string[] = [];
  // Plan level.
  out.push(box(COL.plan.x, COL.plan.w));
  out.push(text(COL.plan.x + PAD, t, parts.plan as string[], "plan"));
  out.push(
    text(
      COL.plan.x + PAD,
      t + (parts.plan as string[]).length * LINE,
      parts.planSub as string[],
      "sub",
    ),
  );
  // Rank.
  out.push(
    `<rect x="${COL.rank.x}" y="${y}" width="${COL.rank.w}" height="${h}" rx="10" fill="${C.card}" stroke="${edge}" stroke-width="2"/>`,
  );
  out.push(
    `<rect x="${COL.rank.x}" y="${y + 10}" width="4" height="${h - 20}" rx="2" fill="${edge}"/>`,
  );
  out.push(
    text(
      COL.rank.x + PAD + 4,
      t + 1,
      [row.title],
      human ? "rank human" : "rank",
    ),
  );
  out.push(
    text(COL.rank.x + PAD + 4, t + LINE + 2, parts.one as string[], "sub"),
  );
  out.push(
    text(
      COL.rank.x + PAD + 4,
      t + LINE + 2 + (parts.one as string[]).length * 15 + 2,
      parts.role as string[],
      "body",
    ),
  );
  // What it gets.
  out.push(box(COL.gets.x, COL.gets.w));
  out.push(text(COL.gets.x + PAD, t, parts.context as string[], "body"));
  out.push(
    text(
      COL.gets.x + PAD,
      t + ((parts.context as string[]).length + 0.5) * LINE,
      parts.skills as string[],
      "body dim",
    ),
  );
  // What it hands down.
  out.push(box(COL.down.x, COL.down.w));
  out.push(text(COL.down.x + PAD, t, parts.down as string[], "body"));
  // Arrows joining the columns.
  const mid = y + h / 2;
  out.push(
    `<path d="M${COL.plan.x + COL.plan.w + 2} ${mid}h12" class="join"/>`,
    `<path d="M${COL.rank.x + COL.rank.w + 2} ${mid}h12" class="join"/>`,
    `<path d="M${COL.gets.x + COL.gets.w + 2} ${mid}h8" class="join" marker-end="url(#tip)"/>`,
  );
  return out.join("");
}

function linkSvg(a: Laid, b: Laid): string {
  const x = COL.rank.x + COL.rank.w / 2;
  const y1 = a.y + a.h + 4;
  const y2 = b.y - 4;
  return [
    `<path d="M${x - 14} ${y1}V${y2 - 2}" class="order" marker-end="url(#down)"/>`,
    `<path d="M${x + 14} ${y2}V${y1 + 2}" class="report" marker-end="url(#up)"/>`,
    `<text x="${x - 22}" y="${(y1 + y2) / 2 + 4}" class="tag" text-anchor="end">orders</text>`,
    `<text x="${x + 22}" y="${(y1 + y2) / 2 + 4}" class="tag up">reports</text>`,
  ].join("");
}

function sectorsSvg(first: Laid, last: Laid): string {
  const { x, w } = COL.sect;
  const y = first.y;
  const h = last.y + last.h - y;
  const out: string[] = [
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${C.card}" stroke="${C.cyan}" stroke-dasharray="6 5"/>`,
    text(x + PAD, y + 28, ["Sectors"], "rank cyan"),
    text(x + PAD, y + 48, wrap("the machine mesh", w - 2 * PAD, 12), "sub"),
  ];
  const machines = ["Mac", "Windows PC", "Linux box", "+ add a machine"];
  let my = y + 70;
  for (const m of machines) {
    const add = m.startsWith("+");
    out.push(
      `<rect x="${x + PAD}" y="${my}" width="${w - 2 * PAD}" height="34" rx="7" fill="${C.bg}" stroke="${add ? C.line : C.cyan}"${add ? ' stroke-dasharray="4 4"' : ""}/>`,
      text(x + PAD + 10, my + 22, [m], add ? "sub" : "body"),
    );
    my += 44;
  }
  my += 12;
  for (const [i, give] of ["Compute", "Memory", "AI models"].entries()) {
    out.push(
      `<circle cx="${x + PAD + 5}" cy="${my + i * 24 - 4}" r="4" fill="${C.cyan}"/>`,
      text(x + PAD + 16, my + i * 24, [give], "body"),
    );
  }
  my += 3 * 24 + 8;
  out.push(
    text(
      x + PAD,
      my,
      wrap(
        "Every agent runs on a Sector. Each machine is its own fleet with its own First Mate.",
        w - 2 * PAD,
        12,
      ),
      "sub",
      15,
    ),
  );
  return out.join("");
}

export function renderDiagram(): string {
  const all = rows();
  const top = 150;
  const laid = layout(all, top);
  const last = laid[laid.length - 1] as Laid;
  const foot = last.y + last.h + 36;
  const H = foot + 50;
  const heads: [keyof typeof COL, string][] = [
    ["plan", "Plan level"],
    ["rank", "Rank"],
    ["gets", "What it gets"],
    ["down", "What it hands down"],
    ["sect", "Resources"],
  ];
  const desc = all
    .map(
      (r) =>
        `${r.title} (${r.one}; ${r.plan}): gets ${r.context}; skills and tools: ${r.skills}; hands down: ${r.handsDown}.`,
    )
    .join(" ");
  const body: string[] = [];
  for (let i = 0; i < laid.length; i++) {
    body.push(rowSvg(laid[i] as Laid));
    if (i + 1 < laid.length)
      body.push(linkSvg(laid[i] as Laid, laid[i + 1] as Laid));
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d">
<!-- Generated by scripts/ranks-diagram.ts from src/chain.ts. Do not edit by hand; run the script. -->
<title id="t">The chain of command: from the Fleet Admiral to a Fighter</title>
<desc id="d">${esc(`Orders go down one rank at a time and reports come back up. ${desc} Sectors, the machines in the mesh (a Mac, a Windows PC, a Linux box and any machine you add), give every agent compute, memory and models, cloud or local.`)}</desc>
<defs>
<style>
text{font-family:Inter,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;fill:${C.text}}
.h1{font-size:28px;font-weight:700}
.lead{font-size:15px;fill:${C.muted}}
.head{font-size:12px;font-weight:700;letter-spacing:.08em;fill:${C.muted}}
.plan{font-size:15px;font-weight:700;fill:${C.violet}}
.rank{font-size:17px;font-weight:700}
.human{fill:${C.gold}}
.cyan{fill:${C.cyan}}
.sub{font-size:12px;fill:${C.muted}}
.body{font-size:13px}
.dim{fill:${C.muted}}
.tag{font-size:11px;fill:${C.violet}}
.up{fill:${C.cyan}}
.foot{font-size:13px;fill:${C.muted}}
.quote{font-size:14px;font-style:italic;fill:${C.gold}}
.join{stroke:${C.line};stroke-width:2;fill:none}
.order{stroke:${C.violet};stroke-width:2;fill:none}
.report{stroke:${C.cyan};stroke-width:2;fill:none}
</style>
<marker id="tip" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="${C.line}"/></marker>
<marker id="down" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="${C.violet}"/></marker>
<marker id="up" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="${C.cyan}"/></marker>
</defs>
<rect width="${W}" height="${H}" rx="16" fill="${C.bg}"/>
${text(24, 50, ["The chain of command"], "h1")}
${text(24, 78, ["Orders go down one rank at a time and reports come back up. Each rank gets exactly the context, skills and tools its job needs,"], "lead")}
${text(24, 98, ["and hands the rank below it what that rank needs to succeed."], "lead")}
${heads.map(([k, label]) => text(COL[k].x + 2, top - 14, [label.toUpperCase()], "head")).join("")}
${body.join("\n")}
${sectorsSvg(laid[1] as Laid, last)}
${text(24, foot, ["At every rank: \u201cI don\u2019t know\u201d is a better answer than a wrong one."], "quote")}
${text(24, foot + 24, ["Ranks: decisions D4, D5 and D18. Drawn from src/chain.ts; fleetctl chain prints the same table."], "foot")}
</svg>
`;
}

/** The infographic's placeholder in the docs, until the art is made. */
export function renderPlaceholder(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 675" width="1200" height="675" role="img" aria-labelledby="t">
<!-- Generated by scripts/ranks-diagram.ts. Replaced by the ranks infographic when it is made. -->
<title id="t">Placeholder: the ranks infographic is not made yet</title>
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#141a2b"/><stop offset="1" stop-color="#0b0f1a"/></linearGradient></defs>
<rect width="1200" height="675" rx="16" fill="url(#g)" stroke="${C.line}" stroke-width="2" stroke-dasharray="10 8"/>
<g fill="none" stroke="${C.violet}" stroke-width="3" opacity=".55">
<path d="M600 190l40 60h-80z"/><path d="M540 290h120M520 330h160M500 370h200M480 410h240"/>
</g>
<text x="600" y="490" text-anchor="middle" font-family="Inter,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif" font-size="30" font-weight="700" fill="${C.text}">Ranks infographic</text>
<text x="600" y="530" text-anchor="middle" font-family="Inter,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif" font-size="18" fill="${C.muted}">The picture goes here once it is made. The diagram above says the same thing.</text>
</svg>
`;
}

function main(): void {
  const check = process.argv.includes("--check");
  const files: [string, string][] = [
    [DIAGRAM_FILE, renderDiagram()],
    [PLACEHOLDER_FILE, renderPlaceholder()],
  ];
  let stale = false;
  for (const [file, want] of files) {
    const have = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (have === want) continue;
    if (check) {
      console.error(
        `ranks-diagram: ${file} is stale; run bun scripts/ranks-diagram.ts`,
      );
      stale = true;
    } else {
      writeFileSync(file, want);
      console.log(`ranks-diagram: wrote ${file}`);
    }
  }
  if (stale) process.exit(1);
}

if (import.meta.main) main();
