// Generates the live-store tickets from tickets.json (the source of truth). Copied from
// .scratch/cloudroom-integration/make-tickets.ts (task P10.SS1.SH1.T156) with this folder's paths; features say
// which held decisions they answer where that script said "review".
//   - one ticket file per Task under issues/NN-<slug>.md (rewritten on every run);
//   - the plan tree (epics, features, sprints, tasks, work items) through `fleetctl plan add`, only for entries
//     not yet made; made ids are kept in plan-ids.json beside this script, so a rerun adds nothing twice.
// An epic holds at most 5 features (owner, 18 Dec 10:58).
//
// Usage: bun .scratch/live-store/make-tickets.ts --root <repo> --mac <sector> --pc <sector> --rog <sector> [--tickets <file>] [--dry-run] [--files-only] [--limit <n>] [--sync]
// Sector names are passed in, not kept here: this folder is committed to a public repo.
// --tickets names another tickets file in this folder (default tickets.json). That file may set "issues" (its ticket
// folder, default issues) and "ids" (its ids file, default plan-ids.json). A Task may carry "tryIt" (plain steps the
// owner runs to see it work) and "migration" (what moves from the existing tool it overlaps, what is kept, what is
// retired and how old records are carried over); both go into its ticket and its plan description.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

type Item = { title: string; machine: Machine; cls: string; model: string; blocked?: string };
type Task = {
  key: string;
  slug: string;
  title: string;
  machine: Machine;
  after: string[];
  what: string;
  accept: string[];
  tryIt?: string[];
  migration?: string[];
  priority?: string; // overrides the feature's, e.g. blocking work that inherits what waits on it
  items: Item[];
};
type Sprint = { title: string; tasks: Task[] };
type Feature = { key: string; title: string; review: string; priority: string; desc: string; sprints: Sprint[] };
type Epic = { key: string; title: string; priority: string; desc: string; features: Feature[] };
type Tickets = { spec: string; status?: string; issues?: string; ids?: string; epics: Epic[] };
type Machine = "mac" | "pc" | "rog";

const MAX_FEATURES_PER_EPIC = 5;

const here = dirname(import.meta.path);
const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const dryRun = args.includes("--dry-run");
const filesOnly = args.includes("--files-only");
const root = flag("root");
const sectors: Record<Machine, string | undefined> = { mac: flag("mac"), pc: flag("pc"), rog: flag("rog") };
if (!filesOnly && (!root || !sectors.mac || !sectors.pc || !sectors.rog)) {
  console.error(
    "usage: make-tickets.ts --root <repo> --mac <sector> --pc <sector> --rog <sector> [--dry-run] [--files-only] [--limit <n>] [--sync]",
  );
  process.exit(2);
}

const tickets: Tickets = JSON.parse(readFileSync(join(here, flag("tickets") ?? "tickets.json"), "utf8"));
const issuesDir = tickets.issues ?? "issues";
const MACHINE_NAME: Record<Machine, string> = { mac: "Mac", pc: "PC", rog: "ROG" };
const SHIP_CLASS: Record<string, string> = { "claude-code": "Claude Code", antigravity: "Antigravity" };
const MODEL_NAME: Record<string, string> = {
  opus: "Opus",
  sonnet: "Sonnet",
  haiku: "Haiku",
  carbon: "Gemini Carbon",
  neon: "Gemini Neon",
  hydrogen: "Gemini Hydrogen",
};

// Checks: at most 5 features per epic; every key unique; every `after` names an earlier Task; every machine,
// class and model known.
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
const ticketPath = (t: Task) => `.scratch/live-store/${issuesDir}/${number.get(t.key)}-${t.slug}.md`;
const assignment = (it: { machine: Machine; cls: string; model: string }) =>
  `${MACHINE_NAME[it.machine]} · ${SHIP_CLASS[it.cls]} · ${MODEL_NAME[it.model]}`;

// Ticket files (they show the plan ids once the plan entries exist).
const idsFile = join(here, tickets.ids ?? "plan-ids.json");
const ids: Record<string, string> = existsSync(idsFile) ? JSON.parse(readFileSync(idsFile, "utf8")) : {};
const issues = join(here, issuesDir);
if (!dryRun) {
  rmSync(issues, { recursive: true, force: true });
  mkdirSync(issues, { recursive: true });
}
for (const { epic, feature: f, sprint: s, task: t } of placed) {
  const blockedBy =
    t.after.length === 0
      ? "None (can start immediately)"
      : t.after
          .map((a) => {
            const b = tasks.find((x) => x.key === a) as Task;
            return `${number.get(a)} (${b.title})`;
          })
          .join(", ");
  const body = [
    `# ${number.get(t.key)}: ${t.title}`,
    "",
    `**Epic:** ${epic.title}. **Feature:** ${f.title} (decisions ${f.review}). **Sprint:** ${s.title}.`,
    "",
    ...(ids[t.key] ? [`**Plan Task:** ${ids[t.key]}`, ""] : []),
    `**What to build:** ${t.what}`,
    "",
    ...(t.priority ?? f.priority ? [`**Priority:** ${t.priority ?? f.priority}`, ""] : []),
    `**Blocked by:** ${blockedBy}`,
    "",
    `**Status:** ${tickets.status ?? "ready-for-agent"}`,
    "",
    `**Spec:** ${tickets.spec}`,
    "",
    ...t.accept.map((a) => `- [ ] ${a}`),
    "- [ ] `bun run check` passes",
    "",
    ...(t.tryIt?.length ? ["## Try it", "", ...t.tryIt.map((s, i) => `${i + 1}. ${s}`), ""] : []),
    ...(t.migration?.length ? ["## Migration", "", ...t.migration.map((s) => `- ${s}`), ""] : []),
    "## Work items",
    "",
    "| Plan id | Work item | Machine · Ship Class · Model |",
    "| --- | --- | --- |",
    ...t.items.map(
      (it, i) =>
        `| ${ids[`${t.key}.I${i + 1}`] ?? i + 1} | ${it.title}${it.blocked ? ` (${it.blocked})` : ""} | ${assignment(it)} |`,
    ),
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

// --sync: also bring entries already made in line with tickets.json (title and description; a Target
// no longer marked blocked there is released if the plan still holds it blocked). Status is otherwise left alone.
const sync = args.includes("--sync");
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
      const priority = valueOf(argv, "--priority");
      const after = valueOf(argv, "--after");
      const isTask = valueOf(argv, "--level") === "task";
      fleetctl([
        "plan", "set", existing,
        ...(title ? ["--title", title] : []),
        ...(desc ? ["--desc", desc] : []),
        ...(priority ? ["--priority", priority] : []),
        ...(isTask && after ? ["--after", after] : []),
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

for (const e of tickets.epics) {
  const epic = add(e.key, ["--level", "epic", "--title", e.title, "--desc", `Priority: ${e.priority}. ${e.desc}`]);
  for (const f of e.features) {
    const feature = add(f.key, [
      "--level", "feature", "--parent", epic, "--title", f.title,
      "--desc", `Priority: ${f.priority}. Decisions ${f.review}. ${f.desc}`,
    ]);
    f.sprints.forEach((s, si) => {
      const sprint = add(`${f.key}.S${si + 1}`, ["--level", "sprint", "--parent", feature, "--title", s.title]);
      for (const t of s.tasks) {
        const after = t.after
          .map((a) => ids[a])
          .filter(Boolean)
          .join(",");
        const desc = [
          t.what,
          `Acceptance: ${t.accept.join("; ")}; bun run check passes.`,
          ...(t.tryIt?.length ? [`Try it: ${t.tryIt.join(" Then: ")}`] : []),
          ...(t.migration?.length ? [`Migration: ${t.migration.join(" ")}`] : []),
          `Ticket: ${ticketPath(t)}. Spec: ${tickets.spec}.`,
        ].join(" ");
        const task = add(t.key, [
          "--level", "task", "--parent", sprint, "--title", t.title, "--desc", desc,
          "--priority", t.priority ?? f.priority, "--machine", sectors[t.machine] as string,
          ...(after ? ["--after", after] : []),
        ]);
        t.items.forEach((it, ii) => {
          const key = `${t.key}.I${ii + 1}`;
          const wasMade = Boolean(ids[key]);
          const item = add(key, [
            "--level", "item", "--parent", task, "--title", it.title,
            "--desc", `Machine: ${MACHINE_NAME[it.machine]} (${sectors[it.machine]}). Ship Class: ${it.cls}. Model: ${it.model}.${it.blocked ? ` ${it.blocked}.` : ""}`,
          ]);
          if (it.blocked && !wasMade) fleetctl(["plan", "block", item, "--reason", it.blocked]);
          if (!it.blocked && wasMade && sync && !dryRun && /^status: blocked$/m.test(fleetctl(["plan", "show", item])))
            fleetctl(["plan", "set", item, "--status", "backlog"]);
        });
      }
    });
  }
}
save();
console.log(`done: ${Object.keys(ids).length} plan entries recorded in ${tickets.ids ?? "plan-ids.json"}`);
