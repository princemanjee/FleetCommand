// Open owner decisions recorded in files (task P9.SS2.SH2.T2). A spec, ticket or report under
// `.scratch/` or an ADR under `docs/adr/` can record a decision as open ("## Decision 3: ..."
// followed by "Open. The options, none chosen:", a heading "Decision 5: the options (not chosen)",
// or a ticket with `Status: needs-decision`). Such a decision used to reach the Decisions page only
// if someone ran `fleetctl hold` by hand. `holdRecordedDecisions` holds each one once, on a Task in
// the standing "Owner decisions" Ship, and `fleetctl bearings` (which the page reads) calls it, so
// the page shows every open recorded decision with nobody holding it by hand. The hold keeps the
// record's place in `source`, so an answered decision is not held again while the file still says
// open; the answer releases its Task, whose work is to write the answer into the record. A decision
// already held by hand (a hold whose texts name the file and the decision's number) is left alone.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { type DecisionOption, withFallback } from "./decision-options.ts";
import { addHold } from "./hold.ts";
import {
  nextId,
  type Plan,
  type PlanItem,
  type PlanOptions,
  standingShip,
  updatePlan,
} from "./plan-store.ts";

export interface RecordedDecision {
  /** `<path from the repo root>#decision-<n>`, or `<path>#status` for a needs-decision ticket. */
  source: string;
  /** The file, from the repo root, with forward slashes. */
  file: string;
  /** The decision's heading (or the ticket's title). */
  heading: string;
  options: DecisionOption[];
}

/** The titles of the standing Planet, Space Station and Ship that hold recorded decisions' Tasks. */
export const OWNER_DECISIONS_TITLE = "Owner decisions";

const MAX_REASON = 400;
const OPEN_HEADING =
  /\b(not chosen|none chosen|unchosen|undecided|still open)\b|\(open\)/i;
const OPEN_LEAD = /^(open|still open|undecided|not (yet )?(chosen|decided))\b/i;
const OPEN_ANYWHERE = /\b(none chosen|not chosen|unchosen)\b/i;
const DECISION_HEADING = /^decision\s+([a-z0-9]+)\b\s*[:.\-–—]?\s*(.*)$/i;
const OPTION_HEADING = /^option\s+[a-z0-9]+\b\s*[:.\-–—]?\s*(.+)$/i;
const NUMBERED = /^ {0,3}\d+[.)]\s+(.+)$/;

/** Markdown files under `.scratch/` (any depth) and `docs/adr/`, as paths from the root. */
function recordFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names.sort()) {
      if (n === "node_modules" || n.startsWith(".")) continue;
      const p = join(dir, n);
      let s: ReturnType<typeof statSync>;
      try {
        s = statSync(p);
      } catch {
        continue;
      }
      if (s.isDirectory()) walk(p);
      else if (n.toLowerCase().endsWith(".md")) out.push(p);
    }
  };
  walk(join(root, ".scratch"));
  const adr = join(root, "docs", "adr");
  if (existsSync(adr))
    for (const n of readdirSync(adr).sort())
      if (n.toLowerCase().endsWith(".md") && statSync(join(adr, n)).isFile())
        out.push(join(adr, n));
  return out;
}

interface Heading {
  line: number;
  level: number;
  text: string;
}

const plain = (s: string) =>
  s
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
const clip = (s: string) =>
  s.length > MAX_REASON ? `${s.slice(0, MAX_REASON - 3)}...` : s;

function headingsOf(lines: string[]): Heading[] {
  const out: Heading[] = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (fence) return;
    const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    if (m)
      out.push({
        line: i,
        level: (m[1] as string).length,
        text: plain(m[2] as string),
      });
  });
  return out;
}

/** The lines of a heading's section: up to the next heading of the same or a higher level. */
function sectionEnd(h: Heading, all: Heading[], total: number): number {
  return all.find((x) => x.line > h.line && x.level <= h.level)?.line ?? total;
}

/** "**Title.** rest" -> {text: Title, reason: rest}; "Title. rest" -> the same split. */
function itemOption(raw: string): DecisionOption | undefined {
  const bold = /^\*\*(.+?)\*\*\s*(.*)$/.exec(raw.trim());
  let text: string;
  let reason: string;
  if (bold) {
    text = plain(bold[1] as string);
    reason = plain(bold[2] as string);
  } else {
    const p = plain(raw);
    const cut = p.indexOf(". ");
    text = cut > 0 && cut <= 120 ? p.slice(0, cut) : p;
    reason = cut > 0 && cut <= 120 ? p.slice(cut + 2) : "";
  }
  text = text.replace(/[.:;,]+$/, "").trim();
  if (text === "") return undefined;
  return { text, recommended: false, reason: clip(reason) };
}

/** The options a section lays out: "### Option n: ..." subsections, else its numbered list. */
function optionsIn(
  lines: string[],
  h: Heading,
  end: number,
  all: Heading[],
): DecisionOption[] {
  const subs = all.filter(
    (x) =>
      x.line > h.line &&
      x.line < end &&
      x.level > h.level &&
      OPTION_HEADING.test(x.text),
  );
  const out: DecisionOption[] = [];
  if (subs.length > 0)
    for (const s of subs) {
      const text = plain(
        (OPTION_HEADING.exec(s.text) as RegExpExecArray)[1] as string,
      );
      const body = lines
        .slice(s.line + 1, Math.min(sectionEnd(s, all, lines.length), end))
        .map((l) => plain(l.replace(/^\s*[-*+]\s+/, "")))
        .filter((l) => l !== "")
        .join(" ");
      out.push({ text, recommended: false, reason: clip(body) });
    }
  else {
    let fence = false;
    for (const l of lines.slice(h.line + 1, end)) {
      if (/^\s*(```|~~~)/.test(l)) fence = !fence;
      if (fence || /^#{1,6}\s/.test(l)) continue;
      const m = NUMBERED.exec(l);
      const o = m ? itemOption(m[1] as string) : undefined;
      if (o) out.push(o);
    }
  }
  const seen = new Set<string>();
  return out
    .filter((o) => !seen.has(o.text) && seen.add(o.text))
    .map((o) => ({ ...o, reason: o.reason || "As written in the record." }));
}

/** The first line of a section's own text (below its heading), plain. */
function lead(lines: string[], h: Heading, end: number): string {
  for (const l of lines.slice(h.line + 1, end)) {
    const p = plain(l);
    if (p !== "") return /^#{1,6}\s/.test(l) ? "" : p;
  }
  return "";
}

function isNeedsDecision(lines: string[]): boolean {
  return lines
    .slice(0, 20)
    .some((l) =>
      /^status\s*:\s*needs[- ]decision\b/i.test(
        plain(l).replace(/^[-*]\s+/, ""),
      ),
    );
}

/** The decisions a repository's specs, tickets, reports and ADRs record as open. */
export function findRecordedDecisions(root: string): RecordedDecision[] {
  const out: RecordedDecision[] = [];
  for (const path of recordFiles(root)) {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    const file = relative(root, path).split(/[\\/]/).join("/");
    const lines = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(
      /\r?\n/,
    );
    const all = headingsOf(lines);
    let found = 0;
    for (const h of all) {
      const m = DECISION_HEADING.exec(h.text);
      if (!m) continue;
      const end = sectionEnd(h, all, lines.length);
      const first = lead(lines, h, end);
      const open =
        OPEN_HEADING.test(h.text) ||
        OPEN_LEAD.test(first) ||
        OPEN_ANYWHERE.test(first);
      if (!open) continue;
      found++;
      out.push({
        source: `${file}#decision-${(m[1] as string).toLowerCase()}`,
        file,
        heading: h.text,
        options: optionsIn(lines, h, end, all),
      });
    }
    if (found === 0 && isNeedsDecision(lines)) {
      const title = all.find((h) => h.level === 1) ?? all[0];
      const opts = all.find((h) => /^options?\b/i.test(h.text));
      out.push({
        source: `${file}#status`,
        file,
        heading: title?.text ?? file,
        options: opts
          ? optionsIn(lines, opts, sectionEnd(opts, all, lines.length), all)
          : [],
      });
    }
  }
  return out;
}

/**
 * Whether a hold (open or answered) already covers a recorded decision: one made from it here (its
 * `source`), or one held by hand whose texts (the hold's prompt and reasons, its origin's title and
 * description) name the record's file and, for a numbered decision, "Decision <n>".
 */
export function alreadyHeld(plan: Plan, d: RecordedDecision): boolean {
  const n = /#decision-(.+)$/.exec(d.source)?.[1];
  const numbered =
    n === undefined
      ? undefined
      : new RegExp(`\\bdecision\\s+${n.replace(/[^a-z0-9]/gi, "")}\\b`, "i");
  for (const i of plan.items) {
    const h = i.hold;
    if (h === undefined) continue;
    if (h.source !== undefined) {
      if (h.source === d.source) return true;
      continue;
    }
    const origin = plan.items.find((x) => x.id === h.origin);
    const text = [
      h.prompt,
      h.reasons,
      origin?.title,
      origin?.desc,
      i.title,
      i.desc,
    ]
      .filter((x): x is string => typeof x === "string")
      .join("\n")
      .replace(/\\/g, "/");
    if (!text.includes(d.file)) continue;
    if (numbered === undefined || numbered.test(text)) return true;
  }
  return false;
}

function promptOf(d: RecordedDecision): string {
  return `${d.heading} (recorded open in ${d.file})`;
}

/**
 * Hold every open recorded decision that no hold (open or answered) has come from yet, each on its
 * own Task in the standing Owner decisions Ship, in one plan write. A repository without a plan
 * holds nothing. Returns the decision tasks added.
 */
export async function holdRecordedDecisions(
  root: string,
  o: PlanOptions = {},
): Promise<PlanItem[]> {
  const found = findRecordedDecisions(root);
  if (found.length === 0) return [];
  return updatePlan(root, o, (current) => {
    if (current === undefined) return { plan: undefined, result: [] };
    const fresh = found.filter((d) => !alreadyHeld(current, d));
    if (fresh.length === 0) return { plan: undefined, result: [] };
    const now = (o.planNow?.() ?? new Date()).toISOString();
    const made: PlanItem[] = [];
    const ship = standingShip(
      current,
      made,
      now,
      OWNER_DECISIONS_TITLE,
      "The standing Ship for owner decisions recorded as open in a spec, ticket or ADR: each gets a Task here, held for the owner, whose work once answered is to write the answer into the record.",
    );
    let plan: Plan = { ...current, items: [...current.items, ...made] };
    const added: PlanItem[] = [];
    for (const d of fresh) {
      const refs = plan.items.flatMap((i) =>
        i.ref === undefined ? [] : [i.ref],
      );
      const short =
        d.heading.length > 80 ? `${d.heading.slice(0, 77)}...` : d.heading;
      const task: PlanItem = {
        id: nextId(plan, "task", ship),
        level: "task",
        parent: ship,
        title: `Record the owner's answer: ${short}`,
        status: "blocked",
        blocked_reason: "Waits on the owner's decision.",
        desc: `The owner's decision "${d.heading}" is recorded as open in ${d.file}. Once the owner answers it on the Decisions page, write the answer into that record.`,
        created: now,
        ref: Math.max(0, ...refs) + 1,
        after: [],
        priority: "normal",
      };
      plan = { ...plan, items: [...plan.items, task] };
      const prompt = promptOf(d);
      const r = addHold(plan, {
        origin: task.id,
        prompt,
        options: withFallback(d.options, "hold", prompt),
        reasons: `Recorded as open in ${d.file}, under "${d.heading}"; none chosen there. Read the record for the full facts.`,
        source: d.source,
      });
      plan = r.plan;
      added.push(r.item);
    }
    return { plan, result: added };
  });
}
