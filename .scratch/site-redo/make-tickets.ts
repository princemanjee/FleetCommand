// Generates the site redo tickets from tickets.json (the source of truth), the way the cloudroom integration's
// make-tickets.ts does:
//   - one ticket file per Task under issues/NN-<slug>.md (rewritten on every run), with its try-it steps;
//   - the plan tree (epic, features, sprints, tasks, work items) through `fleetctl plan add`, only for entries not
//     yet made; made ids are kept in plan-ids.json beside this script, so a rerun adds nothing twice;
//   - a Task that waits on the owner's site decisions (P10.SS1.SH1.T159.Dn) is blocked with a reason naming them,
//     so the standing order never unblocks it (src/outside-block.ts); the First Mate lifts it once they are answered.
//
// Usage: bun .scratch/site-redo/make-tickets.ts --root <repo> --mac <sector> --pc <sector> [--dry-run] [--files-only] [--limit <n>] [--sync]
// Sector names are passed in, not kept here: this folder is committed to a repository that will be public.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

type Machine = "mac" | "pc";
type Item = { title: string; machine: Machine; cls: string; model: string };
type Task = {
  key: string;
  slug: string;
  title: string;
  machine: Machine;
  after: string[];
  waits: string[];
  what: string;
  accept: string[];
  tryit: string[];
  items: Item[];
};
type Sprint = { title: string; tasks: Task[] };
type Feature = { key: string; title: string; priority: string; desc: string; sprints: Sprint[] };
type Epic = { key: string; title: string; priority: string; desc: string; features: Feature[] };
type Tickets = { spec: string; decisions: string; epics: Epic[] };

const MAX_FEATURES_PER_EPIC = 5;
const FOLDER = ".scratch/site-redo";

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
const sectors: Record<Machine, string | undefined> = { mac: flag("mac"), pc: flag("pc") };
if (!filesOnly && (!root || !sectors.mac || !sectors.pc)) {
  console.error(
    "usage: make-tickets.ts --root <repo> --mac <sector> --pc <sector> [--dry-run] [--files-only] [--limit <n>] [--sync]",
  );
  process.exit(2);
}

const tickets: Tickets = JSON.parse(readFileSync(join(here, "tickets.json"), "utf8"));
const MACHINE_NAME: Record<Machine, string> = { mac: "Mac", pc: "PC" };
const SHIP_CLASS: Record<string, string> = { "claude-code": "Claude Code", antigravity: "Antigravity" };
const MODEL_NAME: Record<string, string> = {
  opus: "Opus",
  sonnet: "Sonnet",
  haiku: "Haiku",
  carbon: "Gemini Carbon",
  neon: "Gemini Neon",
  hydrogen: "Gemini Hydrogen",
};
const DECISION = /^D\d+$/;

// Checks: at most 5 features per epic; every key unique; every `after` names an earlier Task; every `waits` is a
// decision number; every machine, class and model known; every Task has try-it steps.
type Placed = { epic: Epic; feature: Feature; sprint: Sprint; task: Task };
const placed: Placed[] = tickets.epics.flatMap((epic) =>
  epic.features.flatMap((feature) =>
    feature.sprints.flatMap((sprint) => sprint.tasks.map((task) => ({ epic, feature, sprint, task }))),
  ),
);
const tasks = placed.map((p) => p.task);
const problems: string[] = [];
const keys = new Set<string>();
for (const e of tickets.epics) {
  if (e.features.length > MAX_FEATURES_PER_EPIC)
    problems.push(`${e.key}: ${e.features.length} features, more than ${MAX_FEATURES_PER_EPIC}`);
  for (const k of [e.key, ...e.features.map((f) => f.key)]) {
    if (keys.has(k)) problems.push(`${k}: duplicate key`);
    keys.add(k);
  }
}
const seen = new Set<string>();
for (const t of tasks) {
  if (seen.has(t.key) || keys.has(t.key)) problems.push(`${t.key}: duplicate key`);
  for (const a of t.after) if (!seen.has(a)) problems.push(`${t.key}: after ${a}, which is not an earlier Task`);
  for (const w of t.waits) if (!DECISION.test(w)) problems.push(`${t.key}: waits on ${w}, not a decision number`);
  if (t.tryit.length === 0) problems.push(`${t.key}: no try-it steps`);
  seen.add(t.key);
  for (const it of [{ machine: t.machine, cls: "claude-code", model: "opus" }, ...t.items]) {
    if (!(it.machine in MACHINE_NAME)) problems.push(`${t.key}: unknown machine ${it.machine}`);
    if (!(it.cls in SHIP_CLASS)) problems.push(`${t.key}: unknown Ship Class ${it.cls}`);
    if (!(it.model in MODEL_NAME)) problems.push(`${t.key}: unknown model ${it.model}`);
    if (it.cls === "claude-code" && !["opus", "sonnet", "haiku"].includes(it.model))
      problems.push(`${t.key}: ${it.model} is not a Claude model`);
    if (it.cls === "antigravity" && !["carbon", "neon", "hydrogen"].includes(it.model))
      problems.push(`${t.key}: ${it.model} is not a Gemini model`);
  }
}
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}

const number = new Map(tasks.map((t, i) => [t.key, String(i + 1).padStart(2, "0")]));
const ticketPath = (t: Task) => `${FOLDER}/issues/${number.get(t.key)}-${t.slug}.md`;
const assignment = (it: { machine: Machine; cls: string; model: string }) =>
  `${MACHINE_NAME[it.machine]} · ${SHIP_CLASS[it.cls]} · ${MODEL_NAME[it.model]}`;
const decisionIds = (t: Task) => t.waits.map((w) => `${tickets.decisions}.${w}`);
const waitReason = (t: Task) =>
  `waits on the owner's site decisions ${decisionIds(t).join(", ")} (Decisions page); the First Mate unblocks it once they are all answered`;

// Ticket files (they show the plan ids once the plan entries exist).
const idsFile = join(here, "plan-ids.json");
const ids: Record<string, string> = existsSync(idsFile) ? JSON.parse(readFileSync(idsFile, "utf8")) : {};
const issues = join(here, "issues");
if (!dryRun) {
  rmSync(issues, { recursive: true, force: true });
  mkdirSync(issues, { recursive: true });
}
for (const { epic, feature: f, sprint: s, task: t } of placed) {
  const blockedBy = [
    ...t.after.map((a) => `${number.get(a)} (${(tasks.find((x) => x.key === a) as Task).title})`),
    ...decisionIds(t).map((d) => `the owner's decision ${d}`),
  ];
  const body = [
    `# ${number.get(t.key)}: ${t.title}`,
    "",
    `**Epic:** ${epic.title}. **Feature:** ${f.title}. **Sprint:** ${s.title}.`,
    "",
    ...(ids[t.key] ? [`**Plan Task:** ${ids[t.key]}`, ""] : []),
    `**What to build:** ${t.what}`,
    "",
    `**Blocked by:** ${blockedBy.length === 0 ? "None (can start immediately)" : blockedBy.join(", ")}`,
    "",
    `**Status:** ${t.waits.length > 0 ? "needs-info (waits on the owner's decisions)" : "ready-for-agent"}`,
    "",
    `**Spec:** ${tickets.spec}`,
    "",
    ...t.accept.map((a) => `- [ ] ${a}`),
    "- [ ] `bun run check` passes",
    "",
    "## Try it",
    "",
    ...t.tryit.map((s, i) => `${i + 1}. ${s}`),
    "",
    "## Work items",
    "",
    "| Plan id | Work item | Machine · Ship Class · Model |",
    "| --- | --- | --- |",
    ...t.items.map((it, i) => `| ${ids[`${t.key}.I${i + 1}`] ?? i + 1} | ${it.title} | ${assignment(it)} |`),
    "",
  ].join("\n");
  if (dryRun) console.log(`would write ${ticketPath(t)}`);
  else writeFileSync(join(issues, `${number.get(t.key)}-${t.slug}.md`), body);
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
  const r = Bun.spawnSync(["fleetctl", ...full], { stdout: "pipe", stderr: "pipe" });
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

function add(key: string, argv: string[]): { id: string; isNew: boolean } {
  const existing = ids[key];
  if (existing) {
    if (sync) {
      const title = valueOf(argv, "--title");
      const desc = valueOf(argv, "--desc");
      const after = valueOf(argv, "--after");
      fleetctl([
        "plan", "set", existing,
        ...(title ? ["--title", title] : []),
        ...(desc ? ["--desc", desc] : []),
        ...(after ? ["--after", after] : []),
      ]);
    }
    return { id: existing, isNew: false };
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
  return { id, isNew: true };
}

for (const e of tickets.epics) {
  const epic = add(e.key, ["--level", "epic", "--title", e.title, "--desc", `Priority: ${e.priority}. ${e.desc}`]).id;
  for (const f of e.features) {
    const feature = add(f.key, [
      "--level", "feature", "--parent", epic, "--title", f.title, "--desc", `Priority: ${f.priority}. ${f.desc}`,
    ]).id;
    f.sprints.forEach((s, si) => {
      const sprint = add(`${f.key}.S${si + 1}`, ["--level", "sprint", "--parent", feature, "--title", s.title]).id;
      for (const t of s.tasks) {
        const after = t.after
          .map((a) => ids[a])
          .filter(Boolean)
          .join(",");
        const desc = [
          t.what,
          `Acceptance: ${t.accept.join("; ")}; bun run check passes.`,
          `Try it: ${t.tryit.map((x, i) => `(${i + 1}) ${x}`).join(" ")}`,
          ...(t.waits.length > 0 ? [`Waits on: ${decisionIds(t).join(", ")}.`] : []),
          `Ticket: ${ticketPath(t)}. Spec: ${tickets.spec}.`,
        ].join(" ");
        const task = add(t.key, [
          "--level", "task", "--parent", sprint, "--title", t.title, "--desc", desc,
          "--priority", f.priority, "--machine", sectors[t.machine] as string,
          ...(after ? ["--after", after] : []),
        ]);
        t.items.forEach((it, ii) => {
          add(`${t.key}.I${ii + 1}`, [
            "--level", "item", "--parent", task.id, "--title", it.title,
            "--desc", `Machine: ${MACHINE_NAME[it.machine]} (${sectors[it.machine]}). Ship Class: ${it.cls}. Model: ${it.model}.`,
          ]);
        });
        // A new Task that waits is blocked; with --sync an existing one is blocked again so its reason names every
        // decision it now waits on. A Task already started or done is left alone.
        if (t.waits.length > 0 && (task.isNew || (sync && !dryRun && /^status: (backlog|blocked)$/m.test(fleetctl(["plan", "show", task.id])))))
          fleetctl(["plan", "block", task.id, "--reason", waitReason(t)]);
      }
    });
  }
}
save();
console.log(`done: ${Object.keys(ids).length} plan entries recorded in plan-ids.json`);
