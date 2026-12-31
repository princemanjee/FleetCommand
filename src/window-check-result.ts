// The whole-app check's own result, as the landing gate reads it (task P30.SS2.SH1.T5, ticket G5 of the FleetView fix
// plan). `recordRun` stands around one run of `fleetctl window check`: it notes the commit before the run, and after it
// reads the report the check wrote and keeps what the gate needs: the machine, each page visited with its picture, the
// buttons pressed and left, and every finding. `judgeRuns` then says what is still missing on a commit.
//
//   * A result is of one commit. A checkout with uncommitted work, or one whose commit changed during the run, gives none.
//   * It is written as "running" first, so a run that was cut off is known as that and never as one that passed.
//   * Its hash is in the ledger (`task.window_check`), so a file written or changed by hand is no result, the same rule
//     as `fleetctl proof run` (src/proof.ts).
//   * The gate judges the findings itself, against the known-faults list as it is on origin's default branch: a line the
//     branch adds excuses nothing, and neither does a line whose Task is closed.
//
// The records are `<repo>/.fleet/window-check-results/<commit>/<run>.json`, the pictures in the folder beside each.
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { thisSector } from "./fleet-home.ts";
import { runGitHidden } from "./git-run.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { noteItem, type PlanItem, updatePlan } from "./plan-store.ts";
import { processAlive } from "./proc.ts";
import { copyState } from "./proof.ts";
import {
  CLOSED,
  faultKey,
  type KnownFault,
  LIMITS,
  LOOKS,
} from "./window-check.ts";
import { type ButtonRule, notSeenText, RULES } from "./window-check-buttons.ts";
import { PAGE_LINES } from "./window-check-list.ts";

export const WINDOW_CHECK_EVENT = "task.window_check";
export const KNOWN_FAULTS_FILE = "dev/window-check-known-faults.json";
/** The row of what stands around every page: banner, status bar, bottom line, chat box. */
export const FRAME_PAGE = "frame";

/** A page as the check's own list has it: its name, and what each button that must be pressed is. */
export interface ListedPage {
  id: string;
  title: string;
  buttons: string[];
}

export interface ResultFinding {
  part: string;
  text: string;
  /** Not a fault that was seen: something the check could not prove. */
  unproven?: true;
}

/** One row of the run: a page in one look (`mailbox`, `mailbox@dark`), or the frame. */
export interface ResultRow {
  id: string;
  title: string;
  /** Beside the record; none when the check took none, or withheld it. */
  picture?: { file: string; sha256: string; bytes: number };
  /** The buttons that were pressed, by {@link buttonKey}. */
  pressed: string[];
  findings: ResultFinding[];
}

export interface CheckResult {
  schema_version: 1;
  /** `running` until the run is over; `unusable` when it cannot be tied to the commit, with `why`. */
  state: "running" | "finished" | "unusable";
  why?: string;
  commit: string;
  /** The Task whose branch was checked out, when it was one's. */
  task?: string;
  machine: string;
  /** What the check was asked, for the reader. */
  asked: string[];
  started: string;
  ended?: string;
  pid: number;
  /** The check's own report, as long as its folder is there. */
  report: string;
  /** Every page the check of that commit knows. */
  listed: ListedPage[];
  rows: ResultRow[];
}

const TASK_BRANCH = "fleet/cmd/";
const short = (sha: string): string => sha.slice(0, 7);
export const sha256Of = (b: string | Buffer): string =>
  createHash("sha256").update(b).digest("hex");
const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

export const buttonKey = (
  r: Pick<ButtonRule, "page" | "part" | "name" | "label" | "what">,
): string => JSON.stringify([r.page, r.part, r.name, r.label ?? "", r.what]);

/** The buttons of a page that a run must press: every line that does not say why it is not pressed. */
const mustPress = (page: string): ButtonRule[] =>
  RULES.filter((r) => r.page === page && r.skip === undefined);

/** The check's list of pages and buttons, as this checkout has it. */
export const listedPages = (): ListedPage[] =>
  PAGE_LINES.map((l) => ({
    id: l.page,
    title: l.title,
    buttons: mustPress(l.page).map(buttonKey),
  }));

// ---------------------------------------------------------------------------
// The files

export const resultsDir = (root: string, commit: string): string =>
  join(root, ".fleet", "window-check-results", commit);

function writeResult(file: string, r: CheckResult): string {
  const text = `${JSON.stringify(r, null, 1)}\n`;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
  return sha256Of(text);
}

const isResult = (r: Partial<CheckResult> | null): r is CheckResult =>
  r?.schema_version === 1 &&
  typeof r.commit === "string" &&
  typeof r.machine === "string" &&
  typeof r.state === "string" &&
  Array.isArray(r.rows) &&
  Array.isArray(r.listed) &&
  r.rows.every(
    (x) =>
      typeof x?.id === "string" &&
      Array.isArray(x.pressed) &&
      Array.isArray(x.findings),
  );

/** A record's text as a result, or undefined when it is none. */
export function parseResult(text: string): CheckResult | undefined {
  try {
    const r = JSON.parse(text) as Partial<CheckResult> | null;
    return isResult(r) ? r : undefined;
  } catch {
    return undefined;
  }
}

/** A run on a commit: a result that can be judged, with its text as it is on the disk, or why it is none. */
export type Run =
  | { file: string; name: string; text: string; result: CheckResult }
  | { file: string; no: string };

/** The runs kept for a commit, newest first. Only one the check itself recorded is a result. */
export function readRuns(
  root: string,
  commit: string,
  o: { platform?: Platform; home?: string } = {},
): Run[] {
  const dir = resultsDir(root, commit);
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort()
    .reverse();
  if (names.length === 0) return [];
  const sealed = new Set(
    readLedger(ledgerPath(root, o))
      .records.filter(
        (r) => r.kind === WINDOW_CHECK_EVENT && r.data?.commit === commit,
      )
      .map((r) => r.data?.sha256),
  );
  return names.map((name): Run => {
    const file = join(dir, name);
    try {
      const text = readFileSync(file, "utf8");
      const r = parseResult(text);
      if (r === undefined)
        return { file, no: `${name} is no result of the check` };
      if (r.state === "running")
        return {
          file,
          no: processAlive(r.pid)
            ? `the check started at ${r.started} on ${r.machine} is still running`
            : `the check started at ${r.started} on ${r.machine} was interrupted`,
        };
      if (r.state !== "finished")
        return {
          file,
          no: `the check of ${r.started} does not count: ${r.why}`,
        };
      if (r.commit !== commit || !sealed.has(sha256Of(text)))
        return {
          file,
          no: `${name} is not what the check recorded: it was written or changed by hand`,
        };
      const lost = r.rows.find((x) => {
        if (x.picture === undefined) return false;
        const at = join(dir, x.picture.file);
        return !existsSync(at) || statSync(at).size !== x.picture.bytes;
      });
      return lost === undefined
        ? { file, name, text, result: r }
        : { file, no: `the picture of ${lost.title} of ${name} is gone` };
    } catch (e) {
      return { file, no: `${name} cannot be read: ${messageOf(e)}` };
    }
  });
}

// ---------------------------------------------------------------------------
// Recording

/** What of the check's report.json is read here (written in dev/window-check.ts). */
interface ReportFile {
  pages?: {
    spec: { id: string; title: string };
    captures?: { second: number; picture?: string; withheld?: string }[];
    findings?: { part: string; text: string; level?: string }[];
    buttons?: { pressed?: { rule: ButtonRule }[] };
  }[];
}

function rowsOf(out: string, dir: string, run: string): ResultRow[] {
  const report = JSON.parse(
    readFileSync(join(out, "report.json"), "utf8"),
  ) as ReportFile;
  if (!Array.isArray(report.pages) || report.pages.length === 0)
    throw new Error("the check's report holds no page");
  mkdirSync(join(dir, run), { recursive: true });
  return report.pages.map((p) => {
    const shot = (p.captures ?? [])
      .filter(
        (c) =>
          c.second >= LIMITS.complete &&
          c.picture !== undefined &&
          c.withheld === undefined &&
          existsSync(join(out, c.picture)),
      )
      .at(-1)?.picture;
    let picture: ResultRow["picture"];
    if (shot !== undefined) {
      const file = `${run}/${basename(shot)}`;
      copyFileSync(join(out, shot), join(dir, file));
      const bytes = readFileSync(join(dir, file));
      picture = { file, sha256: sha256Of(bytes), bytes: bytes.length };
    }
    return {
      id: p.spec.id,
      title: p.spec.title,
      ...(picture === undefined ? {} : { picture }),
      pressed: [
        ...new Set((p.buttons?.pressed ?? []).map((x) => buttonKey(x.rule))),
      ],
      findings: (p.findings ?? []).map((f) => ({
        part: f.part,
        text: f.text,
        ...(f.level === "unproven" ? { unproven: true as const } : {}),
      })),
    };
  });
}

/**
 * The Tasks whose branch is at `commit`, the local one or origin's (a branch built on another machine is often here
 * only as origin's): one branch may carry several.
 */
export function tasksAt(root: string, commit: string): string[] {
  const heads = [
    `refs/heads/${TASK_BRANCH}`,
    `refs/remotes/origin/${TASK_BRANCH}`,
  ];
  const r = runGitHidden(root, [
    "for-each-ref",
    "--points-at",
    commit,
    "--format=%(refname)",
    ...heads,
  ]);
  if (r.code !== 0 || r.out === "") return [];
  return [
    ...new Set(
      r.out
        .split(/\r?\n/)
        .map((ref) =>
          ref.slice((heads.find((h) => ref.startsWith(h)) as string).length),
        ),
    ),
  ];
}

/**
 * The repository's main copy, where the results, the plan and the ledger are. Asked of git here and not of
 * src/report.ts, which imports the gate: the check loads this file first, and a circle of imports broke it.
 */
function mainCopy(checkout: string): string {
  const r = runGitHidden(checkout, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  if (r.code !== 0) throw new Error(`${checkout} is not in a git repository`);
  return dirname(r.out);
}

export interface RecordInput {
  /** The checkout whose FleetView is checked. */
  checkout: string;
  /** The words after `window check`. */
  argv: string[];
  /** The folder the check writes its report into. */
  out: string;
}

/**
 * Run the check and record what it said. `run` is the check itself and resolves with its exit code, which is handed on.
 * A result that cannot be kept never changes that code: `lines` says it, and the gate then finds none.
 */
export async function recordRun(
  input: RecordInput,
  run: () => Promise<number>,
  o: {
    platform?: Platform;
    home?: string;
    now?: () => Date;
    machine?: string;
  } = {},
): Promise<{ code: number; lines: string[]; file?: string }> {
  // The bad days are another run with another report; they say nothing of a page's buttons.
  if (input.argv.includes("--bad-days"))
    return { code: await run(), lines: [] };
  const now = o.now ?? (() => new Date());
  const popts = { platform: o.platform, home: o.home };
  let start: { root: string; head: string; dirty: boolean };
  let file: string;
  let result: CheckResult;
  const id = `${now().toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
  try {
    const root = mainCopy(input.checkout);
    start = { root, ...copyState(input.checkout) };
    const branch = runGitHidden(input.checkout, [
      "rev-parse",
      "--abbrev-ref",
      "HEAD",
    ]).out;
    const dir = resultsDir(root, start.head);
    mkdirSync(dir, { recursive: true });
    file = join(dir, `${id}.json`);
    result = {
      schema_version: 1,
      state: "running",
      commit: start.head,
      ...(branch.startsWith(TASK_BRANCH)
        ? { task: branch.slice(TASK_BRANCH.length) }
        : {}),
      // The check gives the fleet's name of it (`recordCheck`, src/window-check-fetch.ts).
      machine: o.machine ?? thisSector(popts),
      asked: input.argv,
      started: now().toISOString(),
      pid: process.pid,
      report: join(resolve(input.out), "report.html"),
      listed: listedPages(),
      rows: [],
    };
    writeResult(file, result);
  } catch (e) {
    return {
      code: await run(),
      lines: [`the result was not recorded: ${messageOf(e)}`],
    };
  }
  const began = Date.now();
  const code = await run();
  const dir = resultsDir(start.root, start.head);
  // Wrong usage (2): nothing was started, so there is no run to keep.
  if (code === 2 && !existsSync(join(input.out, "report.json"))) {
    rmSync(file, { force: true });
    return { code, lines: [] };
  }
  try {
    const end = copyState(input.checkout);
    const reportFile = join(input.out, "report.json");
    if (start.dirty || end.dirty)
      result.why = "the checkout had changes that were not committed";
    else if (end.head !== start.head)
      result.why = `the checkout moved to ${short(end.head)} during the run`;
    else if (
      !existsSync(reportFile) ||
      // A whole second of room: some disks keep a file's time in seconds.
      statSync(reportFile).mtimeMs < began - 1000
    )
      result.why = "it ended without a report";
    result.state = result.why === undefined ? "finished" : "unusable";
    if (result.state === "finished") result.rows = rowsOf(input.out, dir, id);
    result.ended = now().toISOString();
    const sha256 = writeResult(file, result);
    if (result.state === "unusable")
      return {
        code,
        file,
        lines: [`this run does not count for landing: ${result.why}`],
      };
    await appendEvent(
      start.root,
      {
        kind: WINDOW_CHECK_EVENT,
        actor: "fleetctl",
        data: {
          ...(result.task === undefined ? {} : { task: result.task }),
          commit: result.commit,
          machine: result.machine,
          file,
          sha256,
          pages: result.rows.length,
        },
      },
      popts,
    );
    const said = summary(result);
    const tasks = new Set([
      ...(result.task === undefined ? [] : [result.task]),
      ...tasksAt(start.root, result.commit),
    ]);
    const lines = [`recorded for landing: ${said}`, `Result: ${file}`];
    for (const task of tasks)
      try {
        await noteItem(
          start.root,
          task,
          `Whole-app check: ${said}. Result: ${file}. Pictures: ${join(dir, id)}`,
          "system",
          popts,
        );
        await putRecord(
          start.root,
          task,
          {
            at: result.ended,
            commit: result.commit,
            machine: result.machine,
            root: start.root,
            sha256,
          },
          popts,
        );
      } catch (e) {
        lines.push(`${task} has no note of it: ${messageOf(e)}`);
      }
    return { code, file, lines };
  } catch (e) {
    result.state = "unusable";
    result.why = `its result could not be kept: ${messageOf(e)}`;
    try {
      writeResult(file, result);
    } catch {
      // It stays "running", which counts as interrupted.
    }
    return {
      code,
      file,
      lines: [`the result was not recorded: ${result.why}`],
    };
  }
}

const count = (n: number, what: string): string =>
  `${n} ${what}${n === 1 ? "" : "s"}`;

/** One line of a result: what was looked at, where, and how many findings it has. */
export function summary(r: CheckResult): string {
  const all = r.rows.flatMap((x) => x.findings);
  const open = all.filter((f) => f.unproven).length;
  return `commit ${short(r.commit)} on ${r.machine}: ${count(r.rows.length, "row")}, ${count(r.rows.filter((x) => x.picture).length, "picture")}, ${count(new Set(r.rows.flatMap((x) => x.pressed)).size, "button")} pressed, ${count(all.length - open, "fault")}, ${open} not proven`;
}

/**
 * `detail` of a Task: where the check's last result is, as JSON ({@link CheckRecord}). The plan travels and the results
 * stay, so a machine that has none reads here which one to ask (src/window-check-fetch.ts), as for a proof's record.
 */
export const CHECK_KEY = "window_check";

export interface CheckRecord {
  /** When the run ended. First in the text, where a merge of two plans finds it (src/plan-merge.ts). */
  at: string;
  commit: string;
  /** The fleet's name of the machine that made it, and the repository's place there. */
  machine: string;
  root: string;
  sha256: string;
}

/** A Task's record of the check, or undefined when it has none that can be read. */
export function checkRecordOf(
  item: PlanItem | undefined,
): CheckRecord | undefined {
  const v = item?.detail?.[CHECK_KEY];
  if (typeof v !== "string") return undefined;
  try {
    const r = JSON.parse(v) as CheckRecord | null;
    return [r?.at, r?.commit, r?.machine, r?.root, r?.sha256].every(
      (x) => typeof x === "string" && x !== "",
    )
      ? (r as CheckRecord)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Write the record on the Task, beside its other keys. */
const putRecord = (
  root: string,
  task: string,
  record: CheckRecord,
  o: { platform?: Platform; home?: string },
): Promise<undefined> =>
  updatePlan(root, o, (current) => {
    const items = current?.items.map((i) =>
      i.id === task
        ? {
            ...i,
            detail: {
              ...(i.detail ?? {}),
              [CHECK_KEY]: JSON.stringify(record),
            },
            detail_sources: {
              ...(i.detail_sources ?? {}),
              [CHECK_KEY]: "recorded",
            },
          }
        : i,
    );
    return {
      plan:
        current === undefined || items === undefined
          ? undefined
          : { ...current, items },
      result: undefined,
    };
  });

// ---------------------------------------------------------------------------
// The known faults

/** The known-faults list of a commit or branch, and why it could not be read. */
export function knownFaultsAt(
  root: string,
  ref: string,
): { lines: KnownFault[]; no?: string } {
  const r = runGitHidden(root, ["show", `${ref}:${KNOWN_FAULTS_FILE}`]);
  // A repository without the list has no known fault.
  if (r.code !== 0) return { lines: [] };
  try {
    const lines = JSON.parse(r.out) as KnownFault[];
    if (!Array.isArray(lines)) throw new Error("it is not a list");
    return { lines };
  } catch (e) {
    return {
      lines: [],
      no: `the known-faults list on ${ref} cannot be read (${messageOf(e)})`,
    };
  }
}

// ---------------------------------------------------------------------------
// The judgement

export interface Judged {
  passes: boolean;
  /** The runs that count, newest first. */
  runs: CheckResult[];
  /** Rows no run has looked at, or has no picture of, by title. */
  noPage: { id: string; title: string }[];
  /** Buttons no run has pressed: what each is, with its page. */
  noButton: { page: string; title: string; what: string }[];
  /** Findings no line covers. */
  fresh: { title: string; finding: ResultFinding }[];
  /** Lines that would cover a finding, and whose Task is closed or not in the plan. */
  closed: { line: KnownFault; status: string }[];
  /** Lines whose page was looked at without the fault: each can go. */
  gone: KnownFault[];
  /** Runs on the commit that do not count, and why. */
  no: string[];
  /** The known-faults list could not be read. */
  list?: string;
}

const nameOf = (key: string): { name: string; what: string } => {
  const k = JSON.parse(key) as string[];
  return { name: String(k[2]), what: String(k[4]) };
};
const whatOf = (key: string): string => nameOf(key).what;

/**
 * What the runs on one commit leave open. `pages` are the pages a change touches; undefined: every page, and the frame's
 * own buttons too. Runs add up, page by page: a later run takes the place of an earlier one's row only when it looked at
 * least as far, so a fault is never hidden by a smaller run made after it.
 */
export function judgeRuns(
  runs: readonly Run[],
  pages: readonly string[] | undefined,
  known: { lines: KnownFault[]; no?: string },
  /** The plan's Tasks and the status of each; undefined when no plan could be read. */
  plan: Record<string, string> | undefined,
): Judged {
  const good = runs.flatMap((r) => ("result" in r ? [r.result] : []));
  const no = runs.flatMap((r) => ("no" in r ? [r.no] : []));
  // The list of the newest run is the commit's own; without a run, this fleetctl's.
  const listed = good[0]?.listed ?? listedPages();
  const rows: { row: ResultRow; of: CheckResult }[] = [];
  const holds = (big: readonly string[], small: readonly string[]) => {
    const have = new Set(big);
    return small.every((x) => have.has(x));
  };
  const ids = (r: CheckResult) => r.rows.map((x) => x.id);
  for (const of of good)
    for (const row of of.rows) {
      const newer = rows.some(
        (x) =>
          x.row.id === row.id &&
          holds(x.row.pressed, row.pressed) &&
          // The frame's row is of every page that was open: a run of fewer pages says less.
          (row.id !== FRAME_PAGE || holds(ids(x.of), ids(of))),
      );
      if (!newer) rows.push({ row, of });
    }

  // What must be looked at. A page the commit's own check no longer has cannot be asked for.
  const need = listed.filter(
    (l) => pages === undefined || pages.includes(l.id),
  );
  const looks = ["", ...LOOKS.map((l) => `@${l.id}`)];
  const noPage: Judged["noPage"] = [];
  const noButton: Judged["noButton"] = [];
  for (const l of need) {
    const of = (id: string) => rows.filter((x) => x.row.id === id);
    if (l.id !== FRAME_PAGE)
      for (const look of looks)
        if (!of(`${l.id}${look}`).some((x) => x.row.picture !== undefined))
          noPage.push({
            id: `${l.id}${look}`,
            title:
              look === ""
                ? l.title
                : `${l.title} (${LOOKS.find((x) => `@${x.id}` === look)?.name})`,
          });
    const pressed = new Set(rows.flatMap((x) => x.row.pressed));
    // A run that looked for a button and did not find it says so in a finding, and that finding is judged below: it
    // needs a line with an open Task. Asked for here as well, no line could ever cover it.
    const lookedFor = new Set(
      of(l.id).flatMap((x) => x.row.findings.map((f) => f.text)),
    );
    for (const b of l.buttons)
      if (!pressed.has(b) && !lookedFor.has(notSeenText(nameOf(b))))
        noButton.push({ page: l.id, title: l.title, what: whatOf(b) });
  }

  // Every finding of every row, on pages the change does not touch too: a new fault there is the change's as well.
  const lines = new Map<string, KnownFault[]>();
  for (const l of known.lines)
    if (
      [l?.page, l?.part, l?.text, l?.task].every((x) => typeof x === "string")
    )
      lines.set(faultKey(l), [...(lines.get(faultKey(l)) ?? []), l]);
  const fresh: Judged["fresh"] = [];
  const closed = new Map<string, { line: KnownFault; status: string }>();
  const seen = new Set<string>();
  for (const { row } of rows)
    for (const f of row.findings) {
      const key = faultKey({ page: row.id, part: f.part, text: f.text });
      seen.add(key);
      // A fault of the run itself (a picture not taken, a true value not read) is never excused.
      const mine = f.part === "run" ? [] : (lines.get(key) ?? []);
      const open = mine.some((l) => {
        const status = plan?.[l.task];
        return status !== undefined && !CLOSED.includes(status);
      });
      if (open) continue;
      fresh.push({ title: row.title, finding: f });
      for (const l of mine)
        closed.set(JSON.stringify(l), {
          line: l,
          status:
            plan === undefined
              ? "not looked up: the plan cannot be read"
              : (plan[l.task] ?? "not in the plan"),
        });
    }
  const visited = new Set(rows.map((x) => x.row.id));
  const gone = [...lines.values()]
    .flat()
    .filter((l) => visited.has(l.page) && !seen.has(faultKey(l)));
  return {
    passes:
      good.length > 0 &&
      noPage.length === 0 &&
      noButton.length === 0 &&
      fresh.length === 0,
    runs: good.filter((r) => rows.some((x) => x.of === r)),
    noPage,
    noButton,
    fresh,
    closed: [...closed.values()],
    gone,
    no,
    ...(known.no === undefined ? {} : { list: known.no }),
  };
}

/** `a, b, c and 4 more`. */
const some = (all: string[], n: number, between = ", "): string =>
  all.length > n
    ? `${all.slice(0, n).join(between)} and ${all.length - n} more`
    : all.join(between);
const clip = (s: string, n: number): string =>
  s.length > n ? `${s.slice(0, n - 1)}…` : s;

/** What a judgement leaves open, in plain words: one sentence for each kind, the pages and buttons by name. */
export function openWords(j: Judged): string[] {
  const out: string[] = [];
  if (j.runs.length === 0)
    out.push(
      j.no.length === 0
        ? "the check has not run on this commit"
        : some(j.no, 2),
    );
  else if (j.no.length > 0 && !j.passes)
    out.push(`also there: ${some(j.no, 2)}`);
  if (j.list !== undefined) out.push(j.list);
  if (j.noPage.length > 0)
    out.push(
      `pages not checked: ${some(
        j.noPage.map((p) => p.title),
        9,
      )}`,
    );
  if (j.noButton.length > 0) {
    const by = new Map<string, string[]>();
    for (const b of j.noButton)
      by.set(b.title, [...(by.get(b.title) ?? []), b.what]);
    out.push(
      `buttons not pressed: ${some(
        [...by].map(
          ([title, all]) =>
            `${title}: ${some(
              all.map((w) => clip(w, 60)),
              by.size > 3 ? 2 : 5,
            )}`,
        ),
        5,
        "; ",
      )}`,
    );
  }
  if (j.fresh.length > 0)
    out.push(
      `${count(j.fresh.length, "finding")} the known-faults list on the default branch does not cover: ${some(
        j.fresh.map(
          (f) =>
            `${f.title}, ${f.finding.part}: ${f.finding.unproven ? "not proven: " : ""}${clip(f.finding.text, 140)}`,
        ),
        5,
        "; ",
      )}`,
    );
  if (j.closed.length > 0)
    out.push(
      `${count(j.closed.length, "line")} of that list excuse${j.closed.length === 1 ? "s" : ""} nothing any more: ${some(
        j.closed.map((c) => `${c.line.task} (${c.status}) for ${c.line.page}`),
        5,
      )}`,
    );
  return out;
}

/** Lines of the list that can go, or undefined. */
export const goneWords = (j: Judged): string | undefined =>
  j.gone.length === 0
    ? undefined
    : `these lines of the known-faults list can go, their fault was not seen: ${some(
        j.gone.map((l) => `${l.page}, ${l.part} (${l.task})`),
        8,
      )}`;
