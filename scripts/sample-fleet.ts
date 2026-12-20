#!/usr/bin/env bun
/**
 * The interactive sample fleet's generated files (task P24.SS2.SH1.T8), from assets/demo/sample-fleet.json:
 *
 * - `assets/demo/sample-fleet.data.js`: the same JSON as a script, so the demo reads it with no network call,
 *   even from a file:// page where Chrome refuses fetch;
 * - `assets/demo/sample-fleet.svg`: the static picture of the sample plan shown without JavaScript.
 *
 * It also checks the data first: shaped like FleetCommand's plan and ledger records, and holding no real machine
 * name, home path, key or cost. `bun scripts/sample-fleet.ts` writes; `--check` only checks the files are current.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";

export const DEMO_DIR = join(import.meta.dir, "..", "assets", "demo");
export const JSON_PATH = join(DEMO_DIR, "sample-fleet.json");
export const DATA_JS_PATH = join(DEMO_DIR, "sample-fleet.data.js");
export const SVG_PATH = join(DEMO_DIR, "sample-fleet.svg");

export const LEVELS = ["epic", "feature", "sprint", "task", "item"] as const;
export const STATUSES = ["todo", "doing", "done", "blocked"] as const;
/** Ledger kinds the sample may use: each is one FleetCommand writes (src/ledger.ts, src/fighter.ts, src/land.ts). */
export const LEDGER_KINDS = [
  "ship.dispatch",
  "ship.report",
  "ship.merge",
  "fighter.launch",
  "land.step",
] as const;
export const REPORT_STATES = [
  "working",
  "needs-decision",
  "blocked",
  "paused",
  "resolved",
  "done",
  "failed",
] as const;

/**
 * Names of real machines and people that must never appear. The machine's own host and user names are added at
 * run time, so a check on any machine also catches the names of the machine it runs on.
 */
export const REAL_NAMES = [
  "macstudio",
  "rog",
  "prince",
  "manjee",
  "princerehman",
] as const;

export interface PlanItem {
  id: string;
  level: (typeof LEVELS)[number];
  parent: string | null;
  title: string;
  status: string;
  desc: string;
  machine?: string;
  agent?: string;
  priority?: string;
  hold?: {
    origin: string;
    prompt: string;
    options: { text: string; recommended: boolean; reason: string }[];
    reasons: string;
    state: string;
    answer?: {
      option: string;
      words: string;
      at: string;
      chosen?: string[];
      by?: string;
    };
  };
}

export interface LedgerEvent {
  v: number;
  id: string;
  ts: string;
  kind: string;
  actor?: string;
  data: Record<string, unknown>;
}

export interface SampleFleet {
  sample: true;
  label: string;
  about: string;
  plan: {
    title: string;
    project: string;
    labels: Record<string, string>;
    items: PlanItem[];
  };
  machines: {
    id: string;
    name: string;
    kind: string;
    os: string;
    role: string;
    models: string[];
  }[];
  agents: {
    name: string;
    rank: string;
    task: string;
    class: string;
    model: string;
    where: "cloud" | "local";
    machine: string;
    state: string;
    tokens: number;
  }[];
  ledger: LedgerEvent[];
}

/** Every string in a value, with the path that leads to it (keys are included as strings too). */
function strings(v: unknown, path = "$"): [string, string][] {
  if (typeof v === "string") return [[path, v]];
  if (Array.isArray(v)) return v.flatMap((x, i) => strings(x, `${path}[${i}]`));
  if (v && typeof v === "object")
    return Object.entries(v).flatMap(([k, x]) => [
      [`${path}.${k} (key)`, k] as [string, string],
      ...strings(x, `${path}.${k}`),
    ]);
  return [];
}

/**
 * What in the text could be private: a real machine or person's name, a home path, a key or a cost in money.
 * `extraNames` adds names to refuse (the test adds this machine's host and user names).
 */
export function privacyProblems(
  text: string,
  extraNames: string[] = [],
): string[] {
  const out: string[] = [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return [`not JSON: ${(e as Error).message}`];
  }
  const names = [...REAL_NAMES, ...extraNames]
    .map((n) => n.trim().toLowerCase())
    .filter((n) => n.length >= 3);
  const homePath =
    /(^|[^a-z0-9])(\/Users\/|\/home\/|\/root\/|[A-Za-z]:[\\/](Users|Documents and Settings)\b|~\/|\$HOME|%USERPROFILE%)/i;
  const keyLike: [RegExp, string][] = [
    [/\bsk-[A-Za-z0-9_-]{8,}/, "an API key (sk-)"],
    [/\b(ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{8,}/, "a GitHub token"],
    [/\bAKIA[0-9A-Z]{12,}/, "an AWS key"],
    [/\bxox[abposr]-[A-Za-z0-9-]{8,}/, "a Slack token"],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
    [/\bBearer\s+[A-Za-z0-9._-]{8,}/i, "a bearer token"],
    [/[A-Za-z0-9+/_=-]{32,}/, "a long secret-like string"],
  ];
  const moneyKey =
    /^(cost|costs|usd|price|prices|dollars?|spend|spent|budget_usd|amount|money|eur|gbp)$/i;
  const moneyText =
    /(\$\s?\d|\d\s?\$|€\s?\d|£\s?\d|\b\d[\d.,]*\s?(usd|dollars?|eur|euros?|gbp|cents?)\b|\busd\b)/i;
  for (const [path, s] of strings(data)) {
    const lower = s.toLowerCase();
    for (const n of names) {
      const re = new RegExp(
        `(^|[^a-z0-9])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`,
        "i",
      );
      if (re.test(lower)) out.push(`${path}: a real name (${n})`);
    }
    if (homePath.test(s)) out.push(`${path}: a home path`);
    for (const [re, what] of keyLike)
      if (re.test(s)) out.push(`${path}: ${what}`);
    if (path.endsWith("(key)") && moneyKey.test(s))
      out.push(`${path}: a money field`);
    if (moneyText.test(s)) out.push(`${path}: a cost in money`);
  }
  return out;
}

/** What in the data is not shaped like FleetCommand's plan and ledger records, or not drawable by the demo. */
export function shapeProblems(f: SampleFleet): string[] {
  const out: string[] = [];
  if (f.sample !== true) out.push("sample must be true");
  if (f.label !== "Sample data") out.push('label must be "Sample data"');
  const ids = new Set<string>();
  const items = f.plan?.items ?? [];
  for (const it of items) {
    if (ids.has(it.id)) out.push(`${it.id}: a second item with this id`);
    ids.add(it.id);
  }
  for (const it of items) {
    if (!LEVELS.includes(it.level)) out.push(`${it.id}: unknown level`);
    if (!(STATUSES as readonly string[]).includes(it.status))
      out.push(`${it.id}: unknown status ${it.status}`);
    if (typeof it.title !== "string" || !it.title)
      out.push(`${it.id}: no title`);
    if (typeof it.desc !== "string") out.push(`${it.id}: no desc`);
    if (it.level === "epic") {
      if (it.parent !== null) out.push(`${it.id}: an epic has no parent`);
      if (!/^P\d+$/.test(it.id)) out.push(`${it.id}: an epic id is P<n>`);
    } else if (!it.parent || !ids.has(it.parent))
      out.push(`${it.id}: parent ${it.parent} is not in the plan`);
    else if (!it.hold && !it.id.startsWith(`${it.parent}.`))
      out.push(`${it.id}: id does not start with its parent's`);
    if (it.hold) {
      if (it.level !== "task") out.push(`${it.id}: a decision is a task item`);
      if (!ids.has(it.hold.origin))
        out.push(`${it.id}: origin ${it.hold.origin} is not in the plan`);
      if (it.hold.options.length < 2 || it.hold.options.length > 4)
        out.push(`${it.id}: a decision has 2 to 4 options`);
      if (!it.hold.options.some((o) => o.recommended))
        out.push(`${it.id}: no option is recommended`);
    }
  }
  for (const level of LEVELS)
    if (!items.some((i) => i.level === level && !i.hold))
      out.push(`the plan has no ${level}`);
  const machines = new Set(f.machines.map((m) => m.id));
  for (const kind of ["Mac", "PC", "Linux"])
    if (!f.machines.some((m) => m.kind === kind))
      out.push(`no sample ${kind} machine`);
  for (const it of items)
    if (it.machine && !machines.has(it.machine))
      out.push(`${it.id}: machine ${it.machine} is not a sample machine`);
  for (const a of f.agents) {
    if (!machines.has(a.machine))
      out.push(`${a.name}: machine ${a.machine} is not a sample machine`);
    if (!ids.has(a.task))
      out.push(`${a.name}: task ${a.task} is not in the plan`);
    if (!Number.isInteger(a.tokens) || a.tokens <= 0)
      out.push(`${a.name}: tokens must be a positive whole number`);
  }
  if (!f.agents.some((a) => a.where === "local"))
    out.push("no agent uses a local model");
  const evIds = new Set<string>();
  for (const e of f.ledger) {
    if (e.v !== 1) out.push(`${e.id}: v must be 1`);
    if (evIds.has(e.id)) out.push(`${e.id}: a second event with this id`);
    evIds.add(e.id);
    if (Number.isNaN(Date.parse(e.ts)) || !e.ts.endsWith("Z"))
      out.push(`${e.id}: ts is not an ISO time`);
    if (!(LEDGER_KINDS as readonly string[]).includes(e.kind))
      out.push(`${e.id}: kind ${e.kind} is not one FleetCommand writes`);
    if (e.kind === "ship.report") {
      const st = e.data.state as string;
      if (!(REPORT_STATES as readonly string[]).includes(st))
        out.push(`${e.id}: unknown report state ${st}`);
      if (typeof e.data.line !== "string")
        out.push(`${e.id}: a report has a line`);
    } else if (!ids.has(e.data.task as string))
      out.push(`${e.id}: task ${e.data.task} is not in the plan`);
  }
  // The demo opens one Task with reports, a decision and a merge.
  const full = items.find(
    (t) =>
      t.level === "task" &&
      !t.hold &&
      items.some((d) => d.hold?.origin === t.id && d.hold.answer) &&
      f.ledger.some((e) => e.kind === "ship.merge" && e.data.task === t.id) &&
      f.ledger.some(
        (e) =>
          e.kind === "ship.report" &&
          e.actor?.toLowerCase() === `cmd-${t.id}`.toLowerCase(),
      ),
  );
  if (!full)
    out.push("no Task has reports, an answered decision and a merge to open");
  return out;
}

/** The data as a script that sets window.FleetCommandSampleFleet. */
export function dataScript(jsonText: string): string {
  const data = JSON.parse(jsonText);
  // "<" escaped so the text can never close a <script> element.
  const body = JSON.stringify(data, null, 2).replace(/</g, "\\u003c");
  return `/* Generated by scripts/sample-fleet.ts from assets/demo/sample-fleet.json: do not edit. Rerun it to refresh. Sample data. */\nwindow.FleetCommandSampleFleet = ${body};\n`;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The static picture of the sample plan, drawn as the Terminal screen shows it (shown without JavaScript). */
export function planSvg(f: SampleFleet): string {
  const W = 880;
  const rowH = 24;
  const top = 92;
  const items = f.plan.items.filter((i) => !i.hold);
  const kids = (pid: string | null) => items.filter((i) => i.parent === pid);
  const rows: { item: PlanItem; depth: number }[] = [];
  const walk = (pid: string | null, depth: number) => {
    for (const it of kids(pid)) {
      rows.push({ item: it, depth });
      walk(it.id, depth + 1);
    }
  };
  walk(null, 0);
  const H = top + rows.length * rowH + 30;
  const C = {
    ground: "#060a1a",
    bar: "#b7c6f2",
    text: "#c3d0f5",
    bright: "#e2e8fb",
    dim: "#8a9be6",
    muted: "#7487d9",
    ok: "#4fe0a0",
    warn: "#f0b45a",
    line: "#3c4fa8",
  };
  const tone: Record<string, string> = {
    done: C.ok,
    doing: C.text,
    todo: C.muted,
    blocked: C.warn,
  };
  const word: Record<string, string> = {
    epic: "epic",
    feature: "feature",
    sprint: "sprint",
    task: "Task",
    item: "work item",
  };
  const lines: string[] = [];
  rows.forEach(({ item, depth }, i) => {
    const y = top + i * rowH;
    const x = 28 + depth * 26;
    const title =
      item.title.length > 54 - depth * 3
        ? `${item.title.slice(0, 52 - depth * 3)}...`
        : item.title;
    const strong = item.level === "epic" || item.level === "feature";
    lines.push(
      `<text x="${x}" y="${y}" fill="${C.dim}">${esc(item.id)}</text>`,
      `<text x="${x + item.id.length * 8.4 + 12}" y="${y}" fill="${item.level === "item" ? C.dim : strong ? C.bright : C.text}">${esc(title)}</text>`,
      `<text x="${W - 150}" y="${y}" fill="${C.muted}">${esc(word[item.level] ?? item.level)}</text>`,
      `<text x="${W - 60}" y="${y}" fill="${tone[item.status] ?? C.text}">${esc(item.status)}</text>`,
    );
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d">
<!-- Generated by scripts/sample-fleet.ts from assets/demo/sample-fleet.json: do not edit. Rerun it to refresh. -->
<title id="t">${esc(f.label)}: the sample plan</title>
<desc id="d">${esc(`${f.plan.title}: ${rows.length} plan items, from the epic to its work items, with each item's status. Every name in it is a sample.`)}</desc>
<rect width="${W}" height="${H}" fill="${C.ground}"/>
<rect x="1" y="1" width="${W - 2}" height="${H - 2}" fill="none" stroke="${C.line}"/>
<rect x="1" y="1" width="${W - 2}" height="28" fill="${C.bar}"/>
<g font-family="Cascadia Mono, Consolas, Menlo, monospace" font-size="14">
<text x="14" y="20" fill="${C.ground}">fleetctl · ${esc(f.plan.project)}</text>
<rect x="${W - 112}" y="6" width="98" height="17" fill="none" stroke="${C.ground}"/>
<text x="${W - 103}" y="19" fill="${C.ground}" font-size="12.5">${esc(f.label)}</text>
<text x="28" y="60" fill="${C.bright}">$ fleetctl plan list</text>
${lines.join("\n")}
</g>
</svg>
`;
}

export interface Outputs {
  dataJs: string;
  svg: string;
  problems: string[];
}

/** Read the JSON and build both generated files, with every problem found in the data. */
export function build(
  jsonText = readFileSync(JSON_PATH, "utf8"),
  extraNames: string[] = localNames(),
): Outputs {
  const problems = privacyProblems(jsonText, extraNames);
  let f: SampleFleet;
  try {
    f = JSON.parse(jsonText);
  } catch {
    return { dataJs: "", svg: "", problems };
  }
  problems.push(...shapeProblems(f));
  return { dataJs: dataScript(jsonText), svg: planSvg(f), problems };
}

/** This machine's host and user names, to be refused in the sample data too. */
export function localNames(): string[] {
  const out: string[] = [];
  try {
    out.push(hostname().split(".")[0] ?? "");
  } catch {}
  try {
    out.push(userInfo().username);
  } catch {}
  return out.filter((n) => n && !["root", "runner", "user"].includes(n));
}

export function main(argv = process.argv.slice(2)): number {
  const check = argv.includes("--check");
  const o = build();
  if (o.problems.length) {
    for (const p of o.problems) console.error(`sample-fleet.json: ${p}`);
    return 1;
  }
  const stale: string[] = [];
  for (const [path, text] of [
    [DATA_JS_PATH, o.dataJs],
    [SVG_PATH, o.svg],
  ] as const) {
    let now = "";
    try {
      now = readFileSync(path, "utf8");
    } catch {}
    if (now === text) continue;
    if (check) stale.push(path);
    else {
      writeFileSync(path, text);
      console.log(`wrote ${path}`);
    }
  }
  if (stale.length) {
    for (const p of stale)
      console.error(`${p} is out of date: run bun scripts/sample-fleet.ts`);
    return 1;
  }
  console.log("sample fleet: data and picture are current");
  return 0;
}

if (import.meta.main) process.exit(main());
