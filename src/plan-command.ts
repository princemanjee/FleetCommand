// `fleetctl plan ...` and `fleetctl task ...` (plan task P2.SS3.SH2.T1): the command line over
// the plan store. `plan` works on every level; `task` is the same verbs on tasks only.
import { readFileSync, writeFileSync } from "node:fs";
import { repoName } from "./fleet-home.ts";
import { LedgerError } from "./ledger.ts";
import { computeHealth, monitorSpacedock } from "./vice-admiral.ts";
import {
  isAbsolutePath,
  joinPath,
  normalizePath,
  type Platform,
} from "./paths.ts";
import {
  addItem,
  article,
  childrenOf,
  findItem,
  findRepoRoot,
  importPlan,
  type ItemChanges,
  LEVELS,
  type Level,
  listItems,
  moveItem,
  PlanError,
  type PlanItem,
  PRIORITIES,
  type Priority,
  readPlan,
  requirePlan,
  STATUSES,
  type Status,
  type StatusVerb,
  serializePlan,
  setItem,
  updatePlan,
} from "./plan-store.ts";

export interface PlanCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Where relative paths and the default repository are taken from. */
  cwd?: string;
  platform?: Platform;
  home?: string;
}

type Group = "plan" | "task";

const VALUE_FLAGS: Record<string, string[]> = {
  add: [
    "level",
    "parent",
    "id",
    "title",
    "desc",
    "status",
    "ref",
    "after",
    "priority",
    "assignee",
  ],
  set: ["title", "desc", "status", "ref", "after", "priority", "assignee"],
  list: ["level", "status", "parent"],
  show: [],
  start: [],
  done: [],
  block: ["reason"],
  import: [],
  export: [],
  health: [],
  init: ["title", "project"],
};
const BOOL_FLAGS: Record<string, string[]> = {
  import: ["replace"],
  health: ["json", "record"],
  list: ["json"],
  init: [],
};

export const PLAN_USAGE = [
  "Usage: fleetctl plan import <file> [--replace]",
  "       fleetctl plan init [--title <text>] [--project <name>]",
  "       fleetctl plan export [file]",
  "       fleetctl plan add --level <epic|feature|sprint|task|item> --title <text> [--parent <id>] [--id <id>] [--desc <text>] [--status <s>] [--ref <n>] [--after <ids>] [--priority <p>] [--assignee <agent>]",
  "       fleetctl plan list|ls [--level <l>] [--status <s>] [--parent <id>] [--json]",
  "       fleetctl plan show|start|done <id>   |   fleetctl plan block <id> [--reason <text>]",
  "       fleetctl plan set <id> [--title <t>] [--desc <t>] [--status <s>] [--ref <n>] [--after <ids>] [--priority <p>] [--assignee <agent>]",
  "       fleetctl task add|list|show|set|start|done|block ...   (the same verbs, tasks only; task add takes --parent but no --level)",
  "       fleetctl plan health [--json] [--record]   (readiness, gate state and drift of every Planet, Space Station and Ship; --record writes the changes to the ledger)",
  "       every command also takes --root <path> (default: the current folder's repository)",
];

interface Parsed {
  flags: Map<string, string | true>;
  positional: string[];
}

function parseArgs(verb: string, rest: string[]): Parsed {
  const values = [...(VALUE_FLAGS[verb] ?? []), "root"];
  const bools = BOOL_FLAGS[verb] ?? [];
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.slice(2, eq === -1 ? undefined : eq);
    if (bools.includes(name)) {
      if (eq !== -1) throw new PlanError(`--${name} takes no value`);
      flags.set(name, true);
    } else if (values.includes(name)) {
      let value: string;
      if (eq !== -1) value = a.slice(eq + 1);
      else {
        const next = rest[i + 1];
        if (next === undefined) throw new PlanError(`--${name} needs a value`);
        value = next;
        i++;
      }
      if (flags.has(name)) throw new PlanError(`--${name} given twice`);
      flags.set(name, value);
    } else throw new PlanError(`unknown option --${name} for ${verb}`);
  }
  return { flags, positional };
}

function str(p: Parsed, name: string): string | undefined {
  const v = p.flags.get(name);
  return typeof v === "string" ? v : undefined;
}

function pick<T extends string>(
  p: Parsed,
  name: string,
  list: readonly T[],
): T | undefined {
  const v = str(p, name);
  if (v === undefined) return undefined;
  if (!(list as readonly string[]).includes(v))
    throw new PlanError(
      `--${name}: expected one of ${list.map((s) => `"${s}"`).join(", ")}, got "${v}"`,
    );
  return v as T;
}

function int(p: Parsed, name: string): number | undefined {
  const v = str(p, name);
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v))
    throw new PlanError(`--${name}: expected a whole number, got "${v}"`);
  return Number(v);
}

/** `--assignee <agent>`; `none` takes the assignee off (set). The name is checked like an agent's. */
function assigneeOf(p: Parsed): string | undefined {
  const v = str(p, "assignee");
  if (v === undefined) return undefined;
  if (v === "none") return "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v))
    throw new PlanError(`--assignee: not an agent name: "${v}"`);
  return v;
}

function ids(p: Parsed, name: string): string[] | undefined {
  const v = str(p, name);
  if (v === undefined) return undefined;
  return v
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

function expectPositional(p: Parsed, verb: string, n: number): void {
  if (p.positional.length !== n)
    throw new PlanError(
      n === 0
        ? `${verb} takes no arguments`
        : `${verb} needs ${n === 1 ? "one argument" : `${n} arguments`}`,
    );
}

function pad(rows: string[][]): string[] {
  const widths: number[] = [];
  for (const r of rows)
    r.forEach((c, i) => {
      widths[i] = Math.max(widths[i] ?? 0, c.length);
    });
  return rows.map((r) =>
    r
      .map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] ?? 0)))
      .join("  "),
  );
}

function showItem(
  item: PlanItem,
  labels: Record<Level, string>,
  children: number,
): string[] {
  const lines = [
    `id: ${item.id}`,
    `level: ${item.level} (${labels[item.level]})`,
    `parent: ${item.parent ?? "none"}`,
    `title: ${item.title}`,
    `status: ${item.status}`,
  ];
  if (item.level === "task") {
    lines.push(`priority: ${item.priority}`);
    lines.push(`ref: ${item.ref}`);
    if (item.assignee !== undefined) lines.push(`assignee: ${item.assignee}`);
    lines.push(
      `after: ${item.after && item.after.length > 0 ? item.after.join(", ") : "none"}`,
    );
  }
  if (item.verification !== undefined) {
    lines.push(
      `verification: windows=${item.verification.windows ?? "none"}, macos=${item.verification.macos ?? "none"}`,
    );
  }
  lines.push(`children: ${children}`);
  lines.push(`desc: ${item.desc}`);
  return lines;
}

function requireTask(item: PlanItem, group: Group): void {
  if (group === "task" && item.level !== "task")
    throw new PlanError(
      `${item.id} is ${article(item.level)} ${item.level}, not a task`,
    );
}

/** Run one `plan` or `task` command; returns the exit code. */
export async function runPlanCommand(
  group: Group,
  args: string[],
  o: PlanCommandOptions,
): Promise<number> {
  const name = `fleetctl ${group}`;
  const verb = args[0] === "ls" ? "list" : args[0];
  const allowed =
    group === "plan"
      ? Object.keys(VALUE_FLAGS)
      : Object.keys(VALUE_FLAGS).filter(
          (v) =>
            v !== "import" && v !== "export" && v !== "health" && v !== "init",
        );
  if (verb === undefined || !allowed.includes(verb)) {
    for (const l of PLAN_USAGE) o.err(l);
    return 1;
  }
  try {
    const p = parseArgs(verb, args.slice(1));
    const platform = o.platform ?? (process.platform as Platform);
    const pathOpts = { platform, home: o.home };
    const cwd = o.cwd ?? ".";
    const root = findRepoRoot(str(p, "root") ?? cwd, pathOpts);
    const so = { platform, home: o.home };
    const resolve = (file: string): string =>
      isAbsolutePath(file, { ...pathOpts, home: o.home ?? "~" })
        ? normalizePath(file, pathOpts)
        : joinPath(pathOpts, normalizePath(cwd, pathOpts), file);

    switch (verb) {
      case "init": {
        expectPositional(p, verb, 0);
        if (readPlan(root, so) !== undefined) {
          o.out("already initialized");
          return 0;
        }
        const name = repoName(root, platform);
        const title = str(p, "title") ?? `${name} plan`;
        const project = str(p, "project") ?? name;
        await updatePlan(root, so, (cur) => ({
          plan: cur ?? {
            title,
            project,
            labels: {
              epic: "Planet",
              feature: "Space Station",
              sprint: "Ship",
              task: "Task",
              item: "Target",
            },
            items: [],
          },
          result: null,
        }));
        o.out("initialized plan");
        return 0;
      }
      case "import": {
        expectPositional(p, verb, 1);
        const file = resolve(p.positional[0] as string);
        let text: string;
        try {
          text = readFileSync(file, "utf8");
        } catch (e) {
          throw new PlanError(`cannot read ${file}: ${(e as Error).message}`);
        }
        const r = await importPlan(root, text, {
          ...so,
          replace: p.flags.get("replace") === true,
        });
        o.out(`imported ${r.items} items`);
        return 0;
      }
      case "export": {
        if (p.positional.length > 1)
          throw new PlanError("export takes at most one file");
        const text = serializePlan(requirePlan(root, so));
        const dest = p.positional[0];
        if (dest === undefined) o.out(text.replace(/\n$/, ""));
        else {
          const file = resolve(dest);
          writeFileSync(file, text);
          o.out(`exported to ${file}`);
        }
        return 0;
      }
      case "health": {
        expectPositional(p, verb, 0);
        requirePlan(root, so);
        if (p.flags.get("record") === true) await monitorSpacedock(root, so);
        const health = computeHealth(root, so);
        if (p.flags.get("json") === true)
          o.out(JSON.stringify(health, null, 2));
        else
          for (const l of pad(
            health.items.map((i) => [
              i.id,
              i.rank,
              i.ready ? "ready" : "not ready",
              i.title,
            ]),
          ))
            o.out(l);
        return 0;
      }
      case "list": {
        expectPositional(p, verb, 0);
        const plan = requirePlan(root, so);
        const level = group === "task" ? "task" : pick(p, "level", LEVELS);
        if (group === "task" && str(p, "level") !== undefined)
          throw new PlanError("task list takes no --level");
        const parent = str(p, "parent");
        if (parent !== undefined) findItem(plan, parent);
        const rows = listItems(plan, {
          level,
          status: pick(p, "status", STATUSES),
          parent,
        });
        if (p.flags.get("json") === true) {
          o.out(JSON.stringify(rows, null, 2));
          return 0;
        }
        for (const l of pad(
          rows.map((i) => [i.id, i.level, i.status, i.title]),
        ))
          o.out(l);
        return 0;
      }
      case "show": {
        expectPositional(p, verb, 1);
        const plan = requirePlan(root, so);
        const item = findItem(plan, p.positional[0] as string);
        requireTask(item, group);
        for (const l of showItem(
          item,
          plan.labels,
          childrenOf(plan, item.id).length,
        ))
          o.out(l);
        return 0;
      }
      case "add": {
        expectPositional(p, verb, 0);
        const title = str(p, "title");
        if (title === undefined || title.trim() === "")
          throw new PlanError("add needs --title");
        let level: Level | undefined;
        if (group === "task") {
          if (str(p, "level") !== undefined)
            throw new PlanError("task add takes no --level");
          level = "task";
        } else {
          level = pick(p, "level", LEVELS);
          if (level === undefined) throw new PlanError("add needs --level");
        }
        const item = await addItem(
          root,
          {
            level,
            title,
            parent: str(p, "parent"),
            id: str(p, "id"),
            desc: str(p, "desc"),
            status: pick(p, "status", STATUSES),
            ref: int(p, "ref"),
            after: ids(p, "after"),
            priority: pick(p, "priority", PRIORITIES),
            assignee: assigneeOf(p),
          },
          { ...so, strictId: true },
        );
        o.out(`added ${item.id}`);
        return 0;
      }
      case "set": {
        expectPositional(p, verb, 1);
        const id = p.positional[0] as string;
        const changes: ItemChanges = {
          title: str(p, "title"),
          desc: str(p, "desc"),
          status: pick(p, "status", STATUSES) as Status | undefined,
          ref: int(p, "ref"),
          after: ids(p, "after"),
          priority: pick(p, "priority", PRIORITIES) as Priority | undefined,
          assignee: assigneeOf(p),
        };
        if (changes.title !== undefined && changes.title.trim() === "")
          throw new PlanError("--title cannot be empty");
        if (Object.values(changes).every((v) => v === undefined))
          throw new PlanError("set needs at least one option to change");
        if (group === "task")
          requireTask(findItem(requirePlan(root, so), id), group);
        const r = await setItem(root, id, changes, so);
        o.out(
          r.changed.length === 0
            ? `no change: ${id}`
            : `updated ${id}: ${r.changed.join(", ")}`,
        );
        return 0;
      }
      default: {
        expectPositional(p, verb, 1);
        const id = p.positional[0] as string;
        if (group === "task")
          requireTask(findItem(requirePlan(root, so), id), group);
        const r = await moveItem(root, id, verb as StatusVerb, {
          ...so,
          reason: verb === "block" ? str(p, "reason") : undefined,
        });
        o.out(
          r.changed
            ? `${id}: ${r.from} -> ${r.item.status}`
            : `no change: ${id} is already ${r.item.status}`,
        );
        return 0;
      }
    }
  } catch (e) {
    if (e instanceof LedgerError) {
      o.err(`${name} ${verb}: ${e.message}`);
      return 1;
    }
    if (e instanceof PlanError) {
      o.err(`${name} ${verb}: ${e.message}`);
      for (const problem of e.problems) o.err(`${name} ${verb}: ${problem}`);
      return 1;
    }
    throw e;
  }
}
