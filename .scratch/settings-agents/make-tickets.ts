// Generates the settings-and-agents tickets from tickets.json (the source of truth):
//   - one ticket file per Task under issues/NN-<slug>.md (rewritten on every run);
//   - the plan entries (one epic, one feature and one sprint per feature, the Tasks) through `fleetctl plan add`,
//     only for entries not yet made; made ids are kept in plan-ids.json beside this script, so a rerun adds
//     nothing twice. --sync also brings the titles, descriptions and statuses of made Tasks in line.
//   - A Task waiting on an owner decision not yet answered (answered.json beside this script) is added blocked,
//     with the decision named; every other Task is added todo, so the Director starts it once its `after` is done.
//
// Usage: bun .scratch/settings-agents/make-tickets.ts [--root <repo>] [--dry-run] [--files-only] [--limit <n>] [--sync]
// No machine is named: the Director places each Task by the charter's spawn order.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

type Task = {
  key: string;
  slug: string;
  title: string;
  after: string[];
  decisions: string[];
  agent: string;
  harness: string;
  what: string;
  accept: string[];
  try: string[];
};
type Feature = { key: string; title: string; desc: string; tasks: Task[] };
type Tickets = {
  spec: string;
  priority: string;
  epic: { title: string; desc: string };
  features: Feature[];
};

const here = dirname(import.meta.path);
const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const dryRun = args.includes("--dry-run");
const filesOnly = args.includes("--files-only");
const sync = args.includes("--sync");
const root = flag("root");
if (!filesOnly && !root) {
  console.error(
    "usage: make-tickets.ts --root <repo> [--dry-run] [--files-only] [--limit <n>] [--sync]",
  );
  process.exit(2);
}

const tickets: Tickets = JSON.parse(
  readFileSync(join(here, "tickets.json"), "utf8"),
);
const answeredFile = join(here, "answered.json");
// { "D1": "<the owner's words>", ... }
const answered: Record<string, string> = existsSync(answeredFile)
  ? JSON.parse(readFileSync(answeredFile, "utf8"))
  : {};
const DECISIONS = ["D1", "D2", "D3", "D4", "D5"];
const tasks = tickets.features.flatMap((f) => f.tasks);

// Checks: at most 5 features, keys unique, every `after` names an earlier Task, decisions known,
// every Task has try-it steps.
const problems: string[] = [];
if (tickets.features.length > 5)
  problems.push(`${tickets.features.length} features: an epic has at most 5`);
const seen = new Set<string>();
for (const t of tasks) {
  if (seen.has(t.key)) problems.push(`${t.key}: duplicate key`);
  for (const a of t.after)
    if (!seen.has(a))
      problems.push(`${t.key}: after ${a}, which is not an earlier Task`);
  for (const d of t.decisions)
    if (!DECISIONS.includes(d)) problems.push(`${t.key}: unknown decision ${d}`);
  if (t.try.length === 0) problems.push(`${t.key}: no try-it steps`);
  seen.add(t.key);
}
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}

const number = new Map(
  tasks.map((t, i) => [t.key, String(i + 1).padStart(2, "0")]),
);
const ticketPath = (t: Task) =>
  `.scratch/settings-agents/issues/${number.get(t.key)}-${t.slug}.md`;
const idsFile = join(here, "plan-ids.json");
const ids: Record<string, string> = existsSync(idsFile)
  ? JSON.parse(readFileSync(idsFile, "utf8"))
  : {};
const waitingOn = (t: Task) => t.decisions.filter((d) => !(d in answered));
const decisionLine = (t: Task) =>
  t.decisions.length === 0
    ? "None"
    : t.decisions
        .map((d) =>
          d in answered
            ? `${d} answered: "${answered[d]}"`
            : `${d} (P10.SS1.SH1.T170.${d}), waiting for the owner`,
        )
        .join("; ");

// Ticket files.
const issues = join(here, "issues");
if (!dryRun) {
  rmSync(issues, { recursive: true, force: true });
  mkdirSync(issues, { recursive: true });
}
for (const f of tickets.features)
  for (const t of f.tasks) {
    const blockedBy =
      t.after.length === 0
        ? "None (can start immediately)"
        : t.after
            .map((a) => {
              const b = tasks.find((x) => x.key === a) as Task;
              return `${number.get(a)} (${b.title})${ids[a] ? `, plan ${ids[a]}` : ""}`;
            })
            .join("; ");
    const body = [
      `# ${number.get(t.key)}: ${t.title}`,
      "",
      ...(ids[t.key] ? [`**Plan Task:** ${ids[t.key]}`, ""] : []),
      `**Feature:** ${f.title}`,
      "",
      `**Agent template:** ${t.agent} (${t.harness})`,
      "",
      `**Blocked by:** ${blockedBy}`,
      "",
      `**Owner decisions:** ${decisionLine(t)}`,
      "",
      `**Status:** ${waitingOn(t).length > 0 ? "needs-info" : "ready-for-agent"}`,
      "",
      `**Spec:** ${tickets.spec}`,
      "",
      "## What to build",
      "",
      t.what,
      "",
      "## Acceptance",
      "",
      ...t.accept.map((a) => `- [ ] ${a}`),
      "- [ ] `bun run check` passes",
      "",
      "## Try it",
      "",
      ...t.try.map((s, i) => `${i + 1}. ${s}`),
      "",
    ].join("\n");
    if (dryRun) console.log(`would write ${ticketPath(t)}`);
    else
      writeFileSync(join(issues, `${number.get(t.key)}-${t.slug}.md`), body);
  }
if (filesOnly) process.exit(0);

// Plan entries.
const save = () => {
  if (!dryRun) writeFileSync(idsFile, `${JSON.stringify(ids, null, 2)}\n`);
};

function fleetctl(argv: string[]): string {
  const full = [...argv, "--root", root as string];
  if (dryRun) {
    console.log(`fleetctl ${full.map((a) => JSON.stringify(a)).join(" ")}`);
    return "added DRY";
  }
  const r = Bun.spawnSync(["fleetctl", ...full], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = `${r.stdout.toString()}${r.stderr.toString()}`.trim();
  if (r.exitCode !== 0) {
    save();
    throw new Error(`fleetctl ${argv.slice(0, 3).join(" ")} failed: ${out}`);
  }
  return out;
}

// --limit <n>: make at most n new plan entries this run (try one, then a few, then all).
const limit = Number(flag("limit") ?? Number.POSITIVE_INFINITY);
let made = 0;
const valueOf = (argv: string[], name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

function add(key: string, argv: string[]): string {
  const existing = ids[key];
  if (existing) {
    if (sync) {
      const title = valueOf(argv, "--title");
      const desc = valueOf(argv, "--desc");
      fleetctl([
        "plan",
        "set",
        existing,
        ...(title ? ["--title", title] : []),
        ...(desc ? ["--desc", desc] : []),
      ]);
    }
    return existing;
  }
  if (made >= limit) {
    save();
    console.log(`stopped at --limit ${limit}`);
    process.exit(0);
  }
  made++;
  const out = fleetctl(["plan", "add", ...argv]);
  const m = out.match(/added (\S+)/);
  if (!m) throw new Error(`no id in: ${out}`);
  const id = m[1] as string;
  ids[key] = id;
  save();
  console.log(`${key} -> ${id}`);
  return id;
}

// A Task's status: blocked while it waits on an unanswered decision, else todo.
function setStatus(t: Task, id: string) {
  const waiting = waitingOn(t);
  if (waiting.length > 0)
    fleetctl([
      "plan",
      "block",
      id,
      "--reason",
      `waiting for the owner's ${waiting.map((d) => `P10.SS1.SH1.T170.${d}`).join(", ")}`,
    ]);
  else fleetctl(["plan", "set", id, "--status", "todo"]);
}

const epic = add("E1", [
  "--level",
  "epic",
  "--title",
  tickets.epic.title,
  "--desc",
  `Priority: ${tickets.priority}. ${tickets.epic.desc} Spec: ${tickets.spec}.`,
]);
for (const f of tickets.features) {
  const feature = add(f.key, [
    "--level",
    "feature",
    "--parent",
    epic,
    "--title",
    f.title,
    "--desc",
    `Priority: ${tickets.priority}. ${f.desc} Spec: ${tickets.spec}.`,
  ]);
  const sprint = add(`${f.key}.S1`, [
    "--level",
    "sprint",
    "--parent",
    feature,
    "--title",
    f.title,
  ]);
  for (const t of f.tasks) {
    const after = t.after
      .map((a) => ids[a])
      .filter(Boolean)
      .join(",");
    const desc = [
      t.what,
      `Agent template: ${t.agent} (${t.harness}).`,
      `Owner decisions: ${decisionLine(t)}.`,
      `Acceptance: ${t.accept.join("; ")}; bun run check passes.`,
      `Try it: ${t.try.map((s, i) => `(${i + 1}) ${s}`).join(" ")}`,
      `Ticket: ${ticketPath(t)}. Spec: ${tickets.spec}.`,
    ].join(" ");
    const isNew = !ids[t.key];
    const id = add(t.key, [
      "--level",
      "task",
      "--parent",
      sprint,
      "--title",
      t.title,
      "--desc",
      desc,
      "--priority",
      tickets.priority,
      "--agent",
      t.agent,
      ...(after ? ["--after", after] : []),
    ]);
    if (isNew || sync) setStatus(t, id);
  }
}
save();
console.log(
  `done: ${Object.keys(ids).length} plan entries recorded in plan-ids.json`,
);
