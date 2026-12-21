// The after-landing screen check, part 2 (task P10.SS1.SH1.T60): draws the owner's FleetView pages on this
// machine, from live data, with the FleetView code the window here runs (the installed mod), once for every
// choice of the fleet selector, and reads back what each page shows: its counts, its row ids and the project
// names per fleet. The window's own path is followed: the page is put on screen (shared "mp.view"), the
// center view (workspace.js Workspace) draws it, the loads it starts run against the real fleetctl, and it is
// drawn again until nothing more arrives. Herdr's app modules are given by screen-check-host.ts.
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "./paths.ts";
import {
  allText,
  childrenOf,
  type HostOptions,
  hostShared,
  idOf,
  installedModDir,
  installHost,
  ownText,
  refusedCalls,
  tooltipOf,
  walk,
} from "./screen-check-host.ts";

// Task P10.SS1.SH1.T93: every page that shows the whole fleet, so the check can say the pages read the same on
// every machine (the team chat and the plan pages are other tasks' to check: P10.SS1.SH1.T91 and T92).
export const PAGES = [
  "decisions",
  "dashboard",
  "tasks",
  "machines",
  "map",
  "spacedocks",
  "shipslog",
  "topology",
  "bugs",
  "assimilations",
  "spend",
] as const;
export type PageName = (typeof PAGES)[number];
const VIEW_KIND: Record<PageName, string> = {
  decisions: "decisions",
  dashboard: "dashboard",
  tasks: "tasks-page",
  machines: "machines",
  map: "map",
  spacedocks: "projects-page",
  shipslog: "shipslog",
  topology: "topology",
  bugs: "bugs",
  assimilations: "assimilations",
  spend: "spend",
};

/** What one page showed for one fleet choice. Fleet names are this machine's ("local" is this machine). */
export interface PageRecord {
  page: PageName;
  /** The fleet selector's value: "all", "local" or another fleet's name. */
  choice: string;
  /** Named numbers the page shows (and, for Decisions, the sidebar badge beside it). */
  counts: Record<string, number>;
  /** One id per row the page lists, "<fleet>|<project>|<item>". */
  rows: string[];
  /** The projects the page names, per fleet. */
  projects: Record<string, string[]>;
  /** What the page said went wrong, if it said so. */
  problems: string[];
  /** The page's text, in order (for the picture of the page and for reading a difference). */
  text: string[];
  /** Decisions: rows listed but not waiting (answered or deferred), so a row that left has its reason. */
  closed?: string[];
  /** Tasks: each task row's state, so a Decisions row that left can be matched to its task's new state. */
  status?: Record<string, string>;
  ms: number;
}

export interface RenderResult {
  modDir: string;
  choices: Array<{
    value: string;
    label: string;
    reachable: boolean;
    reason: string;
  }>;
  pages: PageRecord[];
  /** Calls the pages tried that change things or are not fleetctl reads: refused, never made. */
  refused: string[];
  /**
   * When this machine began and finished drawing (ms since 1970, its own clock; task P10.SS1.SH1.T110). Every
   * read the pages showed was made between the two, so a live total two machines read apart may differ by what
   * can be spent in that time, no more.
   */
  startedAt?: number;
  endedAt?: number;
  /** Task P26.SS3.SH1.T2: the comparison with the live store's values (only with compareLive). */
  liveCompare?: LiveComparison;
  /** Task P26.SS4.SH1.T1: what the live connection held when the pages were drawn from it (only with liveDraw). */
  liveDraw?: LiveDraw;
}

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
type Mod = any;

/** The window's context object for one view: spawned work is awaited by the check, timers of more than 2 s and
 * repeating timers are left (the check draws each page until its loads are done, not for ever). */
export function headlessCx() {
  const pending = new Set<Promise<unknown>>();
  // Work started while the view was set up that never ends (the fleet home's folder watch): not waited for.
  const background = new Set<Promise<unknown>>();
  let dirty = false;
  const track = (p: Promise<unknown>) => {
    const q = p.catch(() => {}).finally(() => pending.delete(q));
    pending.add(q);
    return q;
  };
  const cx: Record<string, unknown> = {
    notify: () => {
      dirty = true;
    },
    spawn: (fn: (cx: unknown) => unknown) => {
      const p = Promise.resolve().then(() => fn(cx));
      track(p);
      return { cancel: () => {}, detach: () => {} };
    },
    stop_propagation: () => {},
    focus_handle: () => ({ is_focused: () => false, focus: () => {} }),
    bind_keys: () => {},
    write_to_clipboard: () => {},
    sleep: (ms: number) =>
      new Promise((r) => setTimeout(r, Math.min(Number(ms) || 0, 2000))),
    timer: {
      after: (ms: number, fn: (cx: unknown) => unknown) => {
        if (Number(ms) <= 2000)
          track(
            new Promise((r) => setTimeout(r, Number(ms) || 0)).then(() =>
              fn(cx),
            ),
          );
        return { cancel: () => {} };
      },
      every: () => ({ cancel: () => {} }),
    },
  };
  return {
    cx,
    /** Waits until every spawned piece of work has finished, or the time is up. */
    async settle(limitMs: number): Promise<boolean> {
      const end = Date.now() + limitMs;
      const open = () => [...pending].filter((p) => !background.has(p));
      while (open().length && Date.now() < end) {
        await Promise.race([
          Promise.all(open()),
          new Promise((r) => setTimeout(r, Math.max(1, end - Date.now()))),
        ]);
      }
      return open().length === 0;
    },
    /** Everything running now is background work: never waited for. */
    markBackground() {
      for (const p of pending) background.add(p);
    },
    takeDirty() {
      const d = dirty;
      dirty = false;
      return d;
    },
  };
}

export interface FleetViewMods {
  ws: Mod;
  sb: Mod;
  sel: Mod;
  dec: Mod;
  dash: Mod;
  tasks: Mod;
  lib: Mod;
  /** shipslog.js; null when the FleetView folder has none (the Ship's Log is then read by its text alone). */
  log?: Mod;
}

/** Loads the FleetView code from `modDir` (default: the mod installed for the window on this machine). */
export async function loadFleetView(
  o: HostOptions & { modDir?: string } = {},
): Promise<{ modDir: string; m: FleetViewMods }> {
  installHost(o);
  const platform = o.platform ?? (process.platform as Platform);
  const modDir = o.modDir ?? installedModDir({ platform, appHome: o.appHome });
  const url = (f: string) =>
    pathToFileURL(joinPath({ platform }, modDir, f)).href;
  const [ws, sb, sel, dec, dash, tasks, lib] = await Promise.all(
    [
      "workspace.js",
      "sidebar.js",
      "fleetsel.js",
      "decisions.js",
      "dashboard.js",
      "tasksview.js",
      "lib.js",
    ].map((f) => import(url(f))),
  );
  const log = await import(url("shipslog.js")).catch(() => null);
  return { modDir, m: { ws, sb, sel, dec, dash, tasks, lib, log } };
}

const num = (s: string | undefined) =>
  s === undefined ? Number.NaN : Number(s);
const add = (o: Record<string, string[]>, fleet: unknown, name: unknown) => {
  const f = String(fleet ?? "local") || "local";
  const n = String(name ?? "").trim();
  if (!n) return;
  o[f] ??= [];
  if (!o[f].includes(n)) o[f].push(n);
};
const sortProjects = (o: Record<string, string[]>) =>
  Object.fromEntries(
    Object.entries(o)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, [...v].sort()]),
  );
const fleetOf = (lib: Mod, f: unknown) =>
  lib.isLocalFleet?.(f) || f == null || f === "" ? "local" : String(f);

/** The activity bar's Decisions cell: its badge and the number its tooltip names. */
function sidebarBadge(m: FleetViewMods): { badge: number; tooltip: number } {
  const view = Object.create(m.sb.Sidebar.prototype);
  const bar = m.sb.Sidebar.prototype.activityBar.call(view, hostTheme(m), {
    kind: "decisions",
  });
  const cell = walk(bar).find((e) => idOf(e) === "mp-act-decisions");
  const tip = tooltipOf(cell);
  const badge = walk(cell)
    .map(ownText)
    .find((s) => /^\d+$/.test(s));
  return {
    badge: Number(badge ?? 0),
    tooltip: Number(/: (\d+) waiting on you/.exec(tip)?.[1] ?? 0),
  };
}
const hostTheme = (m: FleetViewMods) => m.lib.theme?.() ?? {};

function decisionsRecord(m: FleetViewMods, tree: unknown, rec: PageRecord) {
  const all = walk(tree);
  const decide = (e: unknown) => /^mp-dec-(b|pd)-/.test(idOf(e));
  const rowEls = all.filter(
    (e) =>
      /^mp-dec-p-/.test(idOf(e)) ||
      childrenOf(e).some((k) => childrenOf(k).some(decide)),
  );
  const drawn = rowEls.filter(
    (r) => !walk(r).some((x) => ownText(x).startsWith("Deferred until")),
  ).length;
  const w = m.dec.decisionsWaiting();
  const header = String(m.dec.decisionsHeader?.() ?? "");
  const s = sidebarBadge(m);
  rec.counts = {
    waiting: Number(w.n),
    pageRows: drawn,
    header: /^(\d+) waiting on you$/.exec(header)
      ? num(/^(\d+)/.exec(header)?.[1])
      : 0,
    sidebarBadge: s.badge,
    sidebarTooltip: s.tooltip,
  };
  const projects: Record<string, string[]> = {};
  const closed: string[] = [];
  rec.closed = closed;
  for (const g of w.groups ?? []) {
    const fleet = fleetOf(m.lib, g.fleet);
    add(projects, fleet, g.project);
    const at = `${fleet}|${g.project}|`;
    for (const d of g.items ?? [])
      if (!d.answer && d.state !== "deferred") rec.rows.push(`${at}${d.key}`);
      else closed.push(`${at}${d.key}`);
    for (const it of g.plan ?? []) rec.rows.push(`${at}${it.x?.id}`);
    for (const it of g.review ?? []) rec.rows.push(`${at}${it.x?.id}`);
  }
  rec.projects = sortProjects(projects);
}

function dashboardRecord(m: FleetViewMods, _tree: unknown, rec: PageRecord) {
  const G = m.dash.dashboardRows();
  rec.counts = {
    needsYou: G.needs.filter((r: Mod) => !r.waiting).length,
    working: G.working.length,
    ready: G.ready.length,
    done7Days: G.done.length,
    decisionsTile: Number(m.dec.decisionsWaiting().n),
  };
  const projects: Record<string, string[]> = {};
  for (const [k, list] of Object.entries(G) as Array<[string, Mod[]]>)
    for (const r of list ?? []) {
      const fleet = fleetOf(m.lib, r.p?.fleet);
      const name = r.p?.name ?? "";
      add(projects, fleet, name);
      rec.rows.push(
        `${fleet}|${name}|${k}:${r.taskId ?? r.key ?? r.name ?? ""}`,
      );
    }
  rec.projects = sortProjects(projects);
}

function tasksRecord(m: FleetViewMods, _tree: unknown, rec: PageRecord) {
  const S = m.tasks.tasksPage();
  const repos: Mod[] = S.repos ?? [];
  rec.counts = {
    repos: repos.length,
    tasks: (S.tasks ?? []).length,
    agents: (S.agents ?? []).length,
    reposUnread: repos.filter((r) => r.error).length,
  };
  if (S.error) rec.problems.push(String(S.error));
  for (const r of repos) if (r.error) rec.problems.push(String(r.error));
  const projects: Record<string, string[]> = {};
  const status: Record<string, string> = {};
  rec.status = status;
  for (const r of repos) {
    // A repo is one project now, named plainly; `holder` is the machine whose copy it is (task P10.SS1.SH1.T92).
    const fleet = fleetOf(m.lib, r.holder ?? r.machine);
    add(projects, fleet, r.name);
    for (const t of r.tasks ?? [])
      if (t && (t.level == null || t.level === "task")) {
        const id = `${fleet}|${r.name}|${t.id}`;
        rec.rows.push(id);
        status[id] = String(t.status ?? "");
      }
  }
  rec.projects = sortProjects(projects);
}

function machinesRecord(_m: FleetViewMods, tree: unknown, rec: PageRecord) {
  const text = allText(tree);
  const head = text.find((s) => /^\d+ machines? · \d+ online/.test(s)) ?? "";
  // "online" is left out: it comes from Herdr's live machine stats, which only the running app has.
  rec.counts = { machines: num(/^(\d+) machines?/.exec(head)?.[1]) };
  // Each machine's cell in the heat grid carries a tooltip that starts with its name.
  const names = new Set<string>();
  for (const e of walk(tree)) {
    const tip = tooltipOf(e);
    const name = /^([^·]+?) · (CPU|Offline|Checking)/.exec(tip)?.[1];
    if (name) names.add(name.trim());
  }
  rec.rows = [...names].sort().map((n) => `machine|${n}|`);
  rec.projects = {};
}

// The other pages are compared by what they say (their text, read the same on every machine) and by how many
// lines they draw; they keep no rows of their own.
function textRecord(_m: FleetViewMods, _tree: unknown, rec: PageRecord) {
  rec.counts = { lines: rec.text.length };
  rec.rows = rec.text.map((t) => `text|${maskClock(t)}`);
}

/** A line with its clock times and ages masked, so two machines drawing a moment apart read the same. */
export function maskClock(line: string): string {
  return String(line)
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?Z?/g, "<time>")
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, "<time>")
    .replace(
      /\b\d+\s?(s|sec|secs|seconds?|m|min|mins|minutes?|h|hrs?|hours?|d|days?)\b( ago)?/gi,
      "<age>",
    )
    .replace(/\b(just now|moments? ago)\b/gi, "<age>");
}

// ------------------------------------------------------------ the Ship's Log (task P10.SS1.SH1.T112)
// The Ship's Log grows while the check runs: on 16 Dec two lines written on the Mac during the run were on the
// Mac's page and not yet on the PC's and the ROG's, and the per-spacedock counts in its tree moved with them. So
// the page keeps one row per log line it holds, "<fleet>|<spacedock>|<written at> <from> <kind> <to>: <text>",
// with the line's own time (written in the log, the same on every machine), and the comparison treats a row
// written after the run began as in flight (screen-check.ts logInFlight). The rest of the page is compared by its
// text, less what the lines and their counts make: the lines' own text, the bare counts and "<n> lines".
/** When a Ship's Log row was written (ms since 1970), or null for a row that is not a log line. */
export function logStamp(row: string): number | null {
  const item = row.split("|")[2] ?? "";
  const m = /^log@(\S+) /.exec(item);
  if (!m) return null;
  const t = Date.parse(m[1] as string);
  return Number.isFinite(t) ? t : null;
}
// A log line's words, cut at LOG_TEXT characters: its time, sender and kind already tell it apart, and the Mac
// fleet's log alone holds about 6,000 lines.
const LOG_TEXT = 100;
const clip = (t: string) =>
  t.length > LOG_TEXT ? `${t.slice(0, LOG_TEXT - 3)}...` : t;
function shipslogRecord(m: FleetViewMods, tree: unknown, rec: PageRecord) {
  const S = m.log?.shipslogState?.();
  if (!S?.log || typeof m.log?.conversation !== "function") {
    textRecord(m, tree, rec);
    return;
  }
  const entries: Mod[] = m.log.conversation(S.log, S.selected) ?? [];
  // What the drawn lines say (each line's element is mp-sl-l-<i>), taken out of the page's text below.
  const lineText = new Map<string, number>();
  for (const e of walk(tree))
    if (/^mp-sl-l-\d+$/.test(idOf(e)))
      for (const t of allText(e)) lineText.set(t, (lineText.get(t) ?? 0) + 1);
  const rest: string[] = [];
  for (const t of rec.text) {
    const n = lineText.get(t) ?? 0;
    if (n > 0) {
      lineText.set(t, n - 1);
      continue;
    }
    if (/^\d+$/.test(t) || /^\d+ lines?, newest first$/.test(t)) continue;
    rest.push(t);
  }
  rec.rows = rest.map((t) => `text|${maskClock(t)}`);
  for (const e of entries) {
    const fleet = fleetOf(m.lib, e?.fleet);
    const words = `${e?.from ?? ""} ${e?.kind ?? ""} ${e?.to ?? ""}${e?.state ? ` (${e.state})` : ""}`;
    rec.rows.push(
      `${fleet}|${e?.spacedock ?? ""}|log@${e?.ts ?? ""} ${words}: ${clip(String(e?.text ?? "").replace(/\s+/g, " "))}`,
    );
  }
  rec.counts = { logLines: entries.length };
}

const RECORDERS: Record<
  PageName,
  (m: FleetViewMods, tree: unknown, rec: PageRecord) => void
> = {
  decisions: decisionsRecord,
  dashboard: dashboardRecord,
  tasks: tasksRecord,
  machines: machinesRecord,
  map: textRecord,
  spacedocks: textRecord,
  shipslog: shipslogRecord,
  topology: textRecord,
  bugs: textRecord,
  assimilations: textRecord,
  spend: textRecord,
};

/** Draws one page for the current fleet choice until it stops changing; returns the drawn tree. */
async function drawPage(
  m: FleetViewMods,
  page: PageName,
  ws: Mod,
  h: ReturnType<typeof headlessCx>,
  limitMs: number,
) {
  hostShared.set("mp.view", { kind: VIEW_KIND[page], at: Date.now() });
  const end = Date.now() + limitMs;
  let tree: unknown = null;
  let last = "";
  // Drawn, then every load the draw started is waited for, then drawn again: the page has arrived when a draw
  // shows what the one before it showed and started nothing new.
  for (let round = 0; round < 40 && Date.now() < end; round++) {
    tree = ws.render(h.cx);
    const idle = await h.settle(Math.max(1, end - Date.now()));
    const sig = JSON.stringify(allText(tree));
    const moved = h.takeDirty();
    if (sig === last && !moved && idle) break;
    last = sig;
  }
  return tree;
}

export interface RenderOptions extends HostOptions {
  modDir?: string;
  pages?: readonly PageName[];
  /** The fleet choices to draw; default every choice the selector offers. */
  choices?: string[];
  /** Time each page may take to arrive, ms. */
  pageLimitMs?: number;
  /**
   * Task P26.SS3.SH1.T2: also draw each page from the live store's values and list what differs. `liveSocket` (the
   * host's WebSocket stand-in) must be given; `join` is join.json's text, `password` the window user's password.
   */
  compareLive?: {
    join: string | null;
    password: () => Promise<{ ok: boolean; value?: string; err?: string }>;
    /** The plan home's name (`fleetctl plan home --json`): the machine whose copy of a shared plan a page shows. */
    home?: string | null;
    /** Machines left out of the comparison (they cannot feed): their rows, counts and choice. */
    skip?: string[];
    /** How long to wait for the store's first full read, ms. */
    waitMs?: number;
  };
  /**
   * Task P26.SS4.SH1.T1: draw the Decisions page and the Dashboard from the live connection (as the window does), not from
   * today's reads. Needs `liveSocket`. Same fields as `compareLive`.
   */
  liveDraw?: {
    join: string | null;
    password: () => Promise<{ ok: boolean; value?: string; err?: string }>;
    home?: string | null;
    waitMs?: number;
    /** Task P10.SS1.SH1.T222: the text of live/last.json, seeded before the connection starts, as the window does (D10). */
    last?: string | null;
  };
}

/** What drawing from the live connection saw (task P26.SS4.SH1.T1). */
export interface LiveDraw {
  /** The connection's phase when the pages were drawn ("live" when the store answered). */
  phase: string | null;
  error: string | null;
  /** Values held in memory when the first page was drawn. */
  keys: number;
  /** How long the connection took to hold every value, ms (the window has it open before a click). */
  connectMs: number;
}

/**
 * Task P26.SS4.SH1.T1: open the live connection into the FleetView mod's own values (lib.js liveValues), so its Decisions
 * page and Dashboard draw from memory as the window's do, then wait for the store's first full read.
 */
async function startLiveDraw(
  m: FleetViewMods,
  modDir: string,
  o: NonNullable<RenderOptions["liveDraw"]>,
  socket: (url: string) => Promise<unknown>,
) {
  const url = (f: string) =>
    pathToFileURL(
      joinPath({ platform: process.platform as Platform }, modDir, f),
    ).href;
  const store = await import(url("livestore.js"));
  const join = store.parseJoin(o.join);
  const t0 = Date.now();
  const state: { phase: string | null; error: string | null } = {
    phase: null,
    error: null,
  };
  let client: Mod = null;
  if (join) {
    m.lib.setLiveWho({ here: join.machine, home: o.home ?? null });
    if (o.last) m.lib.seedLiveValues(o.last);
    client = store.createLiveClient({
      join,
      connect: socket,
      password: o.password,
      values: m.lib.liveValues(),
      sleep: (ms: number) =>
        new Promise((r) => setTimeout(r, Math.min(ms, 2000))),
      now: Date.now,
      onState: (s: { phase: string; error: string | null }) => {
        state.phase = s.phase;
        state.error = s.error;
        m.lib.setLiveState(s);
      },
    });
    client.run();
    const end = Date.now() + (o.waitMs ?? 20000);
    while (
      state.phase !== "live" &&
      !(o.last && state.phase === "down") &&
      Date.now() < end
    )
      await new Promise((r) => setTimeout(r, 50));
  } else {
    state.phase = "off";
    m.lib.setLiveState({ phase: "off", error: null });
  }
  return {
    state,
    here: join?.machine as string | undefined,
    connectMs: Date.now() - t0,
    stop: () => {
      client?.stop?.();
      m.lib.setLiveState({ phase: null, error: null });
      m.lib.setLiveWho({ here: null, home: null });
    },
  };
}

/** One difference between today's read of a page and its live values. */
export interface LiveDifference {
  page: string;
  choice: string;
  what: string;
  row?: string;
  today?: number;
  live?: number;
}

/** What the live comparison found. */
export interface LiveComparison {
  /** "live" when the store answered; "none" when it did not (then nothing was compared). */
  source: "live" | "last" | "none";
  phase: string | null;
  error: string | null;
  keys: number;
  /** Pages drawn from live values and compared. */
  compared: string[];
  /** Pages this layer cannot draw from live values yet: named, not counted as equal. */
  unshadowed: string[];
  differences: LiveDifference[];
}

async function startCompare(
  m: FleetViewMods,
  modDir: string,
  o: NonNullable<RenderOptions["compareLive"]>,
  socket: (url: string) => Promise<unknown>,
) {
  const url = (f: string) =>
    pathToFileURL(
      joinPath({ platform: process.platform as Platform }, modDir, f),
    ).href;
  const store = await import(url("livestore.js"));
  const read = await import(url("livestore-read.js"));
  const values = new store.LiveValues();
  const state: { phase: string | null; error: string | null } = {
    phase: null,
    error: null,
  };
  const join = store.parseJoin(o.join);
  let client: Mod = null;
  if (join) {
    client = store.createLiveClient({
      join,
      connect: socket,
      password: o.password,
      values,
      sleep: (ms: number) =>
        new Promise((r) => setTimeout(r, Math.min(ms, 2000))),
      now: Date.now,
      onState: (s: { phase: string; error: string | null }) => {
        state.phase = s.phase;
        state.error = s.error;
      },
    });
    client.run();
    const end = Date.now() + (o.waitMs ?? 20000);
    while (state.phase !== "live" && Date.now() < end)
      await new Promise((r) => setTimeout(r, 100));
  } else state.phase = "off";
  return {
    values,
    state,
    read,
    here: join?.machine as string | undefined,
    stop: () => client?.stop?.(),
  };
}

/** Draws every page for every fleet choice on this machine. */
export async function renderPages(
  o: RenderOptions = {},
): Promise<RenderResult> {
  const startedAt = Date.now();
  const { modDir, m } = await loadFleetView(o);
  // Task P10.SS1.SH1.T222: the harness has no join.json read to wait for (the window's start does that).
  m.lib.setLivePending?.(false);
  // Task P26.SS4.SH1.T1: with liveDraw the connection is open before any page is drawn, as the window's is before a click.
  // Task P26.SS4.SH1.T2: and before the workspace starts, or its first load reads every machine the old way.
  const drawn =
    o.liveDraw && o.liveSocket
      ? await startLiveDraw(m, modDir, o.liveDraw, o.liveSocket)
      : null;
  const h = headlessCx();
  const ws = new m.ws.Workspace();
  ws.contentW = () => 1400;
  try {
    ws.init(h.cx);
  } catch {}
  await h.settle(3000);
  h.markBackground();
  const listed = drawn
    ? drawn.state.phase === "live"
      ? m.sel.useLiveChoices(m.lib.liveFleetListingNow(), drawn.here)
      : await m.sel.loadFleetChoices(true)
    : await m.sel.loadFleetChoices(true);
  const choices = (listed as Mod[]).map((c) => ({
    value: String(c.value),
    label: String(c.label),
    reachable: Boolean(c.reachable),
    reason: String(c.reason ?? ""),
  }));
  const wanted =
    o.choices ?? choices.filter((c) => c.reachable).map((c) => c.value);
  const pages: PageRecord[] = [];
  const cmp =
    o.compareLive && o.liveSocket
      ? await startCompare(m, modDir, o.compareLive, o.liveSocket)
      : null;
  const differences: LiveDifference[] = [];
  const compared = new Set<string>();
  const unshadowed = new Set<string>();
  for (const choice of wanted) {
    m.sel.setSelectedFleet(choice);
    for (const page of o.pages ?? PAGES) {
      const t0 = Date.now();
      const rec: PageRecord = {
        page,
        choice,
        counts: {},
        rows: [],
        projects: {},
        problems: [],
        text: [],
        ms: 0,
      };
      try {
        if (page === "tasks") await m.tasks.refreshTasksPage();
        const tree = await drawPage(m, page, ws, h, o.pageLimitMs ?? 120000);
        rec.text = allText(tree);
        RECORDERS[page](m, tree, rec);
        rec.rows.sort();
        if (cmp) {
          // Shadow: the page above was drawn from today's reads; draw it again from the live values and compare.
          const seen = cmp.read.readStore({
            live: cmp.values,
            connected: cmp.state.phase === "live",
          });
          const all = cmp.read.shadowPage(
            page,
            seen.values,
            cmp.here,
            o.compareLive?.home ?? null,
            choice,
          );
          if (!all) unshadowed.add(page);
          else {
            compared.add(page);
            // A machine named by --skip cannot feed (suspended): its choice, its machine rows and the count they
            // make are left out of today's side too, and the output names it.
            const skip = o.compareLive?.skip ?? [];
            const gone = (r: string) => skip.some((s) => r === `machine|${s}|`);
            const dropped = rec.rows.filter(gone).length;
            const today = {
              counts: { ...rec.counts },
              rows: rec.rows.filter((r) => !gone(r)),
            };
            if (page === "machines" && "machines" in today.counts)
              today.counts.machines = (today.counts.machines ?? 0) - dropped;
            if (!skip.includes(choice))
              differences.push(...cmp.read.diffPage(page, choice, today, all));
          }
        }
        const problem = m.lib.fleetctlProblemText?.();
        if (problem) rec.problems.push(String(problem));
      } catch (e) {
        rec.problems.push(
          `the page could not be drawn: ${String((e as Error)?.message ?? e)}`,
        );
      }
      rec.ms = Date.now() - t0;
      pages.push(rec);
    }
  }
  m.sel.setSelectedFleet("all");
  let liveCompare: LiveComparison | undefined;
  if (cmp) {
    const seen = cmp.read.readStore({
      live: cmp.values,
      connected: cmp.state.phase === "live",
    });
    liveCompare = {
      source: seen.source,
      phase: cmp.state.phase,
      error: cmp.state.error,
      keys: cmp.values.size(),
      compared: [...compared].sort(),
      unshadowed: [...unshadowed].sort(),
      differences,
    };
    cmp.stop();
  }
  let liveDraw: LiveDraw | undefined;
  if (drawn) {
    liveDraw = {
      phase: drawn.state.phase,
      error: drawn.state.error,
      keys: m.lib.liveValues().size(),
      connectMs: drawn.connectMs,
    };
    drawn.stop();
  }
  return {
    modDir,
    choices,
    pages,
    ...(liveCompare ? { liveCompare } : {}),
    ...(liveDraw ? { liveDraw } : {}),
    refused: [...new Set(refusedCalls)].sort(),
    startedAt,
    endedAt: Date.now(),
  };
}
