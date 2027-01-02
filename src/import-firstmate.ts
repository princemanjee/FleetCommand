// `fleetctl import firstmate <home> [--on <sector>] [--dry-run] [--json]` (plan task 57): read a
// firstmate home's project list (data/projects.md) and backlog (data/backlog.md) without
// changing anything there, plan the commissioning, and on apply commission each project in
// place with its open backlog rows as tasks. Repeatable: tasks already imported are skipped.
import { existsSync, readFileSync, statSync } from "node:fs";
import { commission } from "./commission.ts";
import {
  createHcClient,
  type HcClient,
  HcError,
  HcRpcError,
} from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { LEVEL_WORDS } from "./level-words.ts";
import {
  isAbsolutePath,
  joinPath,
  normalizePath,
  type Platform,
} from "./paths.ts";
import {
  addItem,
  type Plan,
  type PlanItem,
  type Priority,
  readPlan,
  type Status,
  updatePlan,
} from "./plan-store.ts";
import { projectsRoot } from "./portable-path.ts";
import { readWholeSectorFile } from "./sector-large-file.ts";

export const IMPORT_USAGE =
  "Usage: fleetctl import firstmate <home> [--on <sector>] [--dry-run] [--json]";

export class ImportError extends Error {}

export interface FirstmateProject {
  name: string;
  /** The registered delivery mode, or null for the legacy default. */
  mode: string | null;
  description: string;
  added: string | null;
}

export interface FirstmateRow {
  id: string;
  title: string;
  repo: string | null;
  kind: string | null;
  since: string | null;
  /** The section the row sits in: `in-flight`, `queued` or the lower-cased heading. */
  section: string;
  /** The hold's text when the row is on hold. */
  hold: string | null;
  notes: string;
}

/** Parse data/projects.md: lines `- <name> [<mode> ...] - <description> (added <date>)`. */
export function parseProjects(text: string): FirstmateProject[] {
  const out: FirstmateProject[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^- (.+)$/.exec(raw.trimEnd());
    if (!m) continue;
    let rest = m[1] as string;
    const cut = /( \[| - )/.exec(rest);
    const name = (cut ? rest.slice(0, cut.index) : rest).trim();
    if (name === "") continue;
    rest = cut ? rest.slice(cut.index) : "";
    let mode: string | null = null;
    const br = /^ \[([^\]]*)\]/.exec(rest);
    if (br) {
      // Bracket tokens are order-independent; the one that is not +yolo / key=value is the mode.
      mode =
        (br[1] as string)
          .split(/\s+/)
          .find((t) => t !== "" && !t.startsWith("+") && !t.includes("=")) ??
        null;
      rest = rest.slice(br[0].length);
    }
    let description = rest.replace(/^ - /, "").trim();
    let added: string | null = null;
    const a = /\s*\(added ([^)]*)\)\s*$/.exec(description);
    if (a) {
      added = (a[1] as string).trim();
      description = description.slice(0, a.index).trim();
    }
    out.push({ name, mode, description, added });
  }
  return out;
}

function decodeHold(value: string): string {
  const m = /^fm-hold-v1:(.*)$/.exec(value);
  if (!m) return value;
  return Buffer.from(m[1] as string, "base64").toString("utf8");
}

const TRAILER =
  /\s\((repo|kind|since|hold|hold-kind|merged|done)(?::| )\s*([^()]*)\)\s*$/;

/** Parse the open (`- [ ]`) rows of data/backlog.md, with their section and note lines. */
export function parseBacklog(text: string): FirstmateRow[] {
  const rows: FirstmateRow[] = [];
  let section = "";
  let cur: { row: FirstmateRow; notes: string[] } | null = null;
  const finish = () => {
    if (cur) cur.row.notes = cur.notes.join(" ").trim();
    cur = null;
  };
  for (const raw of text.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(raw);
    if (h) {
      finish();
      section = (h[1] as string).toLowerCase().replace(/\s+/g, "-");
      continue;
    }
    const r = /^- \[( |x|X)\] (.*)$/.exec(raw);
    if (r) {
      finish();
      if (r[1] !== " ") continue;
      let body = (r[2] as string).trimEnd();
      const fields: Record<string, string> = {};
      for (let t = TRAILER.exec(body); t; t = TRAILER.exec(body)) {
        fields[t[1] as string] = (t[2] as string).trim();
        body = body.slice(0, t.index);
      }
      const split = /^(\S+) - (.*)$/.exec(body.trim());
      if (!split) continue;
      cur = {
        row: {
          id: split[1] as string,
          title: (split[2] as string).trim(),
          repo: fields.repo ?? null,
          kind: fields.kind ?? null,
          since: fields.since ?? null,
          section,
          hold: fields.hold === undefined ? null : decodeHold(fields.hold),
          notes: "",
        },
        notes: [],
      };
      rows.push(cur.row);
      continue;
    }
    // Indented lines under a row are its notes; a hold's own bookkeeping lines are skipped.
    if (cur && /^\s+\S/.test(raw) && !/^\s+Captain hold /.test(raw))
      cur.notes.push(raw.trim());
    else if (cur && raw.trim() === "") continue;
    else if (!/^\s/.test(raw)) finish();
  }
  finish();
  return rows;
}

export interface PlannedTask {
  /** The firstmate task id. */
  id: string;
  title: string;
  status: Status;
  priority: Priority;
  desc: string;
}

export interface PlannedProject {
  name: string;
  mode: string | null;
  description: string;
  /** The folder to commission, in the path style of the home's own machine. */
  folder: string;
  /** Whether the folder is a folder on this machine; null when the home is on another Sector. */
  folderExists: boolean | null;
  action: "commission" | "skip";
  reason?: string;
  tasks: PlannedTask[];
}

export interface ImportPlan {
  home: string;
  sector: string | null;
  projects: PlannedProject[];
  /** Open rows that name no listed project. */
  unmatched: { id: string; repo: string | null }[];
}

function taskOf(row: FirstmateRow): PlannedTask {
  const held = row.hold !== null;
  const status: Status = held
    ? "blocked"
    : row.section === "in-flight"
      ? "doing"
      : "todo";
  const lines = [`firstmate: ${row.id}`];
  if (row.kind) lines.push(`kind: ${row.kind}`);
  if (row.since) lines.push(`since: ${row.since}`);
  if (row.hold) lines.push(`hold: ${row.hold}`);
  if (row.notes) lines.push(row.notes);
  return {
    id: row.id,
    title: row.title,
    status,
    priority: "normal",
    desc: lines.join("\n"),
  };
}

/** The path style a home is written in (decided from the text, so it works across Sectors). */
export function platformOfPath(p: string): Platform {
  return /^[A-Za-z]:[\\/]|^\\\\|\\/.test(p) ? "win32" : "linux";
}

/** Plan the commissioning from the two files' text. `exists` answers for this machine only. */
export function planImport(
  homePath: string,
  projectsText: string,
  backlogText: string,
  o: {
    sector?: string | null;
    platform?: Platform;
    /** This machine's projects folder: a project is commissioned at `<root>/<name>`, its home, never in the firstmate home's copy. */
    root?: string | null;
  } = {},
): ImportPlan {
  const remote = (o.sector ?? null) !== null;
  const platform =
    o.platform ??
    (remote ? platformOfPath(homePath) : (process.platform as Platform));
  const p = { platform };
  const rows = parseBacklog(backlogText);
  const projects = parseProjects(projectsText);
  const matched = new Set<FirstmateRow>();
  const planned: PlannedProject[] = projects.map((proj) => {
    const root = remote ? null : (o.root ?? null);
    const folder =
      root === null
        ? joinPath(p, homePath, "projects", proj.name)
        : joinPath(p, root, proj.name);
    const mine = rows.filter(
      (r) =>
        r.repo !== null && r.repo.toLowerCase() === proj.name.toLowerCase(),
    );
    for (const r of mine) matched.add(r);
    let folderExists: boolean | null = null;
    let action: "commission" | "skip" = "commission";
    let reason: string | undefined;
    if (!remote) {
      folderExists = existsSync(folder) && statSync(folder).isDirectory();
      if (!folderExists) {
        action = "skip";
        reason =
          root === null
            ? "the project folder is not in the home's projects folder"
            : "no clone at the project's home; clone it there first";
      }
    }
    return {
      name: proj.name,
      mode: proj.mode,
      description: proj.description,
      folder,
      folderExists,
      action,
      ...(reason ? { reason } : {}),
      tasks: mine.map(taskOf),
    };
  });
  return {
    home: homePath,
    sector: o.sector ?? null,
    projects: planned,
    unmatched: rows
      .filter((r) => !matched.has(r))
      .map((r) => ({ id: r.id, repo: r.repo })),
  };
}

export interface ReadOptions {
  on?: string;
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
}

async function readRemote(
  client: HcClient,
  file: string,
  on: string,
  required: boolean,
): Promise<string> {
  try {
    return await readWholeSectorFile(client, file, { on });
  } catch (e) {
    if (!required && e instanceof HcRpcError) return "";
    throw e;
  }
}

/** Read the two files of a firstmate home, here or on a Sector. Nothing is written. */
export async function readFirstmateHome(
  home: string,
  o: ReadOptions = {},
): Promise<{ projects: string; backlog: string; home: string }> {
  if (o.on === undefined) {
    const p = { platform: process.platform as Platform };
    const dir = normalizePath(home, p);
    const projectsFile = joinPath(p, dir, "data", "projects.md");
    if (!existsSync(projectsFile))
      throw new ImportError(
        `not a firstmate home: no data/projects.md in ${home}`,
      );
    const backlogFile = joinPath(p, dir, "data", "backlog.md");
    return {
      home: dir,
      projects: readFileSync(projectsFile, "utf8"),
      backlog: existsSync(backlogFile) ? readFileSync(backlogFile, "utf8") : "",
    };
  }
  const p = { platform: platformOfPath(home) };
  if (!isAbsolutePath(home, p))
    throw new ImportError("a home on another Sector needs an absolute path");
  const session = await (o.connect ?? connectHc)(o.connectOptions);
  try {
    const client = createHcClient(session);
    await client.hello();
    return {
      home,
      projects: await readRemote(
        client,
        joinPath(p, home, "data", "projects.md"),
        o.on,
        true,
      ),
      backlog: await readRemote(
        client,
        joinPath(p, home, "data", "backlog.md"),
        o.on,
        false,
      ),
    };
  } finally {
    session.close();
  }
}

export interface ApplyOutcome {
  name: string;
  folder: string;
  root: string | null;
  imported: number;
  skipped: number;
  note?: string;
}

const IMPORT_SPRINT = "Imported from firstmate";

/** Add the planned tasks to a commissioned repository's plan, skipping ones already there. */
export async function importTasks(
  root: string,
  name: string,
  tasks: PlannedTask[],
  home?: string,
): Promise<{ imported: number; skipped: number }> {
  const marker = (t: PlannedTask) => `firstmate: ${t.id}`;
  const has = (plan: Plan | undefined, t: PlannedTask) =>
    plan?.items.some(
      (i) => i.level === "task" && i.desc.split("\n")[0] === marker(t),
    ) ?? false;
  const o = { home };
  const plan = readPlan(root, o);
  const todo = tasks.filter((t) => !has(plan, t));
  if (todo.length === 0) return { imported: 0, skipped: tasks.length };
  let sprint = plan?.items.find(
    (i) => i.level === "sprint" && i.title === IMPORT_SPRINT,
  );
  if (!sprint) {
    await updatePlan(root, o, (cur) => ({
      plan:
        cur ??
        ({
          title: `${name} plan`,
          project: name,
          labels: {
            epic: "Planet",
            feature: "Space Station",
            sprint: "Ship",
            task: LEVEL_WORDS.task,
            item: "Target",
          },
          items: [],
        } satisfies Plan),
      result: null,
    }));
    const epic = await addItem(root, { level: "epic", title: name }, o);
    const feature = await addItem(
      root,
      { level: "feature", title: IMPORT_SPRINT, parent: epic.id },
      o,
    );
    sprint = await addItem(
      root,
      { level: "sprint", title: IMPORT_SPRINT, parent: feature.id },
      o,
    );
  }
  for (const t of todo)
    await addItem(
      root,
      {
        level: "task",
        title: t.title,
        parent: (sprint as PlanItem).id,
        desc: t.desc,
        status: t.status,
        priority: t.priority,
      },
      o,
    );
  return { imported: todo.length, skipped: tasks.length - todo.length };
}

/** Commission each project in place and import its tasks. Local homes only. */
export async function applyImport(
  plan: ImportPlan,
  o: { home?: string; fleetHome?: string } = {},
): Promise<ApplyOutcome[]> {
  const out: ApplyOutcome[] = [];
  for (const proj of plan.projects) {
    const base = {
      name: proj.name,
      folder: proj.folder,
      imported: 0,
      skipped: 0,
    };
    if (proj.action === "skip") {
      out.push({ ...base, root: null, note: proj.reason });
      continue;
    }
    try {
      const { root } = commission(proj.folder, {
        home: o.home,
        fleetHome: o.fleetHome,
      });
      const r = await importTasks(root, proj.name, proj.tasks, o.home);
      out.push({ ...base, root, ...r });
    } catch (e) {
      out.push({
        ...base,
        root: null,
        note: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return out;
}

export interface ImportCommandOptions extends ReadOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  fleetHome?: string;
}

/** `fleetctl import firstmate <home> ...` */
export async function runImportCommand(
  args: string[],
  o: ImportCommandOptions,
): Promise<number> {
  if (args[0] !== "firstmate") {
    o.err(IMPORT_USAGE);
    return 1;
  }
  let on: string | undefined = o.on;
  let dry = false;
  let json = false;
  const pos: string[] = [];
  const rest = args.slice(1);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--dry-run") dry = true;
    else if (a === "--json") json = true;
    else if (a === "--on") {
      on = rest[++i];
      if (on === undefined) {
        o.err(IMPORT_USAGE);
        return 1;
      }
    } else if (a.startsWith("--on=")) on = a.slice(5);
    else if (a.startsWith("--")) {
      o.err(`unknown option ${a}`);
      o.err(IMPORT_USAGE);
      return 1;
    } else pos.push(a);
  }
  if (pos.length !== 1) {
    o.err(IMPORT_USAGE);
    return 1;
  }
  if (on !== undefined && !dry) {
    o.err(
      "fleetctl import firstmate: a home on another Sector can only be read with --dry-run; run the import on that Sector",
    );
    return 1;
  }
  try {
    const files = await readFirstmateHome(pos[0] as string, { ...o, on });
    const plan = planImport(files.home, files.projects, files.backlog, {
      sector: on ?? null,
      root: on === undefined ? projectsRoot() : null,
    });
    if (dry) {
      if (json) o.out(JSON.stringify(plan, null, 2));
      else {
        for (const p of plan.projects)
          o.out(
            `${p.name.padEnd(24)} ${p.action.padEnd(10)} ${p.tasks.length} tasks  ${p.folder}${p.reason ? ` (${p.reason})` : ""}`,
          );
        for (const u of plan.unmatched)
          o.out(`unmatched row ${u.id} (repo: ${u.repo ?? "none"})`);
      }
      return 0;
    }
    const results = await applyImport(plan, o);
    if (json) o.out(JSON.stringify({ ...plan, applied: results }, null, 2));
    else
      for (const r of results)
        o.out(
          `${r.name.padEnd(24)} ${r.root ? `commissioned, ${r.imported} imported, ${r.skipped} already there` : `skipped (${r.note})`}`,
        );
    return results.some(
      (r) => r.root === null && r.note && !/not in the home/.test(r.note),
    )
      ? 1
      : 0;
  } catch (e) {
    const msg =
      e instanceof HcCoreNotRunningError || e instanceof HcError
        ? e.message
        : e instanceof Error
          ? e.message
          : String(e);
    o.err(`fleetctl import firstmate: ${msg}`);
    return 1;
  }
}
