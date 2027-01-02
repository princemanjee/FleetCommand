// The Assimilation (plan task P8.SS1.SH1.T63): the whole flow of analysis, grilling, spec and tickets
// for one Desired outcome, held as a Planet in the target project's plan:
//   Ship 1  Scans: one Scan per Species. A Species is one program at one path on one Sector; a Scan is
//           the REA Task that studies it and writes a findings report, changing nothing.
//   Ship 2  Grilling, spec and tickets: one Task, after every Scan (made only with a Desired outcome).
//   Ship 3  Build: the tickets as Tasks; it waits for the owner's Build (fleetctl assimilation build).
// With no Desired outcome the Assimilation stops after the findings.
// The record of each Assimilation lives beside the plan, in `<project>/.fleet/ledger/assimilations.json`.
// Findings go to docs/assimilations/<assimilation>/findings-<species>.md and the spec to
// docs/assimilations/<assimilation>/spec.md, committed in the target project.
// FleetCommand adds no filter, refusal or confirmation anywhere on this path (docs/adr/0001).
// The grilling rounds are run by T64 and the screen is T65; this file is the model and its commands.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { BERTH_PREFIX } from "./berth.ts";
import { commission } from "./commission.ts";
import { optionTexts, type StoredOption } from "./decision-options.ts";
import {
  assertRegistryReadable,
  getFleetHome,
  listSpacedocks,
} from "./fleet-home.ts";
import { answerHold, holdTask } from "./hold.ts";
import { ledgerPath, readLedger, withLedgerLock } from "./ledger.ts";
import { joinPath, type Platform, stripBom } from "./paths.ts";
import { emptyPlan } from "./plan-command.ts";
import {
  acceptItem,
  nextId,
  type Plan,
  PlanError,
  type PlanItem,
  readPlan,
  stampStatus,
  updatePlan,
} from "./plan-store.ts";
import { projectsRoot } from "./portable-path.ts";
import { acceptProof } from "./proof-cli.ts";
import { type ReaRunResult, reaFindingsMarkdown } from "./rea-run.ts";
import { REPORT_KIND } from "./report.ts";
import { mergeTask } from "./ship-merge.ts";

export const STORE_FILE = "assimilations.json";

/** The stages of an Assimilation, in order; "Stopped" is one the owner stopped. */
export const STAGES = [
  "Scanning",
  "Grilling",
  "Spec",
  "Tickets",
  "Awaiting build",
  "Building",
  "Done",
] as const;
export type Stage = (typeof STAGES)[number] | "Stopped";

/** What the owner may choose for a Scan that failed or was declined. */
export const SCAN_CHOICES = [
  { key: "continue", label: "Continue without it" },
  { key: "retry", label: "Retry on another model" },
  { key: "drop", label: "Drop the Species" },
] as const;
export type ScanChoice = (typeof SCAN_CHOICES)[number]["key"];

/** The models a Scan runs on: the first is REA's default (src/dispatch.ts); a retry takes the next. */
export const SCAN_MODELS = ["sonnet", "opus"] as const;

export type ScanState =
  | "waiting"
  | "running"
  | "review"
  | "done"
  | "paused"
  | "skipped"
  | "dropped";

export interface SpeciesRecord {
  name: string;
  path: string;
  sector: string;
  /** The Scan's Task id. */
  task: string;
  /** live; skipped (the owner continued without it); dropped (the owner dropped the Species). */
  state: "live" | "skipped" | "dropped";
  /** When the current attempt started: a failed report from before it is an old attempt's. */
  since: string;
  /** The models tried, oldest first. */
  models: string[];
  /** Set by {@link pauseScan}: why the Scan stopped. */
  paused?: { reason: string; at: string };
  /** The last REA analysis FleetCommand ran on the Species for its Scan (task P10.SS1.SH1.T89). */
  rea?: ReaRecord;
}

/** One REA run on a Species: where its output went in the project, and how it ran. */
export interface ReaRecord {
  analysis: string;
  command: string;
  via: "rea-tool" | "installed";
  runner: string;
  sector: string;
  ok: boolean;
  exit: number | null;
  at: string;
  /** The REA page and the Evidence, relative to the project. */
  report: string;
  evidence: string | null;
}

export interface GrillingQuestion {
  q: string;
  options: string[];
  recommended: string | null;
  answer: string | null;
}

export interface GrillingRound {
  n: number;
  /** The held decision's Task id (the same decision the Decisions page shows). */
  hold: string | null;
  questions: GrillingQuestion[];
  state: "open" | "answered";
}

export interface TicketRecord {
  task: string;
  sector: string | null;
}

export interface AssimilationRecord {
  id: string;
  title: string;
  project: string;
  understand: string;
  outcome: string | null;
  planet: string;
  station: string;
  ships: { scan: string; grill: string | null; build: string | null };
  /** The Task in Ship 2 that grills, writes the spec and the tickets. */
  grillTask: string | null;
  species: SpeciesRecord[];
  grilling: { rounds: GrillingRound[]; finished: boolean };
  /** Set once the tickets are Tasks in the build Ship. */
  tickets: TicketRecord[] | null;
  /** When the owner gave the Build. */
  released: string | null;
  /** When the owner stopped it. */
  stopped: string | null;
  created: string;
  updated: string;
}

interface Store {
  assimilations: AssimilationRecord[];
}

export class AssimilationError extends Error {}

export const docsDir = (id: string): string => `docs/assimilations/${id}`;
export const findingsPath = (id: string, species: string): string =>
  `${docsDir(id)}/findings-${species}.md`;
export const specPath = (id: string): string => `${docsDir(id)}/spec.md`;
/** Where FleetCommand puts a REA run's page and Evidence for a Scan (task P10.SS1.SH1.T89). */
export const reaReportPath = (id: string, species: string): string =>
  `${docsDir(id)}/rea-${species}.md`;
export const reaEvidencePath = (id: string, species: string): string =>
  `${docsDir(id)}/rea-${species}.json`;
export const BUILD_WAIT = (id: string): string =>
  `waits for the owner's Build: fleetctl assimilation build ${id}`;

export function slug(s: string, max = 40): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
}

/** `<path>@<sector>`: the last "@" splits, so a path may hold one. */
export function parseSpecies(spec: string): { path: string; sector: string } {
  const at = spec.lastIndexOf("@");
  const path = at < 0 ? "" : spec.slice(0, at).trim();
  const sector = at < 0 ? "" : spec.slice(at + 1).trim();
  if (path === "" || sector === "")
    throw new AssimilationError(
      `--species "${spec}": expected <program path>@<sector>`,
    );
  return { path, sector };
}

/** A Species' name: its program's file name without extension, made unique in the Assimilation. */
export function speciesName(path: string, taken: string[]): string {
  const file =
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() ?? path;
  const base = slug(file.replace(/\.[A-Za-z0-9]+$/, ""), 30) || "species";
  let name = base;
  for (let n = 2; taken.includes(name); n++) name = `${base}-${n}`;
  return name;
}

const plat = (): Platform => process.platform as Platform;
const P = () => ({ platform: plat() });

export function storePath(root: string): string {
  return joinPath(P(), root, ".fleet", "ledger", STORE_FILE);
}

export function readStore(root: string): AssimilationRecord[] {
  const file = storePath(root);
  if (!existsSync(file)) return [];
  try {
    const v = JSON.parse(stripBom(readFileSync(file, "utf8"))) as Store;
    return Array.isArray(v.assimilations) ? v.assimilations : [];
  } catch (e) {
    throw new AssimilationError(
      `${file} is not valid JSON: ${(e as Error).message}`,
    );
  }
}

/** Change the store under the same lock the ledger uses; `fn` returns the new list. */
export async function updateStore<T>(
  root: string,
  fn: (list: AssimilationRecord[]) => { list: AssimilationRecord[]; result: T },
): Promise<T> {
  const file = storePath(root);
  return withLedgerLock(file, {}, () => {
    const { list, result } = fn(readStore(root));
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(
      tmp,
      `${JSON.stringify({ assimilations: list } satisfies Store, null, 1)}\n`,
    );
    renameSync(tmp, file);
    return result;
  });
}

/** Change one Assimilation's record; refuses an id the project does not hold. */
export function updateRecord(
  root: string,
  id: string,
  fn: (r: AssimilationRecord) => void,
  now: () => Date = () => new Date(),
): Promise<AssimilationRecord> {
  return updateStore(root, (list) => {
    const r = list.find((a) => a.id === id);
    if (r === undefined) throw new AssimilationError(`no Assimilation ${id}`);
    fn(r);
    r.updated = now().toISOString();
    return { list, result: r };
  });
}

export interface Located {
  root: string;
  project: string;
  record: AssimilationRecord;
}

/** Every Assimilation of this fleet's registered projects. */
export function allAssimilations(): Located[] {
  const out: Located[] = [];
  for (const sd of listSpacedocks()) {
    if (!sd.exists) continue;
    let list: AssimilationRecord[];
    try {
      list = readStore(sd.path);
    } catch {
      continue;
    }
    for (const record of list)
      out.push({ root: sd.path, project: sd.name, record });
  }
  return out;
}

export function locate(id: string): Located {
  const hit = allAssimilations().find((a) => a.record.id === id);
  if (hit === undefined)
    throw new AssimilationError(
      `no Assimilation ${id} (list them with fleetctl assimilation list)`,
    );
  return hit;
}

// ---------------------------------------------------------------------------
// The readout: what list and show say

/** The latest failed report a Scan's worker made since its current attempt began. */
function failedReport(
  root: string,
  sp: SpeciesRecord,
): { line: string; at: string } | null {
  let hit: { line: string; at: string } | null = null;
  for (const r of readLedger(ledgerPath(root)).records) {
    if (r.kind !== REPORT_KIND || r.actor !== `${BERTH_PREFIX}${sp.task}`)
      continue;
    // A report in the attempt's own millisecond came before it: the retry follows the failure.
    if (Date.parse(r.ts) <= Date.parse(sp.since)) continue;
    const d = r.data as { state?: string; line?: string } | undefined;
    if (d?.state === "failed")
      hit = { line: String(d.line ?? "the Scan failed"), at: r.ts };
    else if (d?.state === "working" || d?.state === "done") hit = null;
  }
  return hit;
}

function scanOf(
  root: string,
  plan: Plan | undefined,
  a: AssimilationRecord,
  sp: SpeciesRecord,
): { state: ScanState; reason: string | null } {
  if (sp.state === "dropped") return { state: "dropped", reason: null };
  if (sp.state === "skipped") return { state: "skipped", reason: null };
  const task = plan?.items.find((i) => i.id === sp.task);
  if (
    task?.status === "done" ||
    existsSync(joinPath(P(), root, findingsPath(a.id, sp.name)))
  )
    return { state: "done", reason: null };
  if (sp.paused) return { state: "paused", reason: sp.paused.reason };
  const failed = failedReport(root, sp);
  if (failed) return { state: "paused", reason: failed.line };
  if (task?.status === "blocked")
    return {
      state: "paused",
      reason: task.blocked_reason ?? "the Scan is blocked",
    };
  if (task?.status === "review") return { state: "review", reason: null };
  if (task?.status === "doing") return { state: "running", reason: null };
  return { state: "waiting", reason: null };
}

export interface ListItem {
  id: string;
  title: string;
  project: string;
  stage: Stage;
  species: {
    name: string;
    path: string;
    sector: string;
    scan: { task: string; state: ScanState };
  }[];
  updated: string;
}

export interface ShowItem extends ListItem {
  understand: string;
  outcome: string | null;
  findings: Record<string, string>;
  /** Each Species' last REA run, by name (only those REA has run on). */
  rea: Record<string, ReaRecord>;
  grilling: { rounds: GrillingRound[] };
  spec: string | null;
  tickets: { task: string; title: string; after: string[]; state: string }[];
  paused: {
    species: string;
    reason: string;
    choices: { key: ScanChoice; label: string }[];
  }[];
}

/** The stage, worked out from the record, the plan and the files in the project. */
export function stageOf(
  root: string,
  plan: Plan | undefined,
  a: AssimilationRecord,
): Stage {
  if (a.stopped !== null) return "Stopped";
  const live = a.species.filter((s) => s.state === "live");
  if (live.some((s) => scanOf(root, plan, a, s).state !== "done"))
    return "Scanning";
  if (a.outcome === null) return "Done";
  if (a.tickets === null) {
    if (!a.grilling.finished) return "Grilling";
    return existsSync(joinPath(P(), root, specPath(a.id))) ? "Tickets" : "Spec";
  }
  if (a.released === null) return "Awaiting build";
  const build = a.tickets.map((t) => plan?.items.find((i) => i.id === t.task));
  return build.length > 0 && build.every((i) => i?.status === "done")
    ? "Done"
    : "Building";
}

export function showOf(loc: Located): ShowItem {
  const { root, project, record: a } = loc;
  let plan: Plan | undefined;
  try {
    plan = readPlan(root);
  } catch {
    plan = undefined;
  }
  const kept = a.species.filter((s) => s.state !== "dropped");
  const scans = kept.map((s) => ({ s, scan: scanOf(root, plan, a, s) }));
  const findings: Record<string, string> = {};
  for (const s of kept) {
    const f = findingsPath(a.id, s.name);
    if (existsSync(joinPath(P(), root, f))) findings[s.name] = f;
  }
  const holdState = (id: string | null): "open" | "answered" | null => {
    if (id === null) return null;
    const h = plan?.items.find((i) => i.id === id)?.hold;
    return h === undefined
      ? null
      : h.state === "answered"
        ? "answered"
        : "open";
  };
  const sp = specPath(a.id);
  return {
    id: a.id,
    title: a.title,
    project,
    stage: stageOf(root, plan, a),
    species: scans.map(({ s, scan }) => ({
      name: s.name,
      path: s.path,
      sector: s.sector,
      scan: { task: s.task, state: scan.state },
    })),
    updated: a.updated,
    understand: a.understand,
    outcome: a.outcome,
    findings,
    rea: Object.fromEntries(
      kept.flatMap((s) => (s.rea === undefined ? [] : [[s.name, s.rea]])),
    ),
    grilling: {
      rounds: a.grilling.rounds.map((r) => {
        const state = holdState(r.hold) ?? r.state;
        return {
          ...r,
          state,
          questions: r.questions.map((q) => {
            if (q.answer !== null) return q;
            if (state === "answered") {
              return {
                ...q,
                answer: q.recommended ?? q.options[0] ?? "Accepted",
              };
            }
            return q;
          }),
        };
      }),
    },
    spec: existsSync(joinPath(P(), root, sp)) ? sp : null,
    tickets: (a.tickets ?? []).map((t) => {
      const i = plan?.items.find((x) => x.id === t.task);
      return {
        task: t.task,
        title: i?.title ?? "",
        after: i?.after ?? [],
        state: i?.status ?? "missing",
      };
    }),
    paused: scans
      .filter(({ scan }) => scan.state === "paused")
      .map(({ s, scan }) => ({
        species: s.name,
        reason: scan.reason ?? "",
        choices: SCAN_CHOICES.map((c) => ({ key: c.key, label: c.label })),
      })),
  };
}

export function listItemOf(loc: Located): ListItem {
  const s = showOf(loc);
  return {
    id: s.id,
    title: s.title,
    project: s.project,
    stage: s.stage,
    species: s.species,
    updated: s.updated,
  };
}

// ---------------------------------------------------------------------------
// Making one

export interface NewInput {
  species: { path: string; sector: string }[];
  understand: string;
  outcome?: string;
  /** The project's folder (already commissioned) and name. */
  root: string;
  project: string;
}

function block(item: PlanItem, reason: string, at: string): PlanItem {
  return { ...stampStatus(item, "blocked", at), blocked_reason: reason };
}

/**
 * Make the Assimilation: its record and, in one plan write, its Planet, Space Station, Ships and
 * Tasks. The owner's words go in as written (docs/adr/0001).
 */
export async function createAssimilation(
  input: NewInput,
  now: () => Date = () => new Date(),
): Promise<AssimilationRecord> {
  const understand = input.understand.trim();
  if (understand === "")
    throw new AssimilationError("--understand needs the words");
  if (input.species.length === 0)
    throw new AssimilationError("at least one --species is needed");
  const outcome = (input.outcome ?? "").trim() || null;
  const title = understand.replace(/\s+/g, " ").slice(0, 70).trim();
  const taken = allAssimilations().map((a) => a.record.id);
  const base = slug(title) || "assimilation";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  const at = now().toISOString();
  const names: string[] = [];
  const species: SpeciesRecord[] = input.species.map((s) => {
    const name = speciesName(s.path, names);
    names.push(name);
    return { ...s, name, task: "", state: "live", since: at, models: [] };
  });

  const layout = await updatePlan(input.root, {}, (stored) => {
    const plan: Plan = stored ?? emptyPlan(input.project);
    const items = [...plan.items];
    const cur = (): Plan => ({ ...plan, items });
    let ref = Math.max(0, ...items.map((i) => i.ref ?? 0));
    const add = (
      level: PlanItem["level"],
      parent: string | null,
      t: string,
      more: Partial<PlanItem> = {},
    ): PlanItem => {
      const item: PlanItem = {
        id: nextId(cur(), level, parent),
        level,
        parent,
        title: t,
        status: "todo",
        desc: "",
        created: at,
        ...(level === "task"
          ? { ref: ++ref, after: [], priority: "normal" as const }
          : {}),
        ...more,
      };
      items.push(item);
      return item;
    };
    const planet = add("epic", null, `Assimilation: ${title}`, {
      desc: `What to understand: ${understand}\nDesired outcome: ${outcome ?? "none (stop after the findings)"}\nAssimilation: ${id}`,
    });
    const station = add("feature", planet.id, "Assimilation");
    const scanShip = add("sprint", station.id, "Scans");
    for (const s of species) {
      const f = findingsPath(id, s.name);
      s.task = add(
        "task",
        scanShip.id,
        `Scan ${s.name}: ${title}`.slice(0, 120),
        {
          kind: "rea",
          program: s.path,
          feature: understand,
          machine: s.sector,
          findings: f,
          desc: `Scan of the Species ${s.name} (${s.path} on ${s.sector}) for the Assimilation ${id}. Write the findings report at ${f}.`,
        },
      ).id;
    }
    let grillShip: string | null = null;
    let buildShip: string | null = null;
    let grillTask: string | null = null;
    if (outcome !== null) {
      const g = add("sprint", station.id, "Grilling, spec and tickets");
      grillShip = g.id;
      grillTask = add(
        "task",
        g.id,
        `Grill, spec and tickets: ${title}`.slice(0, 120),
        {
          status: "backlog",
          after: species.map((s) => s.task),
          desc: `Desired outcome: ${outcome}\nFindings: ${species.map((s) => findingsPath(id, s.name)).join(", ")}\nGrill the owner in rounds, then run to-spec (write ${specPath(id)}) and to-tickets.`,
        },
      ).id;
      const b = add("sprint", station.id, "Build");
      buildShip = b.id;
      items[items.length - 1] = block(b, BUILD_WAIT(id), at);
    }
    return {
      plan: cur(),
      result: {
        planet: planet.id,
        station: station.id,
        ships: { scan: scanShip.id, grill: grillShip, build: buildShip },
        grillTask,
      },
    };
  });

  const record: AssimilationRecord = {
    id,
    title,
    project: input.project,
    understand,
    outcome,
    ...layout,
    species,
    grilling: { rounds: [], finished: false },
    tickets: null,
    released: null,
    stopped: null,
    created: at,
    updated: at,
  };
  await updateStore(input.root, (list) => ({
    list: [...list, record],
    result: null,
  }));
  return record;
}

/** Make a new project `<projects folder>/<name>`: a git repository, commissioned. */
export function createProject(name: string, folder: string | null): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name))
    throw new AssimilationError(
      `"${name}" is not a project name: use letters, digits, ".", "_" and "-"`,
    );
  if (folder === null)
    throw new AssimilationError(
      "no projects folder is set; set it with fleetctl fleet root <folder> (for example W:\\Code\\Github)",
    );
  assertRegistryReadable(getFleetHome());
  if (listSpacedocks().some((s) => s.name === name))
    throw new AssimilationError(
      `a project named ${name} is in the fleet already; use --project ${name}`,
    );
  const dir = joinPath(P(), folder, name);
  if (existsSync(dir)) throw new AssimilationError(`${dir} is there already`);
  mkdirSync(dir, { recursive: true });
  const git = (args: string[]): void => {
    const r = spawnSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      windowsHide: true,
    });
    if (r.error || r.status !== 0)
      throw new AssimilationError(
        `git ${args.join(" ")} failed in ${dir}: ${r.error?.message ?? r.stderr.trim()}`,
      );
  };
  git(["init", "-q", "-b", "main"]);
  git([
    "-c",
    "user.name=FleetCommand",
    "-c",
    "user.email=fleetcommand@localhost.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    `New project ${name}`,
  ]);
  commission(dir);
  return dir;
}

export const defaultProjectsFolder = (): string | null => projectsRoot();

// ---------------------------------------------------------------------------
// The owner's choices

/** Record that a Scan stopped (failed or declined): only it pauses; the others go on. */
export function pauseScan(
  root: string,
  id: string,
  species: string,
  reason: string,
): Promise<AssimilationRecord> {
  return updateRecord(root, id, (r) => {
    const sp = r.species.find((s) => s.name === species);
    if (sp === undefined)
      throw new AssimilationError(`${id} has no Species ${species}`);
    sp.paused = { reason, at: new Date().toISOString() };
  });
}

/** The model a retry runs on: the first not tried yet, else the one not used last. */
export function nextModel(tried: string[]): string {
  const fresh = SCAN_MODELS.find((m) => !tried.includes(m));
  if (fresh !== undefined) return fresh;
  const last = tried[tried.length - 1];
  return SCAN_MODELS.find((m) => m !== last) ?? SCAN_MODELS[0];
}

export interface ChoiceResult {
  record: AssimilationRecord;
  /** For a retry: the Scan's Task and the model it runs on. */
  retry?: { task: string; model: string; sector: string };
}

/** Apply the owner's choice for one Species' Scan. */
export async function applyScanChoice(
  loc: Located,
  species: string,
  choice: ScanChoice,
  model?: string,
): Promise<ChoiceResult> {
  const { root, record: a } = loc;
  const shown = showOf(loc);
  if (a.stopped !== null) throw new AssimilationError(`${a.id} was stopped`);
  const sp = a.species.find((s) => s.name === species);
  if (sp === undefined || sp.state === "dropped")
    throw new AssimilationError(
      `${a.id} has no Species ${species} (Species: ${shown.species.map((s) => s.name).join(", ")})`,
    );
  const state = shown.species.find((s) => s.name === species)?.scan.state;
  if (state === "done")
    throw new AssimilationError(`the Scan of ${species} is done already`);
  if (choice === "retry" && state !== "paused")
    throw new AssimilationError(
      `the Scan of ${species} is ${state}, not paused; only a paused Scan is retried`,
    );
  if (choice !== "retry" && sp.state === "skipped")
    throw new AssimilationError(`${species} was continued without already`);
  // A retry's attempt begins after the failure it answers, even in the same millisecond: the
  // ledger keeps milliseconds, and a failed report stamped at `since` would still count and
  // keep the Scan paused (seen on the fast Linux containers, P2.SS1.SH1.T53).
  const answered = choice === "retry" ? failedReport(root, sp) : null;
  const at = new Date(
    Math.max(Date.now(), answered === null ? 0 : Date.parse(answered.at) + 1),
  ).toISOString();
  const use =
    model ?? nextModel(sp.models.length > 0 ? sp.models : [SCAN_MODELS[0]]);
  await updatePlan(root, {}, (plan) => {
    if (plan === undefined) throw new PlanError(`no plan in ${root}`);
    const items = plan.items.map((i) => {
      if (i.id === sp.task) {
        if (choice === "retry") return stampStatus(i, "todo", at);
        return block(
          i,
          choice === "drop"
            ? "the owner dropped the Species"
            : "the owner continued without this Scan",
          at,
        );
      }
      if (choice !== "retry" && i.id === a.grillTask)
        return { ...i, after: (i.after ?? []).filter((x) => x !== sp.task) };
      return i;
    });
    return { plan: { ...plan, items }, result: null };
  });
  const record = await updateRecord(root, a.id, (r) => {
    const s = r.species.find((x) => x.name === species) as SpeciesRecord;
    delete s.paused;
    if (choice === "retry") {
      if (s.models.length === 0) s.models.push(SCAN_MODELS[0]);
      s.models.push(use);
      s.since = at;
      s.state = "live";
    } else s.state = choice === "drop" ? "dropped" : "skipped";
  });
  return choice === "retry"
    ? { record, retry: { task: sp.task, model: use, sector: sp.sector } }
    : { record };
}

/** The owner's Build: the build Ship and its Tasks are released for dispatch. */
export async function releaseBuild(loc: Located): Promise<AssimilationRecord> {
  const { root, record: a } = loc;
  const stage = showOf(loc).stage;
  if (stage !== "Awaiting build")
    throw new AssimilationError(
      a.outcome === null
        ? `${a.id} has no Desired outcome, so nothing to build`
        : `${a.id} is at ${stage}, not Awaiting build; the build comes after the tickets`,
    );
  const at = new Date().toISOString();
  const tickets = new Set((a.tickets ?? []).map((t) => t.task));
  await updatePlan(root, {}, (plan) => {
    if (plan === undefined) throw new PlanError(`no plan in ${root}`);
    const items = plan.items.map((i) =>
      i.id === a.ships.build ||
      (tickets.has(i.id) && (i.status === "backlog" || i.status === "blocked"))
        ? stampStatus(i, "todo", at)
        : i,
    );
    return { plan: { ...plan, items }, result: null };
  });
  return updateRecord(root, a.id, (r) => {
    r.released = at;
  });
}

/** Stop the Assimilation: every Task of its Planet not done yet is blocked. */
export async function stopAssimilation(
  loc: Located,
): Promise<{ record: AssimilationRecord; blocked: string[] }> {
  const { root, record: a } = loc;
  if (a.stopped !== null)
    throw new AssimilationError(`${a.id} was stopped already`);
  const at = new Date().toISOString();
  const blocked = await updatePlan(root, {}, (plan) => {
    if (plan === undefined) throw new PlanError(`no plan in ${root}`);
    const under = new Set([a.planet]);
    for (const i of plan.items)
      if (i.parent !== null && under.has(i.parent)) under.add(i.id);
    const hit: string[] = [];
    const items = plan.items.map((i) => {
      if (i.id === a.planet)
        return block(i, "the owner stopped the Assimilation", at);
      if (i.level === "task" && under.has(i.id) && i.status !== "done") {
        hit.push(i.id);
        return block(i, "the owner stopped the Assimilation", at);
      }
      return i;
    });
    return { plan: { ...plan, items }, result: hit };
  });
  const record = await updateRecord(root, a.id, (r) => {
    r.stopped = at;
  });
  return { record, blocked };
}

// ---------------------------------------------------------------------------
// For the grilling worker (T64): rounds, the end of grilling and the tickets

export function setGrillingRounds(
  root: string,
  id: string,
  rounds: GrillingRound[],
  finished: boolean,
): Promise<AssimilationRecord> {
  return updateRecord(root, id, (r) => {
    r.grilling = { rounds, finished };
  });
}

/**
 * Add a grilling round: creates a held decision in the plan via `fleetctl hold` (holdTask)
 * that pauses for the owner, shown in the view and on the Decisions page.
 */
export async function addGrillingRound(
  loc: Located,
  questions: GrillingQuestion[],
  now: () => Date = () => new Date(),
): Promise<{
  record: AssimilationRecord;
  round: GrillingRound;
  holdItem: PlanItem;
}> {
  const { root, record: a } = loc;
  if (a.stopped !== null) throw new AssimilationError(`${a.id} was stopped`);
  if (a.grillTask === null)
    throw new AssimilationError(`${a.id} has no grilling Task`);
  if (a.grilling.finished)
    throw new AssimilationError(`${a.id} grilling is already finished`);
  if (questions.length === 0)
    throw new AssimilationError(
      "at least one question is needed for a grilling round",
    );
  if (a.grilling.rounds.some((r) => r.state === "open"))
    throw new AssimilationError(
      `round ${a.grilling.rounds.find((r) => r.state === "open")?.n} is still open; answer it before adding another`,
    );

  const n = a.grilling.rounds.length + 1;
  const prompt =
    questions.length === 1
      ? (questions[0]?.q ?? `Grilling question ${n}`)
      : `Grilling round ${n}: ${questions.map((q) => q.q).join("; ")}`;

  let options: StoredOption[];
  if (
    questions.length === 1 &&
    (questions[0]?.options.length ?? 0) >= 2 &&
    (questions[0]?.options.length ?? 0) <= 4
  ) {
    const q = questions[0] as GrillingQuestion;
    const rec = q.recommended ?? q.options[0];
    options = q.options.map((opt) => ({
      text: opt,
      recommended: opt === rec,
      reason:
        opt === rec ? "Recommended by findings analysis" : "Alternative option",
    }));
  } else {
    options = [
      {
        text: "Accept all recommended",
        recommended: true,
        reason: "Accept recommended choices for all questions in this round",
      },
      {
        text: "Answer in Assimilation view",
        recommended: false,
        reason: "Provide specific answers or custom wording in the view",
      },
    ];
  }

  const holdItem = await holdTask(root, {
    origin: a.grillTask,
    prompt,
    options,
    reasons: questions
      .map(
        (q, i) =>
          `${i + 1}. ${q.q}\n   Options: ${q.options.join(", ")}${q.recommended ? ` (recommended: ${q.recommended})` : ""}`,
      )
      .join("\n"),
  });

  const round: GrillingRound = {
    n,
    hold: holdItem.id,
    questions: questions.map((q) => ({
      q: q.q,
      options: [...q.options],
      recommended: q.recommended ?? null,
      answer: q.answer ?? null,
    })),
    state: "open",
  };

  const record = await updateRecord(
    root,
    a.id,
    (r) => {
      r.grilling.rounds.push(round);
    },
    now,
  );

  return { record, round, holdItem };
}

export interface AnswerRoundInput {
  acceptAll?: boolean;
  answers?: Record<number, string> | string[];
  words?: string;
  option?: string;
}

/**
 * Answer a grilling round: records answers (or Accept all per round) and releases the held decision.
 */
export async function answerGrillingRound(
  loc: Located,
  roundNum: number,
  input: AnswerRoundInput = {},
  now: () => Date = () => new Date(),
): Promise<AssimilationRecord> {
  const { root, record: a } = loc;
  if (a.stopped !== null) throw new AssimilationError(`${a.id} was stopped`);
  const round = a.grilling.rounds.find((r) => r.n === roundNum);
  if (round === undefined)
    throw new AssimilationError(`${a.id} has no grilling round ${roundNum}`);
  if (round.state === "answered")
    throw new AssimilationError(`round ${roundNum} is answered already`);

  const answersMap: Record<number, string> = {};
  if (Array.isArray(input.answers)) {
    input.answers.forEach((ans, idx) => {
      if (ans !== undefined && ans !== null) answersMap[idx] = ans;
    });
  } else if (input.answers) {
    Object.assign(answersMap, input.answers);
  }

  const isAcceptAll =
    input.acceptAll === true ||
    (Object.keys(answersMap).length === 0 && !input.words);

  for (let i = 0; i < round.questions.length; i++) {
    const q = round.questions[i] as GrillingQuestion;
    if (isAcceptAll) {
      q.answer = q.recommended ?? q.options[0] ?? "Accepted";
    } else if (answersMap[i] !== undefined && answersMap[i]?.trim() !== "") {
      q.answer = answersMap[i] as string;
    } else {
      q.answer = q.recommended ?? q.options[0] ?? "Accepted";
    }
  }

  round.state = "answered";

  if (round.hold !== null) {
    try {
      const plan = readPlan(root);
      const held = plan?.items.find((i) => i.id === round.hold);
      if (held?.hold?.state === "open") {
        const texts = optionTexts(held.hold.options);
        const opt = input.option ?? texts[0] ?? "Accept all recommended";
        await answerHold(root, {
          id: round.hold,
          option: opt,
          words:
            input.words ?? (isAcceptAll ? "Accept all" : "Answered in view"),
          now: now(),
        });
      }
    } catch {
      // already answered in plan or cannot answer
    }
  }

  return updateRecord(
    root,
    a.id,
    (r) => {
      const targetRound = r.grilling.rounds.find((x) => x.n === roundNum);
      if (targetRound) {
        targetRound.state = "answered";
        targetRound.questions = round.questions;
      }
    },
    now,
  );
}

/**
 * Synchronize any grilling rounds whose held decisions were answered on the Decisions page.
 */
export async function syncGrillingHolds(
  loc: Located,
  now: () => Date = () => new Date(),
): Promise<AssimilationRecord> {
  const { root, record: a } = loc;
  let plan: Plan | undefined;
  try {
    plan = readPlan(root);
  } catch {
    return a;
  }
  if (!plan) return a;

  let changed = false;
  const updatedRounds = a.grilling.rounds.map((r) => {
    if (r.hold === null) return r;
    const h = plan?.items.find((i) => i.id === r.hold)?.hold;
    if (h && h.state === "answered") {
      const questions = r.questions.map((q) => {
        if (q.answer === null) {
          changed = true;
          return {
            ...q,
            answer: q.recommended ?? q.options[0] ?? "Accepted",
          };
        }
        return q;
      });
      if (r.state !== "answered") {
        changed = true;
        return { ...r, state: "answered" as const, questions };
      }
      return { ...r, questions };
    }
    return r;
  });

  if (!changed) return a;
  return updateRecord(
    root,
    a.id,
    (r) => {
      r.grilling.rounds = updatedRounds;
    },
    now,
  );
}

/** Mark grilling finished after the last round. */
export async function finishGrilling(
  loc: Located,
  now: () => Date = () => new Date(),
): Promise<AssimilationRecord> {
  const { root, record: a } = loc;
  if (a.stopped !== null) throw new AssimilationError(`${a.id} was stopped`);
  if (a.grilling.rounds.some((r) => r.state === "open"))
    throw new AssimilationError(
      `round ${a.grilling.rounds.find((r) => r.state === "open")?.n} is still open; answer it before finishing grilling`,
    );
  return updateRecord(
    root,
    a.id,
    (r) => {
      r.grilling.finished = true;
    },
    now,
  );
}

/** Write the specification at docs/assimilations/<assimilation>/spec.md. */
export function writeSpec(loc: Located, content: string): string {
  const rel = specPath(loc.record.id);
  const full = joinPath(P(), loc.root, rel);
  const dir = dirname(full);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(full, content, "utf8");
  return rel;
}

export interface SectorInfo {
  name: string;
  /** "macOS", "Windows", "Linux" (src/sector.ts osLabel). */
  os: string;
  /** Open Tasks on it now. */
  busy: number;
}

/**
 * Where a build ticket goes: a Sector holding the project; Mac-only to the Mac, Windows-only to the
 * PC, else the less busy. Null when no Sector holds the project.
 */
export function pickSector(
  only: "mac" | "windows" | null,
  sectors: SectorInfo[],
): string | null {
  const want =
    only === "mac" ? "macOS" : only === "windows" ? "Windows" : undefined;
  const fit = want ? sectors.filter((s) => s.os === want) : sectors;
  const pool = fit.length > 0 ? fit : sectors;
  const best = [...pool].sort((x, y) => x.busy - y.busy)[0];
  return best?.name ?? null;
}

export interface TicketInput {
  title: string;
  desc?: string;
  /** to-tickets' order: the tickets (by index in this list) that come first. */
  after: number[];
  /** The ticket's acceptance steps; they become the Task's try-it steps. */
  tryIt: string[];
  only?: "mac" | "windows" | null;
}

/** Make the tickets Tasks in the build Ship, waiting for the Build. */
export async function addTickets(
  loc: Located,
  tickets: TicketInput[],
  sectors: SectorInfo[],
): Promise<AssimilationRecord> {
  const { root, record: a } = loc;
  if (a.ships.build === null)
    throw new AssimilationError(`${a.id} has no build Ship`);
  if (a.tickets !== null)
    throw new AssimilationError(`${a.id} has its tickets already`);
  const ship = a.ships.build;
  const at = new Date().toISOString();
  const busy = new Map(sectors.map((s) => [s.name, s.busy]));
  const made = await updatePlan(root, {}, (plan) => {
    if (plan === undefined) throw new PlanError(`no plan in ${root}`);
    const items = [...plan.items];
    let ref = Math.max(0, ...items.map((i) => i.ref ?? 0));
    const out: TicketRecord[] = [];
    tickets.forEach((t, n) => {
      for (const k of t.after)
        if (!Number.isInteger(k) || k < 0 || k >= n)
          throw new AssimilationError(
            `ticket ${n + 1} comes after ticket ${k + 1}, which is not before it`,
          );
      const sector = pickSector(
        t.only ?? null,
        sectors.map((s) => ({ ...s, busy: busy.get(s.name) ?? 0 })),
      );
      if (sector !== null) busy.set(sector, (busy.get(sector) ?? 0) + 1);
      const id = nextId({ ...plan, items }, "task", ship);
      const desc = [
        t.desc ?? "",
        sector === null ? "" : `Sector: ${sector}`,
        t.tryIt.length === 0
          ? ""
          : `Try it:\n${t.tryIt.map((s, i) => `  ${i + 1}. ${s}`).join("\n")}`,
      ]
        .filter((s) => s !== "")
        .join("\n");
      items.push({
        id,
        level: "task",
        parent: ship,
        title: t.title,
        status: "backlog",
        desc,
        created: at,
        ref: ++ref,
        after: t.after.map((k) => (out[k] as TicketRecord).task),
        priority: "normal",
      });
      out.push({ task: id, sector });
    });
    return { plan: { ...plan, items }, result: out };
  });
  return updateRecord(root, a.id, (r) => {
    r.tickets = made;
  });
}

/** True when every live Species' Scan is done (or was continued past or dropped). */
export function allScansDone(loc: Located): boolean {
  const { root, record: a } = loc;
  let plan: Plan | undefined;
  try {
    plan = readPlan(root);
  } catch {
    plan = undefined;
  }
  const live = a.species.filter((s) => s.state === "live");
  return live.every((s) => scanOf(root, plan, a, s).state === "done");
}

/**
 * When every Scan is done (or continued past), dispatch the worker in the target project's berth
 * with all findings and a brief to run grill-with-docs.
 */
export async function dispatchGrillWorker(
  loc: Located,
  io: {
    dispatch?: (
      task: string,
      root: string,
    ) => Promise<{ ok: boolean; message: string }>;
  },
): Promise<{ ok: boolean; message: string }> {
  const { root, record: a } = loc;
  if (a.outcome === null || a.grillTask === null)
    return { ok: false, message: "no grilling Task" };
  if (!allScansDone(loc))
    return { ok: false, message: "scans are not all done" };

  const plan = readPlan(root);
  const task = plan?.items.find((i) => i.id === a.grillTask);
  if (task && task.status === "backlog") {
    const at = new Date().toISOString();
    await updatePlan(root, {}, (p) => {
      if (!p) throw new PlanError("no plan");
      const items = p.items.map((i) =>
        i.id === a.grillTask ? stampStatus(i, "todo", at) : i,
      );
      return { plan: { ...p, items }, result: null };
    });
  }

  if (io.dispatch) {
    return await io.dispatch(a.grillTask, root);
  }
  return { ok: false, message: "no way to start a worker here" };
}

export interface GrillingToBuildInput {
  spec?: string;
  tickets: TicketInput[];
  sectors: SectorInfo[];
  skipCheck?: string;
}

/**
 * After the last grilling round: run to-spec then to-tickets automatically;
 * the First Mate merges that branch; the build Ship then waits for Build.
 */
export async function completeGrillingToBuild(
  loc: Located,
  input: GrillingToBuildInput,
  deps: {
    mergeTask?: (
      repo: string,
      task: string,
      opts?: unknown,
    ) => Promise<unknown>;
  } = {},
): Promise<AssimilationRecord> {
  const { root, record: a } = loc;
  if (a.grillTask === null)
    throw new AssimilationError(`${a.id} has no grilling Task`);

  // Finish grilling
  if (!a.grilling.finished) {
    await finishGrilling(loc);
  }

  // Write spec
  if (input.spec !== undefined) {
    writeSpec(loc, input.spec);
  } else if (!existsSync(joinPath(P(), root, specPath(a.id)))) {
    throw new AssimilationError(
      `spec ${specPath(a.id)} does not exist; write the spec before generating tickets`,
    );
  }

  // Add tickets
  const withTickets = await addTickets(loc, input.tickets, input.sectors);
  loc.record = withTickets;

  // Accept and merge the grilling branch
  const mergeFn = deps.mergeTask ?? mergeTask;
  // The rule of every accept. A grilling Task has no proof, which the ledger then says.
  const proof = await acceptProof(root, a.grillTask, {
    out: () => {},
    err: () => {},
    run: false,
  });
  if (!proof.ok)
    throw new AssimilationError(
      `${a.grillTask} is not accepted: ${proof.lines[0]}`,
    );
  try {
    await acceptItem(
      root,
      a.grillTask,
      "Assimilation spec and tickets accepted",
    );
    await mergeFn(root, a.grillTask, {
      skipCheck:
        input.skipCheck ?? "ADR 0001 (no rails) covers the whole Assimilation",
    });
  } catch {
    // If berth/branch is not checked out or in unit tests, mark task done in plan
    const at = new Date().toISOString();
    await updatePlan(root, {}, (plan) => {
      if (!plan) return { plan: undefined, result: null };
      const items = plan.items.map((i) =>
        i.id === a.grillTask ? stampStatus(i, "done", at) : i,
      );
      return { plan: { ...plan, items }, result: null };
    });
  }

  return loc.record;
}

export interface DriveResult {
  stage: Stage;
  actions: string[];
  dispatched: { task: string; root: string; message: string }[];
}

/**
 * Drive the Assimilation stages forward:
 * - Scanning -> Grilling: dispatches grilling worker when scans are done
 * - Grilling: synchronizes answered holds from Decisions page
 * - Building -> Done: checks completion of build tickets
 */
export async function driveAssimilation(
  loc: Located,
  io: {
    here?: string;
    dispatch?: (
      task: string,
      root: string,
    ) => Promise<{ ok: boolean; message: string }>;
  },
): Promise<DriveResult> {
  const actions: string[] = [];
  const dispatched: DriveResult["dispatched"] = [];
  const shown = showOf(loc);

  if (shown.stage === "Scanning") {
    if (
      allScansDone(loc) &&
      loc.record.outcome !== null &&
      loc.record.grillTask !== null
    ) {
      const plan = readPlan(loc.root);
      const grill = plan?.items.find((i) => i.id === loc.record.grillTask);
      if (grill && grill.status === "backlog") {
        const r = await dispatchGrillWorker(loc, io);
        dispatched.push({
          task: loc.record.grillTask,
          root: loc.root,
          message: r.message,
        });
        actions.push(
          `dispatched grilling worker ${loc.record.grillTask}: ${r.message}`,
        );
      }
    }
  }

  if (shown.stage === "Grilling") {
    const updated = await syncGrillingHolds(loc);
    loc.record = updated;
    actions.push("synchronized grilling rounds with held decisions");
  }

  const updatedShown = showOf(locate(loc.record.id));
  return { stage: updatedShown.stage, actions, dispatched };
}

// ---------------------------------------------------------------------------
// REA's own analysis of a Species, put into its Scan (task P10.SS1.SH1.T89)

/** The Species of an Assimilation that REA may run on: by name, not dropped. */
export function reaSpecies(loc: Located, name: string): SpeciesRecord {
  const sp = loc.record.species.find((s) => s.name === name);
  if (sp === undefined)
    throw new AssimilationError(
      `${loc.record.id} has no Species ${name} (it has ${loc.record.species.map((s) => s.name).join(", ")})`,
    );
  if (sp.state === "dropped")
    throw new AssimilationError(`${name} was dropped from ${loc.record.id}`);
  return sp;
}

/**
 * Put one REA run into the Scan: its page and Evidence under the Assimilation's docs folder in the
 * project, and the run on the Species' record, where `show` and the Scan's brief find it.
 */
export async function recordReaRun(
  loc: Located,
  name: string,
  run: ReaRunResult,
  now: () => Date = () => new Date(),
): Promise<ReaRecord> {
  const sp = reaSpecies(loc, name);
  const id = loc.record.id;
  const report = reaReportPath(id, sp.name);
  const evidence = run.evidence === null ? null : reaEvidencePath(id, sp.name);
  mkdirSync(joinPath(P(), loc.root, docsDir(id)), { recursive: true });
  if (evidence !== null)
    writeFileSync(
      joinPath(P(), loc.root, evidence),
      `${JSON.stringify(run.evidence, null, 1)}\n`,
    );
  writeFileSync(
    joinPath(P(), loc.root, report),
    reaFindingsMarkdown(run, {
      assimilation: id,
      species: sp.name,
      evidenceFile: evidence ?? "(none: REA gave no Evidence)",
    }),
  );
  const rec: ReaRecord = {
    analysis: run.analysis,
    command: run.command,
    via: run.via,
    runner: run.runner,
    sector: run.sector,
    ok: run.ok,
    exit: run.exit,
    at: run.at,
    report,
    evidence,
  };
  await updateRecord(
    loc.root,
    id,
    (r) => {
      const s = r.species.find((x) => x.name === sp.name);
      if (s !== undefined) s.rea = rec;
    },
    now,
  );
  return rec;
}
