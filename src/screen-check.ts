// `fleetctl screen check`: the after-landing screen check (task P10.SS1.SH1.T60).
//
// After a FleetCommand landing, the owner's real pages (Decisions, Dashboard, Tasks, the machine list) are drawn
// on every machine of the fleet (this one and each Sector machine), from live data, by the FleetView code the
// window there runs, once for every choice of the fleet selector (screen-check-render.ts). What they show is
// compared:
//   1. on each machine, the sidebar's Decisions badge (and its tooltip, and the page header) equals the rows the
//      Decisions page lists, for every fleet choice;
//   2. two machines showing the same fleet show the same numbers, the same rows and the same projects;
//   3. nothing shown at the last good check has gone without a recorded reason: a decision answered or deferred,
//      a task whose state moved on, a fleet that cannot be reached now (and said why), or a reason the
//      supervisor gave with `--accept`.
// Every machine that cannot be checked is a difference too. The run is kept in the fleet home
// (`<fleet home>/screen-check/`): last.json (this run), last-good.json (the last run with no difference, or one
// accepted with --accept) and a picture of each page (pictures/<machine>/<page>-<choice>.svg, the page's own
// text in its order, drawn from the elements the page built; the window itself is never captured).
// Exit 0: no difference. Exit 1: the differences, one plain line each. Exit 2: wrong usage.
//
//   fleetctl screen check [--json] [--accept "<reason>"] [--pages a,b] [--choices a,b] [--machines a,b]
//   fleetctl screen check --here [--via <fleet>] [--pages a,b] [--choices a,b] --json
//       This machine only (what the full check asks each machine for). --via <fleet>: draws the pages here
//       with that fleet's data (every fleetctl call goes to it), for a machine whose fleetctl has no
//       `screen check` yet. --mod <folder>: draws with that FleetView folder (a berth's mods/fleet-view) in
//       place of the one installed for the window, to see a change before it lands.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { getFleetHome, readFleetSettings } from "./fleet-home.ts";
import { bunSocket } from "./live-socket.ts";
import { joinPath, type Platform } from "./paths.ts";
import { type ExecResult, runProgram } from "./screen-check-host.ts";
import {
  logStamp,
  PAGES,
  type PageName,
  type PageRecord,
  type RenderResult,
  renderPages,
} from "./screen-check-render.ts";
import { selfCommand } from "./self-command.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const SCREEN_CHECK_USAGE = [
  'Usage: fleetctl screen check [--json] [--accept "<reason>"] [--pages decisions,dashboard,tasks,machines,map,...]',
  "                             [--choices all,local,<fleet>] [--machines <name>,...]",
  "       fleetctl screen check --here [--via <fleet>] [--mod <FleetView folder>] [--pages ...] [--choices ...] --json",
  "       fleetctl screen check --here --compare-live [--mod <FleetView folder>] [--pages ...] [--choices ...] [--json]",
  "       fleetctl screen check --here --from-live [--mod <FleetView folder>] [--pages ...] [--choices ...] [--json]",
].join("\n");

/** One machine's answer to `screen check --here`. */
export interface MachineRender extends RenderResult {
  /** `sector here --json` of the machine drawn. */
  here: { name?: string; host?: string; os?: string } | null;
  /** That machine's Sector names and hosts (`sector ls --json`), to name its fleets the same as every machine. */
  sectors: Record<string, string>;
  /** Set when the pages were drawn on another machine with this one's data. */
  via?: string;
  version: string;
}

export interface MachineResult {
  /** The machine's name as every machine knows it (its host name, lower case, without ".local"). */
  machine: string;
  /** The Sector name this machine is reached by from here ("local" for this one). */
  fleet: string;
  ok: boolean;
  reason: string;
  note: string;
  render: MachineRender | null;
}

export interface Difference {
  kind: "badge" | "machines" | "vanished" | "unreachable" | "page";
  machine: string;
  page?: PageName;
  choice?: string;
  text: string;
}

export interface CheckRun {
  at: string;
  machines: MachineResult[];
  differences: Difference[];
  accepted?: string;
}

// ------------------------------------------------------------ names that read the same on every machine
/** A machine's name: its host name, lower case, without a trailing ".local". */
export const canonHost = (host: string): string =>
  String(host ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");

/** How a fleet name drawn on `r` reads on every machine ("local" is that machine itself). */
export function canonFleet(
  r: Pick<MachineRender, "here" | "sectors">,
  fleet: string,
): string {
  const f = String(fleet ?? "local") || "local";
  if (f === "all") return "all";
  if (f === "local") return canonHost(r.here?.host ?? r.here?.name ?? "local");
  return canonHost(r.sectors[f] ?? f);
}
const canonRow = (r: MachineRender, row: string): string => {
  const at = row.indexOf("|");
  if (at < 0) return row;
  const head = row.slice(0, at);
  // A fleet named inside an item's id (done:d:local:FleetCommand:T1) is named as every machine names it too.
  if (head !== "machine")
    return `${canonFleet(r, head)}${row
      .slice(at)
      .replace(
        /(^|[:|])local(?=:)/g,
        (_m, lead) => `${lead}${canonFleet(r, "local")}`,
      )}`;
  // The machine list names this machine by its Sector name ("windows") and the others by theirs.
  const name = row.slice(
    at + 1,
    row.indexOf("|", at + 1) < 0 ? undefined : row.indexOf("|", at + 1),
  );
  return `machine|${name === r.here?.name ? canonFleet(r, "local") : canonFleet(r, name)}|`;
};
/** A page record with every fleet named as every machine names it. */
export function canonRecord(r: MachineRender, p: PageRecord): PageRecord {
  const rows = p.rows.map((x) => canonRow(r, x)).sort();
  const projects: Record<string, string[]> = {};
  for (const [f, names] of Object.entries(p.projects))
    projects[canonFleet(r, f)] = [...names].sort();
  const status: Record<string, string> = {};
  for (const [k, v] of Object.entries(p.status ?? {}))
    status[canonRow(r, k)] = v;
  return {
    ...p,
    choice: canonFleet(r, p.choice),
    rows,
    projects,
    closed: (p.closed ?? []).map((x) => canonRow(r, x)),
    status,
  };
}

// ------------------------------------------------------------ the comparisons
const PAGE_WORD: Record<PageName, string> = {
  decisions: "Decisions",
  dashboard: "Dashboard",
  tasks: "Tasks",
  machines: "machine list",
  map: "Map",
  spacedocks: "Spacedocks",
  shipslog: "Ship's Log",
  topology: "Topology",
  bugs: "Bugs",
  assimilations: "Assimilations",
  spend: "Spend",
};
const choiceWord = (c: string) => (c === "all" ? "all fleets" : `fleet ${c}`);
const few = (xs: string[], n = 8) =>
  xs.length <= n
    ? xs.join(", ")
    : `${xs.slice(0, n).join(", ")} and ${xs.length - n} more`;
const itemOf = (row: string) =>
  row.split("|").slice(1).filter(Boolean).join(" ") || row;

/** Check 1: on one machine, the sidebar badge, its tooltip, the page header and the page's rows agree. */
export function badgeDifferences(
  machine: string,
  pages: PageRecord[],
): Difference[] {
  const out: Difference[] = [];
  for (const p of pages) {
    if (p.page !== "decisions") continue;
    const c = p.counts;
    const shown = [
      c.sidebarBadge,
      c.sidebarTooltip,
      c.header,
      c.pageRows,
      c.waiting,
    ];
    if (new Set(shown).size === 1) continue;
    out.push({
      kind: "badge",
      machine,
      page: "decisions",
      choice: p.choice,
      text: `${machine}, Decisions (${choiceWord(p.choice)}): the sidebar badge says ${c.sidebarBadge} (tooltip ${c.sidebarTooltip}), the page header ${c.header}, the page lists ${c.pageRows} rows waiting (it counts ${c.waiting})`,
    });
  }
  return out;
}

/** What one page said went wrong, as differences (a page that could not read part of the fleet). */
export function pageProblems(
  machine: string,
  pages: PageRecord[],
): Difference[] {
  const out: Difference[] = [];
  const seen = new Set<string>();
  for (const p of pages)
    for (const problem of [...p.problems, ...shownProblems(p)]) {
      const key = `${p.page}\t${problem}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        kind: "page",
        machine,
        page: p.page,
        choice: p.choice,
        text: `${machine}, ${PAGE_WORD[p.page]}: ${problem}`,
      });
    }
  return out;
}
/** Text a page shows when part of it could not be read ("Could not read the decisions: ..."). */
export function shownProblems(p: PageRecord): string[] {
  return p.text.filter((t) =>
    /^Could not read|cannot run fleetctl|could not be read/i.test(t),
  );
}

// ------------------------------------------------------------ live spend totals (task P10.SS1.SH1.T110)
// The Spend page's totals from session logs ("~$85.92 from session logs, outside StarFleet Command ...") rise
// while agents work, and each machine reads them at its own moment: on 16 Dec the Mac fleet's row read ~$85.92
// on the Mac, ~$85.96 on the PC and ~$85.99 on the ROG. Two Spend lines that differ only in their dollar
// amounts are the same line when every amount differs by no more than the fleet can spend between the two
// reads: LIVE_SPEND_USD_PER_MIN for each minute from the first machine's start to the last one's end, plus
// SKEW_MS for the machines' clocks, plus the rounding of the amounts as shown. A bigger gap, a line with other
// words, or a machine that did not say when it drew, stays a difference.
/** The most the fleet is taken to spend in a minute (16 Dec: about $0.23 a minute over the whole day). */
export const LIVE_SPEND_USD_PER_MIN = 1;
/** How far apart two machines' clocks are taken to be. */
export const SKEW_MS = 60_000;
const AMOUNT = /\$(\d+(?:\.\d+)?)/g;
const amountsOf = (line: string) =>
  [...line.matchAll(AMOUNT)].map((x) => x[1] as string);
const unitOf = (shown: string) => 10 ** -(shown.split(".")[1]?.length ?? 0);
/** A machine's drawing window: when it started and finished (its own clock). */
export interface DrawWindow {
  start: number;
  end: number;
}
/** The most a live amount can rise between two machines' reads, in dollars; null when a window is unknown. */
export function liveAllowance(
  a: DrawWindow | undefined,
  b: DrawWindow | undefined,
): number | null {
  if (!a || !b || ![a.start, a.end, b.start, b.end].every(Number.isFinite))
    return null;
  const span = Math.max(a.end, b.end) - Math.min(a.start, b.start);
  return (LIVE_SPEND_USD_PER_MIN * (Math.max(0, span) + SKEW_MS)) / 60_000;
}
/**
 * The lines of `onlyA` and `onlyB` that are one live total read at two moments, paired off: the same words, and
 * every dollar amount within `allowance` (plus its rounding). Returns the lines left unpaired on each side.
 */
export function pairLiveTotals(
  onlyA: string[],
  onlyB: string[],
  allowance: number | null,
): { onlyA: string[]; onlyB: string[]; paired: Array<[string, string]> } {
  if (allowance === null) return { onlyA, onlyB, paired: [] };
  const key = (x: string) => x.replace(AMOUNT, () => "$<usd>");
  const restB = [...onlyB];
  const leftA: string[] = [];
  const paired: Array<[string, string]> = [];
  for (const x of onlyA) {
    const ax = amountsOf(x);
    const i = ax.length
      ? restB.findIndex((y) => {
          if (key(y) !== key(x)) return false;
          const ay = amountsOf(y);
          return (
            ay.length === ax.length &&
            ax.every((v, k) => {
              const w = ay[k] as string;
              const slack = (unitOf(v) + unitOf(w)) / 2;
              return Math.abs(Number(v) - Number(w)) <= allowance + slack;
            })
          );
        })
      : -1;
    if (i < 0) leftA.push(x);
    else paired.push([x, restB.splice(i, 1)[0] as string]);
  }
  return { onlyA: leftA, onlyB: restB, paired };
}

// ------------------------------------------------------------ Ship's Log lines in flight (task P10.SS1.SH1.T112)
// A line written to a Ship's Log while the check runs reaches the machines at different moments: on 16 Dec two
// lines the Mac's page showed, stamped "now", were not yet on the PC's or the ROG's. A row on one machine only
// that was written after the earlier of the two machines began drawing (less SKEW_MS for their clocks) is in
// flight, not a difference, and the line counts are compared without such rows. A row written before that, or
// a machine that did not say when it drew, stays a difference; the next check compares the rows left in flight.
/** The time from which a Ship's Log row is in flight between two machines; null when a window is unknown. */
export function inFlightFrom(
  a: DrawWindow | undefined,
  b: DrawWindow | undefined,
): number | null {
  if (!a || !b || !Number.isFinite(a.start) || !Number.isFinite(b.start))
    return null;
  return Math.min(a.start, b.start) - SKEW_MS;
}
/** Whether a row is a Ship's Log line written at or after `from`. */
export const logInFlight = (row: string, from: number | null): boolean => {
  if (from === null) return false;
  const t = logStamp(row);
  return t !== null && t >= from;
};
/** A page's counts with its Ship's Log lines in flight left out (other pages: as they are). */
function settledCounts(
  p: PageRecord,
  from: number | null,
): Record<string, number> {
  if (p.page !== "shipslog" || from === null || !("logLines" in p.counts))
    return p.counts;
  return {
    ...p.counts,
    logLines: p.rows.filter(
      (r) => logStamp(r) !== null && !logInFlight(r, from),
    ).length,
  };
}

/** Check 2: two machines showing the same fleet on the same page show the same numbers, rows and projects. */
export function machineDifferences(
  a: { machine: string; pages: PageRecord[]; window?: DrawWindow },
  b: { machine: string; pages: PageRecord[]; window?: DrawWindow },
): Difference[] {
  const out: Difference[] = [];
  for (const pa of a.pages) {
    const pb = b.pages.find(
      (x) => x.page === pa.page && x.choice === pa.choice,
    );
    if (!pb) continue;
    const where = `${PAGE_WORD[pa.page]} (${choiceWord(pa.choice)})`;
    const base = {
      kind: "machines" as const,
      machine: `${a.machine}/${b.machine}`,
      page: pa.page,
      choice: pa.choice,
    };
    const from =
      pa.page === "shipslog" ? inFlightFrom(a.window, b.window) : null;
    const ca = settledCounts(pa, from);
    const cb = settledCounts(pb, from);
    const counts = [...new Set([...Object.keys(ca), ...Object.keys(cb)])]
      .filter((k) => ca[k] !== cb[k])
      .map((k) => `${k} ${a.machine} ${ca[k]}, ${b.machine} ${cb[k]}`);
    if (counts.length)
      out.push({
        ...base,
        text: `${where}: the numbers differ: ${counts.join("; ")}`,
      });
    const ra = new Set(pa.rows);
    const rb = new Set(pb.rows);
    const strictA = pa.rows.filter((x) => !rb.has(x) && !logInFlight(x, from));
    const strictB = pb.rows.filter((x) => !ra.has(x) && !logInFlight(x, from));
    const { onlyA, onlyB } =
      pa.page === "spend"
        ? pairLiveTotals(strictA, strictB, liveAllowance(a.window, b.window))
        : { onlyA: strictA, onlyB: strictB };
    if (onlyA.length)
      out.push({
        ...base,
        text: `${where}: ${onlyA.length} row(s) on ${a.machine} missing on ${b.machine}: ${few(onlyA.map(itemOf))}`,
      });
    if (onlyB.length)
      out.push({
        ...base,
        text: `${where}: ${onlyB.length} row(s) on ${b.machine} missing on ${a.machine}: ${few(onlyB.map(itemOf))}`,
      });
    for (const fleet of [
      ...new Set([...Object.keys(pa.projects), ...Object.keys(pb.projects)]),
    ].sort()) {
      const xa = pa.projects[fleet] ?? [];
      const xb = pb.projects[fleet] ?? [];
      const missB = xa.filter((x) => !xb.includes(x));
      const missA = xb.filter((x) => !xa.includes(x));
      if (missB.length || missA.length)
        out.push({
          ...base,
          text: `${where}: projects of fleet ${fleet} differ:${missB.length ? ` only on ${a.machine}: ${few(missB)}.` : ""}${missA.length ? ` only on ${b.machine}: ${few(missA)}.` : ""}`,
        });
    }
  }
  return out;
}

/** Projects named twice in one fleet on one page (the same project listed under two names). */
export function overlapDifferences(
  machine: string,
  pages: PageRecord[],
): Difference[] {
  const out: Difference[] = [];
  for (const p of pages)
    for (const [fleet, names] of Object.entries(p.projects)) {
      const twice = names.filter((n, i) => names.indexOf(n) !== i);
      if (twice.length)
        out.push({
          kind: "page",
          machine,
          page: p.page,
          choice: p.choice,
          text: `${machine}, ${PAGE_WORD[p.page]} (${choiceWord(p.choice)}): fleet ${fleet} lists ${few(twice)} more than once`,
        });
    }
  return out;
}

const PLAN_ID = /\.T\d+$|^P\d+(\.\w+)*\.T\d+$/;
const WAITING_STATES = new Set(["blocked", "review"]);

// ------------------------------------------------------------ Spend rows that age out by date (task P10.SS1.SH1.T150)
// The Spend page lists one row per day ("2026-12-16 · from session logs") for a window of dates, and a
// "No usage in the logs today · ..." line for today. When the day rolls over, the oldest day leaves the window and
// the "today" line changes: that is the date moving, not a row lost. A day row is excused only when its date is
// older than every day row shown now (the window slid past it); a day missing from the middle or newer than the
// oldest one shown, or any other line, stays a difference.
const SPEND_DAY = /^text\|(\d{4}-\d{2}-\d{2})\b/;
const SPEND_TODAY = /^text\|No usage in the logs today\b/;
function spendReason(
  row: string,
  now: PageRecord[],
  choice: string,
): string | null {
  const page = now.find((p) => p.page === "spend" && p.choice === choice);
  if (!page) return null;
  const days = page.rows
    .map((r) => SPEND_DAY.exec(r)?.[1])
    .filter((d): d is string => Boolean(d));
  const day = SPEND_DAY.exec(row)?.[1];
  if (day && days.length && days.every((d) => d > day))
    return "aged out of the dates the page shows";
  // The "no usage today" line names the machines with no usage today; it changes when the day does.
  if (
    SPEND_TODAY.test(row) &&
    (page.rows.some((r) => SPEND_TODAY.test(r)) || days.length)
  )
    return "the no-usage-today line changed with the date";
  return null;
}

/** Why a row that was shown before is not shown now, or null when nothing records why. */
export function vanishReason(
  row: string,
  page: PageRecord,
  now: PageRecord[],
  gone: Set<string>,
): string | null {
  const [fleet = "", , id = ""] = row.split("|");
  if (gone.has(fleet)) return `fleet ${fleet} could not be read this time`;
  const item = id.includes(":") ? id.slice(id.indexOf(":") + 1) : id;
  if (page.page === "spend") return spendReason(row, now, page.choice);
  if (page.page === "decisions" || page.page === "dashboard") {
    const dec = now.find(
      (p) => p.page === "decisions" && p.choice === page.choice,
    );
    if (
      dec?.closed?.some(
        (c) => c.split("|")[0] === fleet && c.endsWith(`|${item}`),
      )
    )
      return "answered or deferred";
    if (PLAN_ID.test(item)) {
      const tasks = now.find(
        (p) => p.page === "tasks" && p.choice === page.choice,
      );
      const states = Object.entries(tasks?.status ?? {})
        .filter(([k]) => k.split("|")[0] === fleet && k.endsWith(`|${item}`))
        .map(([, s]) => s);
      if (states.length && states.every((s) => !WAITING_STATES.has(s)))
        return `its task is now ${states[0]}`;
    }
    // A Dashboard row that is not a waiting task or decision (working, ready, done, a message) comes and goes.
    if (page.page === "dashboard" && !/^needs:/.test(id))
      return "not a waiting row";
    if (page.page === "dashboard" && !PLAN_ID.test(item))
      return "a message, answered or read";
  }
  return null;
}

/** Check 3: what the last good check showed and this one does not, with no recorded reason. */
export function vanishedDifferences(
  before: CheckRun | null,
  after: MachineResult[],
): Difference[] {
  if (!before) return [];
  const out: Difference[] = [];
  const unreadFleets = new Set<string>();
  // A machine not read this time, by its own name and by the name each drawn machine gives it.
  for (const m of after)
    if (!m.ok) {
      unreadFleets.add(m.machine);
      for (const r of after)
        if (r.render) unreadFleets.add(canonFleet(r.render, m.fleet));
    }
  for (const m of after) {
    if (!m.render) continue;
    const old = before.machines.find((x) => x.machine === m.machine)?.render;
    if (!old) continue;
    const nowPages = m.render.pages.map((p) =>
      canonRecord(m.render as MachineRender, p),
    );
    const oldPages = old.pages.map((p) => canonRecord(old, p));
    const choicesNow = new Set(nowPages.map((p) => p.choice));
    for (const c of oldPages.map((p) => p.choice))
      if (!choicesNow.has(c) && c !== "all") unreadFleets.add(c);
    for (const op of oldPages) {
      const np = nowPages.find(
        (p) => p.page === op.page && p.choice === op.choice,
      );
      const where = `${m.machine}, ${PAGE_WORD[op.page]} (${choiceWord(op.choice)})`;
      if (!np) {
        if (unreadFleets.has(op.choice)) continue;
        out.push({
          kind: "vanished",
          machine: m.machine,
          page: op.page,
          choice: op.choice,
          text: `${where}: shown at the last good check, not drawn now`,
        });
        continue;
      }
      const have = new Set(np.rows);
      const lost = op.rows.filter(
        (r) =>
          !have.has(r) && vanishReason(r, op, nowPages, unreadFleets) === null,
      );
      if (lost.length)
        out.push({
          kind: "vanished",
          machine: m.machine,
          page: op.page,
          choice: op.choice,
          text: `${where}: ${lost.length} row(s) gone since the last good check with no recorded reason: ${few(lost.map(itemOf))}`,
        });
      if (op.page === "tasks" || op.page === "machines")
        for (const [fleet, names] of Object.entries(op.projects)) {
          if (unreadFleets.has(fleet)) continue;
          const lostP = names.filter(
            (n) => !(np.projects[fleet] ?? []).includes(n),
          );
          if (lostP.length)
            out.push({
              kind: "vanished",
              machine: m.machine,
              page: op.page,
              choice: op.choice,
              text: `${where}: project(s) of fleet ${fleet} gone since the last good check: ${few(lostP)}`,
            });
        }
    }
  }
  return out;
}

/** Every difference of one run. */
export function compareRun(
  machines: MachineResult[],
  before: CheckRun | null,
): Difference[] {
  const out: Difference[] = [];
  for (const m of machines)
    if (!m.ok)
      out.push({
        kind: "unreachable",
        machine: m.machine,
        text: `${m.machine} could not be checked: ${m.reason}`,
      });
  const drawn = machines
    .filter((m) => m.render)
    .map((m) => {
      const r = m.render as MachineRender;
      return {
        machine: m.machine,
        pages: r.pages.map((p) => canonRecord(r, p)),
        window:
          r.startedAt !== undefined && r.endedAt !== undefined
            ? { start: r.startedAt, end: r.endedAt }
            : undefined,
      };
    });
  for (const d of drawn) {
    out.push(...badgeDifferences(d.machine, d.pages));
    out.push(...pageProblems(d.machine, d.pages));
    out.push(...overlapDifferences(d.machine, d.pages));
  }
  for (let i = 0; i < drawn.length; i++)
    for (let j = i + 1; j < drawn.length; j++)
      out.push(
        ...machineDifferences(
          drawn[i] as (typeof drawn)[0],
          drawn[j] as (typeof drawn)[0],
        ),
      );
  out.push(...vanishedDifferences(before, machines));
  // A machine drawn here with its data (its fleetctl cannot draw its own pages yet) is named so on each line.
  const via = new Map(
    machines.filter((m) => m.render?.via).map((m) => [m.machine, m.note]),
  );
  for (const d of out)
    for (const [name] of via)
      if (d.machine.split("/").includes(name))
        d.text = `${d.text} [${name} drawn on this machine with its data, not by its own window's code]`;
  return mergeChoices(out);
}

/** One line for a difference that every fleet choice repeats (a page that does not filter by fleet). */
export function mergeChoices(list: Difference[]): Difference[] {
  const groups = new Map<string, { d: Difference; choices: string[] }>();
  const out: Array<{ d: Difference; choices: string[] } | Difference> = [];
  for (const d of list) {
    if (d.choice === undefined) {
      out.push(d);
      continue;
    }
    const word = `(${choiceWord(d.choice)})`;
    const key = `${d.kind}	${d.machine}	${d.page}	${d.text.replace(word, "(#)")}`;
    const g = groups.get(key);
    if (g) g.choices.push(d.choice);
    else {
      const entry = { d, choices: [d.choice] };
      groups.set(key, entry);
      out.push(entry);
    }
  }
  return out.map((x) => {
    if (!("choices" in x)) return x;
    if (x.choices.length === 1) return x.d;
    const word = `(${choiceWord(x.d.choice as string)})`;
    return {
      ...x.d,
      text: x.d.text.replace(
        word,
        `(${x.choices.length} fleet choices: ${few(x.choices.map(choiceWord), 4)})`,
      ),
    };
  });
}

// ------------------------------------------------------------ the picture of a page
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** A picture of a drawn page: its text, line by line, in the order the page drew it (no pixels of the window). */
export function pagePicture(
  title: string,
  p: PageRecord,
  maxLines = 400,
): string {
  const lines = [
    title,
    ...Object.entries(p.counts).map(([k, v]) => `${k}: ${v}`),
    "",
    ...p.text,
  ].slice(0, maxLines);
  const h = 24 + lines.length * 18;
  const body = lines
    .map(
      (l, i) =>
        `<text x="12" y="${24 + i * 18}"${i === 0 ? ' font-weight="bold"' : ""}>${esc(l.length > 160 ? `${l.slice(0, 157)}...` : l)}</text>`,
    )
    .join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="${h}" font-family="Segoe UI, Helvetica, sans-serif" font-size="13" fill="#e8e8e8"><rect width="100%" height="100%" fill="#141414"/>\n${body}\n</svg>\n`;
}

// ------------------------------------------------------------ running it
export interface CheckIo {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Runs fleetctl (this program) with arguments; default a new process of this program. */
  fleetctl?: (args: string[], timeoutMs: number) => Promise<ExecResult>;
  fleetHome?: string;
  now?: () => Date;
  platform?: Platform;
}

const runSelf = (args: string[], timeoutMs: number) => {
  const [cmd = "fleetctl", ...lead] = selfCommand();
  return runProgram(cmd, [...lead, ...args], { timeout: timeoutMs });
};
const parse = <T>(s: string): T | null => {
  try {
    return JSON.parse(String(s).replace(/^﻿/, "")) as T;
  } catch {
    return null;
  }
};

interface Args {
  here: boolean;
  json: boolean;
  /** Task P26.SS3.SH1.T2: draw each page from the live store too and list what differs (shadow only). */
  compareLive?: boolean;
  /** Task P26.SS4.SH1.T1: draw the pages from the live connection, as the window does. */
  fromLive?: boolean;
  /** `--skip <machine>,...` with --compare-live: machines that cannot feed (suspended); named in the output. */
  skip?: string[];
  via?: string;
  /** A FleetView folder to draw with in place of the installed one (a berth's mods/fleet-view). */
  mod?: string;
  accept?: string;
  pages?: PageName[];
  choices?: string[];
  machines?: string[];
}
export function parseCheckArgs(args: string[]): Args | { error: string } {
  const o: Args = { here: false, json: false };
  const list = (v: string | undefined) =>
    String(v ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const val = () => {
      const v = args[++i];
      if (v === undefined || v.startsWith("--"))
        throw new Error(`${a} needs a value`);
      return v;
    };
    try {
      if (a === "--here") o.here = true;
      else if (a === "--json") o.json = true;
      else if (a === "--compare-live") o.compareLive = true;
      else if (a === "--from-live") o.fromLive = true;
      else if (a === "--skip") o.skip = list(val());
      else if (a === "--via") o.via = val();
      else if (a === "--mod") o.mod = val();
      else if (a === "--accept") o.accept = val();
      else if (a === "--choices") o.choices = list(val());
      else if (a === "--machines") o.machines = list(val());
      else if (a === "--pages") {
        const ps = list(val());
        const bad = ps.filter((p) => !(PAGES as readonly string[]).includes(p));
        if (bad.length)
          return {
            error: `unknown page ${bad.join(", ")} (pages: ${PAGES.join(", ")})`,
          };
        o.pages = ps as PageName[];
      } else return { error: `unknown argument ${a}` };
    } catch (e) {
      return { error: String((e as Error).message) };
    }
  }
  if (o.via && !o.here) return { error: "--via goes with --here" };
  if (o.mod && !o.here) return { error: "--mod goes with --here" };
  if (o.compareLive && !o.here)
    return { error: "--compare-live goes with --here" };
  if (o.compareLive && o.via)
    return { error: "--compare-live reads this machine's store, not --via" };
  if (o.fromLive && (!o.here || o.via || o.compareLive))
    return {
      error:
        "--from-live goes with --here, alone (not --via or --compare-live)",
    };
  return o;
}

/** The machines `--compare-live` leaves out: the fleet settings' `suspended_machines` and `--skip`. */
function skipList(o: Args, io: CheckIo): string[] {
  let set: string[] = [];
  try {
    set =
      readFleetSettings(io.fleetHome ?? getFleetHome())?.suspended_machines ??
      [];
  } catch {}
  return [...new Set([...set, ...(o.skip ?? [])])].sort();
}

/** join.json's text from the fleet home (null when this machine never joined the store). */
function readJoinText(home: string): string | null {
  try {
    return readFileSync(
      joinPath(
        { platform: process.platform as Platform },
        home,
        "live-store",
        "join.json",
      ),
      "utf8",
    );
  } catch {
    return null;
  }
}

const isFleetctl = (command: string) =>
  /^fleetctl(\.exe)?$/i.test(basename(String(command)));

/** `screen check --here`: this machine's pages (or, with --via, another fleet's data drawn here). */
async function runHere(o: Args, io: CheckIo): Promise<number> {
  const via = o.via;
  const ask = async (args: string[]) => {
    const r = await (io.fleetctl ?? runSelf)(
      via ? ["--fleet", via, ...args] : args,
      120000,
    ).catch(() => null);
    return r && r.code === 0 ? parse<unknown>(r.stdout) : null;
  };
  const here = (await ask([
    "sector",
    "here",
    "--json",
  ])) as MachineRender["here"];
  const ls = (await ask(["sector", "ls", "--json"])) as {
    machines?: Array<{ name: string; host?: string }>;
    members?: Array<{ name: string; how?: string }>;
  } | null;
  const sectors: Record<string, string> = {};
  for (const m of ls?.machines ?? [])
    if (m?.name) sectors[m.name] = m.host ?? m.name;
  // Task P10.SS1.SH1.T93: FleetView names this machine as the others do (herdr-core's name, "rog"); that name is
  // this machine's host here, so its rows read as every machine's do.
  for (const m of ls?.members ?? [])
    if (m?.name)
      sectors[m.name] ??=
        m.how === "this_machine" ? (here?.host ?? m.name) : m.name;
  // Task P26.SS3.SH1.T2: the window's WebSocket stand-in reaches the real store; the password is read here, kept
  // in memory and never printed.
  // Task P26.SS4.SH1.T1: `--from-live` draws the pages from the live connection (as the window does) instead.
  const joinText =
    o.compareLive || o.fromLive
      ? readJoinText(io.fleetHome ?? getFleetHome())
      : null;
  let joinedAs: string | null = null;
  try {
    joinedAs = joinText
      ? (JSON.parse(joinText.replace(/^\uFEFF/, "")).machine ?? null)
      : null;
  } catch {
    joinedAs = null;
  }
  const planHome =
    o.compareLive || o.fromLive
      ? ((await ask(["plan", "home", "--json"])) as {
          home?: string;
          here?: boolean;
          fleet?: string;
        } | null)
      : null;
  // The plan home as a machine's name in the store's keys: this machine's own when it is the home.
  const homeName = planHome?.here
    ? joinedAs
    : (planHome?.fleet ?? planHome?.home ?? null);
  const liveKind = o.fromLive ? "liveDraw" : "compareLive";
  const live =
    o.compareLive || o.fromLive
      ? {
          [liveKind]: {
            join: joinText,
            // The shadow check names the plan home as plan home says it; the page draw as the store's keys do.
            home: o.compareLive ? (planHome?.home ?? null) : homeName,
            password: async () => {
              const r = await (io.fleetctl ?? runSelf)(
                ["secret", "get", "livestore-window"],
                30000,
              ).catch(() => null);
              return r && r.code === 0
                ? { ok: true, value: r.stdout.replace(/\r?\n$/, "") }
                : {
                    ok: false,
                    err: "no live store password: run fleetctl livestore join",
                  };
            },
            ...(o.compareLive ? { skip: skipList(o, io) } : {}),
          },
          liveSocket: bunSocket,
        }
      : {};
  const render = await renderPages({
    ...live,
    pages: o.pages,
    choices: o.choices,
    ...(o.mod ? { modDir: o.mod } : {}),
    // With --via every fleetctl the pages start goes to that fleet.
    // With --via this machine's terminal core is not that fleet's: `hc ls` is left unanswered.
    ...(via
      ? {
          hcProgram: null,
          exec: (command: string, args: string[] = [], options = {}) =>
            runProgram(
              command,
              isFleetctl(command) ? ["--fleet", via, ...args] : args,
              options,
            ),
        }
      : {}),
  });
  if (o.compareLive) {
    const c = render.liveCompare;
    const out = {
      ok: Boolean(c && c.phase === "live" && c.differences.length === 0),
      source: c?.source ?? "none",
      phase: c?.phase ?? null,
      error: c?.error ?? null,
      keys: c?.keys ?? 0,
      compared: c?.compared ?? [],
      unshadowed: c?.unshadowed ?? [],
      skipped: skipList(o, io),
      differences: c?.differences ?? [],
    };
    if (o.json) io.out(JSON.stringify(out));
    else {
      io.out(
        `live store: ${out.phase ?? "not started"} (${out.keys} keys, source ${out.source})`,
      );
      if (out.error) io.out(out.error);
      io.out(`compared: ${out.compared.join(", ") || "nothing"}`);
      if (out.skipped.length)
        io.out(`not fed (suspended): ${out.skipped.join(", ")}`);
      if (out.unshadowed.length)
        io.out(`not drawn from live values yet: ${out.unshadowed.join(", ")}`);
      io.out(`${out.differences.length} difference(s)`);
      for (const d of out.differences)
        io.out(
          `- ${d.page} (${d.choice}): ${d.what}${d.row ? ` ${d.row}` : ` today ${d.today}, live ${d.live}`}`,
        );
    }
    return out.ok ? 0 : 1;
  }
  const { getVersion } = await import("./version.ts");
  const result: MachineRender = {
    ...render,
    here,
    sectors,
    version: getVersion(),
    ...(via ? { via } : {}),
  };
  io.out(JSON.stringify(result));
  return 0;
}

/** One machine's pages, asked of that machine (or drawn here with its data when it cannot draw them). */
async function checkMachine(
  fleet: string,
  o: Args,
  io: CheckIo,
): Promise<MachineResult> {
  const pass = [
    ...(o.pages ? ["--pages", o.pages.join(",")] : []),
    ...(o.choices ? ["--choices", o.choices.join(",")] : []),
  ];
  const run = io.fleetctl ?? runSelf;
  const limit = 15 * 60000;
  const ask = async (args: string[]) => {
    try {
      return await run(args, limit);
    } catch (e) {
      return {
        code: 1,
        stdout: "",
        stderr: String((e as Error)?.message ?? e),
      };
    }
  };
  const words = fleet === "local" ? [] : ["--fleet", fleet];
  const r = await ask([
    ...words,
    "screen",
    "check",
    "--here",
    "--json",
    ...pass,
  ]);
  let render = r.code === 0 ? parse<MachineRender>(r.stdout) : null;
  let note = "";
  const why = (x: ExecResult) =>
    (x.stderr || x.stdout).trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] ??
    `exit ${x.code}`;
  if (
    !render &&
    fleet !== "local" &&
    !/not reachable|timed out/i.test(r.stderr)
  ) {
    // That machine's fleetctl has no `screen check` yet: its data, drawn here with this machine's FleetView.
    const v = await ask([
      "screen",
      "check",
      "--here",
      "--via",
      fleet,
      "--json",
      ...pass,
    ]);
    render = v.code === 0 ? parse<MachineRender>(v.stdout) : null;
    if (render)
      note = `drawn on this machine with ${fleet}'s data (its fleetctl could not draw them: ${why(r)})`;
  }
  const machine = render
    ? canonHost(render.here?.host ?? render.here?.name ?? fleet)
    : canonHost(fleet);
  // B49: a machine whose pages took longer than the time limit is named as the slow one.
  const reason = /timed out/i.test(why(r))
    ? `too slow: its pages were not drawn within the time limit (${why(r)})`
    : why(r);
  return render
    ? { machine, fleet, ok: true, reason: "", note, render }
    : { machine, fleet, ok: false, reason, note, render: null };
}

/** The machines to check: this one and every Sector machine (not the containers reached through one). */
async function machinesToCheck(
  o: Args,
  io: CheckIo,
): Promise<Array<{ fleet: string; host?: string; reason?: string }>> {
  const r = await (io.fleetctl ?? runSelf)(
    ["sector", "ls", "--json"],
    120000,
  ).catch(() => null);
  const ls =
    r && r.code === 0
      ? parse<{
          machines?: Array<{
            name: string;
            host?: string;
            state?: string;
            why?: string;
          }>;
        }>(r.stdout)
      : null;
  const all = [
    { fleet: "local" },
    ...(ls?.machines ?? [])
      .filter((m) => m?.name)
      .map((m) => ({
        fleet: m.name,
        host: m.host,
        reason: m.state === "unreachable" ? m.why || "unreachable" : undefined,
      })),
  ];
  return o.machines ? all.filter((m) => o.machines?.includes(m.fleet)) : all;
}

const readRun = (path: string): CheckRun | null => {
  try {
    return parse<CheckRun>(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

/** `fleetctl screen check ...` */
export async function runScreenCheck(
  args: string[],
  io: CheckIo,
): Promise<number> {
  const o = parseCheckArgs(args);
  if ("error" in o) {
    io.err(`fleetctl screen check: ${o.error}`);
    io.err(SCREEN_CHECK_USAGE);
    return 2;
  }
  if (o.here) return runHere(o, io);
  const platform = io.platform ?? (process.platform as Platform);
  const p = { platform };
  const dir = joinPath(p, io.fleetHome ?? getFleetHome(), "screen-check");
  const goodPath = joinPath(p, dir, "last-good.json");
  const before = readRun(goodPath);
  const list = await machinesToCheck(o, io);
  const machines = await Promise.all(
    list.map((m) =>
      m.reason
        ? Promise.resolve<MachineResult>({
            machine: canonHost(m.host ?? m.fleet),
            fleet: m.fleet,
            ok: false,
            reason: m.reason,
            note: "",
            render: null,
          })
        : checkMachine(m.fleet, o, io),
    ),
  );
  // A machine left out of this run's choices or pages is not "vanished": compare only what was drawn both times.
  const differences = compareRun(
    machines,
    o.pages || o.choices || o.machines ? null : before,
  );
  const run: CheckRun = {
    at: (io.now?.() ?? new Date()).toISOString(),
    machines,
    differences,
    ...(o.accept ? { accepted: o.accept } : {}),
  };
  mkdirSync(dir, { recursive: true });
  refuseRealWrite(joinPath(p, dir, "last.json"), "the real fleet home");
  writeFileSync(joinPath(p, dir, "last.json"), `${JSON.stringify(run)}\n`);
  for (const m of machines)
    for (const pg of m.render?.pages ?? []) {
      const at = joinPath(p, dir, "pictures", m.machine);
      mkdirSync(at, { recursive: true });
      const choice = String(pg.choice).replace(/[^\w.-]+/g, "_");
      refuseRealWrite(
        joinPath(p, at, `${pg.page}-${choice}.svg`),
        "the real fleet home",
      );
      writeFileSync(
        joinPath(p, at, `${pg.page}-${choice}.svg`),
        pagePicture(
          `${m.machine} · ${PAGE_WORD[pg.page]} · ${choiceWord(pg.choice)}`,
          pg,
        ),
      );
    }
  const good = differences.length === 0 || Boolean(o.accept);
  if (good && !(o.pages || o.choices || o.machines)) {
    refuseRealWrite(goodPath, "the real fleet home");
    writeFileSync(goodPath, `${JSON.stringify(run)}\n`);
  }
  if (o.json)
    io.out(
      JSON.stringify({
        ok: differences.length === 0,
        accepted: o.accept ?? null,
        dir,
        differences,
        machines: machines.map(({ render, ...m }) => ({
          ...m,
          pages: render?.pages.length ?? 0,
          via: render?.via ?? null,
        })),
      }),
    );
  else {
    for (const m of machines)
      io.out(
        m.ok
          ? `checked ${m.machine} (${m.render?.pages.length ?? 0} pages${m.note ? `; ${m.note}` : ""})`
          : `not checked: ${m.machine}: ${m.reason}`,
      );
    if (!before && !(o.pages || o.choices || o.machines))
      io.out(
        "no last good check yet: nothing to compare with what was there before",
      );
    if (differences.length) {
      io.out(`${differences.length} difference(s):`);
      for (const d of differences) io.out(`- ${d.text}`);
    } else io.out("no differences");
    if (o.accept) io.out(`kept as the last good check: ${o.accept}`);
    io.out(`pictures and this run: ${dir}`);
  }
  return differences.length && !o.accept ? 1 : 0;
}
