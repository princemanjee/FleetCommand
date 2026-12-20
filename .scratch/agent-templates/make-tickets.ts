// Generates the agent-template tickets from tickets.json (the source of truth):
//   - one ticket file per Task under issues/NN-<slug>.md (rewritten on every run);
//   - the plan entries (one epic, one feature, one sprint, the Tasks) through `fleetctl plan add`, only
//     for entries not yet made; made ids are kept in plan-ids.json beside this script, so a rerun adds
//     nothing twice. --sync also brings the titles and descriptions of made entries in line.
//
// Usage: bun .scratch/agent-templates/make-tickets.ts --root <repo> --machine <sector> [--dry-run] [--files-only] [--limit <n>] [--sync]
// The sector name is passed in, not kept here: this folder is committed to a repo that goes public.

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
  harness: string;
  what: string;
  accept: string[];
  try: string[];
};
type Tickets = {
  spec: string;
  epic: { title: string; desc: string };
  feature: { title: string; desc: string };
  sprint: { title: string };
  priority: string;
  tasks: Task[];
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
const machine = flag("machine");
if (!filesOnly && (!root || !machine)) {
  console.error(
    "usage: make-tickets.ts --root <repo> --machine <sector> [--dry-run] [--files-only] [--limit <n>] [--sync]",
  );
  process.exit(2);
}

const tickets: Tickets = JSON.parse(
  readFileSync(join(here, "tickets.json"), "utf8"),
);
const tasks = tickets.tasks;

// Checks: keys unique, every `after` names an earlier Task, every Task has try-it steps.
const problems: string[] = [];
const seen = new Set<string>();
for (const t of tasks) {
  if (seen.has(t.key)) problems.push(`${t.key}: duplicate key`);
  for (const a of t.after)
    if (!seen.has(a))
      problems.push(`${t.key}: after ${a}, which is not an earlier Task`);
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
  `.scratch/agent-templates/issues/${number.get(t.key)}-${t.slug}.md`;
const idsFile = join(here, "plan-ids.json");
const ids: Record<string, string> = existsSync(idsFile)
  ? JSON.parse(readFileSync(idsFile, "utf8"))
  : {};

// Ticket files.
const issues = join(here, "issues");
if (!dryRun) {
  rmSync(issues, { recursive: true, force: true });
  mkdirSync(issues, { recursive: true });
}
for (const t of tasks) {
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
    `**Harness and model:** ${t.harness}`,
    "",
    `**Blocked by:** ${blockedBy}`,
    "",
    "**Status:** ready-for-agent",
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

const epic = add("E1", [
  "--level",
  "epic",
  "--title",
  tickets.epic.title,
  "--desc",
  `Priority: ${tickets.priority}. ${tickets.epic.desc} Spec: ${tickets.spec}.`,
]);
const feature = add("E1.F1", [
  "--level",
  "feature",
  "--parent",
  epic,
  "--title",
  tickets.feature.title,
  "--desc",
  `Priority: ${tickets.priority}. ${tickets.feature.desc}`,
]);
const sprint = add("E1.F1.S1", [
  "--level",
  "sprint",
  "--parent",
  feature,
  "--title",
  tickets.sprint.title,
]);
for (const t of tasks) {
  const after = t.after
    .map((a) => ids[a])
    .filter(Boolean)
    .join(",");
  const desc = [
    t.what,
    `Harness and model: ${t.harness}.`,
    `Acceptance: ${t.accept.join("; ")}; bun run check passes.`,
    `Try it: ${t.try.map((s, i) => `(${i + 1}) ${s}`).join(" ")}`,
    `Ticket: ${ticketPath(t)}. Spec: ${tickets.spec}.`,
  ].join(" ");
  add(t.key, [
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
    "--machine",
    machine as string,
    ...(after ? ["--after", after] : []),
  ]);
}
save();
console.log(
  `done: ${Object.keys(ids).length} plan entries recorded in plan-ids.json`,
);
