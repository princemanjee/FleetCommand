// Ship's Log: one screen of the conversation between agents, by rank, where the owner reads it and answers.
// By default it shows the whole fleet's log — every spacedock across every reachable fleet — with a fleet
// selector and spacedock picker at the top so the owner can narrow to one fleet or one spacedock at any time.
// The heading says "Everything in the fleet" only when all fleets and all spacedocks are shown without errors;
// otherwise it names the exact fleet, spacedock, or agent in view (bug B10).
// The left column is the rank tree of the agents that have spoken (Fleet Admiral > spacedocks when showing
// more than one > First Mate > Captain > Commander > Fighter; a rank with nobody in it is left out). The right
// side is the conversation of the selected scope or agent, newest first (P1.SS2.SH1.T11), with the reply field
// above them. Replies go to `fleetctl [--fleet <machine>] shipslog send <to> <text> --root <path>`.
import { T } from "./tokens.js";
import { runRefresh, busy } from "./pagerefresh.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle, Popover } from "gpui-base";
import { setShared, shared } from "herdr";
import {
  needsYouNow,
  demo, arr, fleetctlFor, isLocalFleet, listProjects, liveAgent, toast, agentAvatar, iconEl, iconButton, card, clear,
  OK, WARN, INFO, BAD, scrollY, popFocus, restoreFocus, samePath, liveHandle,
 fleetLabel, fleetReturns, liveJoined, livePageReady, liveShipsLogNow, liveNews } from "./lib.js";
import { drawRead, drawn, revOf } from "./drawpace.js";
import { returnLines } from "./fleetroster.js";
import { selectedFleet, targetFleets, loadFleetChoices, fleetChoicesNow, fleetBar, ALL as ALL_FLEETS } from "./fleetsel.js";
import { relTime, emptyLine, skeleton } from "./ide.js";
import { needsYouItems } from "./counts.js";
import { keepInput, sentOk, sentSuperseded } from "./ownerkeep.js";
import { bindDraft, clearDraft } from "./drafts.js";
import { splitAttachments } from "./attachments.js";

// ------------------------------------------------------------ pure logic (tested without the UI)

const OWNER = "admiral";
const FIRST_MATE = "first-mate";
const SHOW = 200;
const REFRESH_MS = 12000;

export const normFleet = (fleet) => (isLocalFleet(fleet) ? "local" : String(fleet));
export const fleetLabelOf = (fleet, choices = []) => {
  const f = normFleet(fleet);
  const hit = arr(choices).find((c) => c?.value === f);
  return hit?.label ?? fleetLabel(f);
};
export const sourceKeyOf = (sd) => `${normFleet(sd?.fleet)}:${String(sd?.path || sd?.name || "")}`;
export const spacedockTitle = (sd) => {
  const name = String(sd?.name ?? sd?.spacedock ?? "");
  const fleet = sd?.fleetLabel ?? fleetLabelOf(sd?.fleet);
  return name && fleet ? `${name} · ${fleet}` : name || fleet;
};
const entryKey = (e) => `${e?.sourceKey ?? ""}:${e?.id ?? ""}`;
const sameSource = (a, b) => (!a?.sourceKey && !b?.sourceKey) || a?.sourceKey === b?.sourceKey;
const nodeOf = (log, id) => arr(log?.nodes).find((n) => n.id === id) ?? null;

// "all" and "team" are who a line to the whole team is addressed to, not agents of the chain (task P30.SS2.SH6.T2);
// the line stays in the log. A First Mate that stood there for those lines alone goes with them.
const EVERYONE = new Set(["all", "team"]);
function chainNodes(nodes) {
  const all = arr(nodes);
  const list = all.filter((n) => !EVERYONE.has(n.id));
  if (list.length === all.length) return list;
  return list.filter((n) => n.id !== FIRST_MATE || n.count || list.some((k) => k.parent === n.id));
}

// Combine one or more spacedocks' logs (`[{ sd, log }]`) into a single log document.
// One spacedock keeps its flat rank tree; multiple spacedocks group each active spacedock under the Fleet
// Admiral so identically named tasks across spacedocks or machines stay distinct and replies route accurately.
export function mergeLogs(sources) {
  const list = arr(sources).filter((s) => s?.sd).map((s) => ({ ...s, log: { ...s.log, nodes: chainNodes(s.log?.nodes) } }));
  if (list.length === 0) {
    return {
      nodes: [{ id: OWNER, rank: "fleet-admiral", label: "Fleet Admiral", parent: null, count: 0 }],
      entries: [],
      multi: false,
      sources: [],
    };
  }
  const tagEntry = (e, sd, key, fleet, fleetLabel) => ({
    ...e,
    sourceKey: key,
    spacedock: sd.name,
    fleet,
    fleetLabel,
    sd,
  });
  if (list.length === 1) {
    const { sd, log } = list[0];
    const fleet = normFleet(sd.fleet);
    const fleetLabel = sd.fleetLabel ?? fleetLabelOf(fleet);
    const key = sourceKeyOf(sd);
    const entries = arr(log?.entries)
      .map((e) => tagEntry(e, sd, key, fleet, fleetLabel))
      .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
    const rawNodes = arr(log?.nodes);
    const nodes = rawNodes.length
      ? rawNodes.map((n) => (n.id === OWNER ? { ...n } : { ...n, sourceKey: key, sd, spacedock: sd.name, fleet, fleetLabel }))
      : [{ id: OWNER, rank: "fleet-admiral", label: "Fleet Admiral", parent: null, count: entries.length }];
    return { nodes, entries, multi: false, sources: list };
  }
  const entries = [];
  const groups = [];
  for (const src of list) {
    const { sd, log } = src;
    const fleet = normFleet(sd.fleet);
    const fleetLabel = sd.fleetLabel ?? fleetLabelOf(fleet);
    const key = sourceKeyOf(sd);
    const mine = arr(log?.entries)
      .map((e) => tagEntry(e, sd, key, fleet, fleetLabel))
      .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
    entries.push(...mine);
    if (mine.length > 0) {
      groups.push({ sd, log, fleet, fleetLabel, key, entries: mine, last: mine.at(-1)?.ts ?? "" });
    }
  }
  entries.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  groups.sort((a, b) => String(b.last).localeCompare(String(a.last)) || a.sd.name.localeCompare(b.sd.name) || a.fleet.localeCompare(b.fleet));
  const nodes = [
    { id: OWNER, rank: "fleet-admiral", label: "Fleet Admiral", parent: null, count: entries.length, last: entries.at(-1)?.ts ?? null },
  ];
  for (const g of groups) {
    const sdNodeId = `sd:${g.key}`;
    nodes.push({
      id: sdNodeId,
      rank: "spacedock",
      label: g.fleetLabel,
      parent: OWNER,
      count: g.entries.length,
      last: g.last || null,
      sourceKey: g.key,
      sd: g.sd,
      spacedock: g.sd.name,
      fleet: g.fleet,
      fleetLabel: g.fleetLabel,
    });
    for (const n of arr(g.log?.nodes)) {
      if (n.id === OWNER) continue;
      const parent = !n.parent || n.parent === OWNER ? sdNodeId : `ag:${g.key}:${n.parent}`;
      nodes.push({
        ...n,
        id: `ag:${g.key}:${n.id}`,
        agentId: n.id,
        parent,
        sourceKey: g.key,
        sd: g.sd,
        spacedock: g.sd.name,
        fleet: g.fleet,
        fleetLabel: g.fleetLabel,
      });
    }
  }
  return { nodes, entries, multi: true, sources: list };
}

// The tree as rows, depth first: a node under its parent, its children in the order the engine gave (by rank).
export function treeRows(nodes) {
  const list = arr(nodes);
  const kids = new Map();
  for (const n of list) {
    const k = n.parent ?? null;
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(n);
  }
  const rows = [];
  const walk = function walk(parent, depth) {
    for (const n of kids.get(parent) ?? []) {
      const row = { id: n.id, rank: n.rank, label: n.label, depth, count: n.count ?? 0, last: n.last ?? null };
      if (n.agentId !== undefined) row.agentId = n.agentId;
      if (n.sourceKey !== undefined) row.sourceKey = n.sourceKey;
      if (n.sd !== undefined) row.sd = n.sd;
      if (n.spacedock !== undefined) row.spacedock = n.spacedock;
      if (n.fleet !== undefined) row.fleet = n.fleet;
      if (n.fleetLabel !== undefined) row.fleetLabel = n.fleetLabel;
      rows.push(row);
      walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

// In a multi-spacedock tree, a spacedock's children show only while that spacedock is expanded.
export function visibleTreeRows(nodes, expanded) {
  const rows = treeRows(nodes);
  if (!rows.some((r) => r.rank === "spacedock")) return rows;
  const open = expanded instanceof Set ? expanded : new Set();
  const out = [];
  let showKids = false;
  for (const r of rows) {
    if (r.depth === 0) { out.push(r); showKids = true; }
    else if (r.rank === "spacedock") { out.push(r); showKids = open.has(r.id); }
    else if (showKids) out.push(r);
  }
  return out;
}

// The lines of one agent's (or spacedock's) conversation; the Fleet Admiral row is every line in scope.
export function conversation(log, id) {
  const entries = arr(log?.entries);
  if (id === OWNER) return entries;
  const n = nodeOf(log, id);
  if (n?.rank === "spacedock" && n.sourceKey) return entries.filter((e) => e.sourceKey === n.sourceKey);
  if (n?.agentId && n.sourceKey) return entries.filter((e) => e.sourceKey === n.sourceKey && (e.from === n.agentId || e.to === n.agentId));
  return entries.filter((e) => e.from === id || e.to === id);
}

// The log with the machines' returns (fleetroster.js returnLines) in their place by time, counted with the fleet's lines.
export function withReturns(log, lines) {
  if (!lines.length) return log;
  const entries = [...log.entries, ...lines].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  return { ...log, entries, nodes: log.nodes.map((n) => (n.id === OWNER ? { ...n, count: entries.length, last: entries.at(-1).ts } : n)) };
}

// Who a reply goes to: the selected agent, or on the Fleet Admiral / spacedock row whoever last wrote to
// the owner in that scope (the First Mate when nobody has).
export function replyTarget(log, selected) {
  return replyDestination(log, selected).to;
}

// Both the recipient and the spacedock (with fleet + path) a reply must be sent to.
export function replyDestination(log, selected, fallbackSd = null) {
  const entries = arr(log?.entries);
  const n = nodeOf(log, selected);
  if (n?.agentId) return { to: n.agentId, sd: n.sd ?? fallbackSd };
  if (n?.rank === "spacedock" && n.sourceKey) {
    const last = [...entries].reverse().find((e) => e.kind !== "supervisor" && e.sourceKey === n.sourceKey && e.to === OWNER && e.from !== OWNER);
    return { to: last?.from ?? FIRST_MATE, sd: n.sd ?? fallbackSd };
  }
  if (selected && selected !== OWNER) return { to: selected, sd: n?.sd ?? fallbackSd };
  const last = [...entries].reverse().find((e) => e.kind !== "supervisor" && e.to === OWNER && e.from !== OWNER);
  if (last) return { to: last.from, sd: last.sd ?? fallbackSd };
  const lastAny = entries.findLast((e) => e.kind !== "beacon");
  return { to: FIRST_MATE, sd: lastAny?.sd ?? fallbackSd };
}

// Lines to the owner that the owner has not answered (no later line from the owner to that agent in the same spacedock).
export function waitingOnOwner(log) {
  const entries = arr(log?.entries);
  return entries.filter((e, i) => e.kind !== "supervisor" && e.to === OWNER && e.from !== OWNER && !entries.slice(i + 1).some((x) => x.from === OWNER && x.to === e.from && sameSource(x, e)));
}

// The lines marked "waiting for you": those the header's number counts (P31.SS1.SH1.T9), taken from the Mailbox's saved
// list (mailbox.js, shared "mp.mailboxLast") by counts.js needsYouItems. A decision is counted on its own page.
export function countedLines(log) {
  const saved = shared("mp.mailboxLast");
  if (!Number.isFinite(shared("mp.mailboxN")) || !saved) return [];
  const inactive = new Set([...arr(saved.done), ...Object.keys(saved.snooze ?? {})]);
  const counted = new Set(needsYouItems(saved.items, inactive).map((it) => it.ts));
  return arr(log?.entries).filter((e) => e.to === OWNER && e.from !== OWNER && counted.has(e.ts));
}

// The heading over the conversation column. Says "Everything in the fleet" ONLY when every fleet and every
// spacedock is in scope without errors; otherwise names the exact fleet, spacedock, or agent being shown.
export function conversationHeading({ log, selected, fleetSel = ALL_FLEETS, pickedSd = null, fleetChoices = [], partial = false } = {}) {
  if (selected && selected !== OWNER) {
    const n = nodeOf(log, selected);
    if (n?.rank === "spacedock") return spacedockTitle(n.sd ?? n);
    if (n?.agentId) return `${n.agentId} · ${spacedockTitle(n.sd ?? n)}`;
    const scope = pickedSd ?? n?.sd ?? null;
    return scope ? `${selected} · ${spacedockTitle(scope)}` : String(selected);
  }
  if (pickedSd) return spacedockTitle(pickedSd);
  const sel = String(fleetSel || ALL_FLEETS);
  if (sel !== ALL_FLEETS) {
    const label = fleetLabelOf(sel, fleetChoices);
    return partial ? `${label} (partial)` : `Everything in ${label}`;
  }
  return partial ? "Partial fleet log" : "Everything in the fleet";
}

// The fleetctl calls, as [positional, options]; a reply that is empty or has two lines is not sent (null).
export const readCall = (sd) => [["shipslog", "--json"], { root: sd.path }];
export const readAllCall = () => [["shipslog", "--json", "--all"], {}];
export const isMissingAllFlag = (r) => Boolean(!r?.ok && /unknown option --all|Usage: fleetctl shipslog/i.test(String(r?.err ?? "")));
export function sendCall(sd, to, text) {
  const t = String(text ?? "");
  if (!t.trim() || /[\r\n]/.test(t)) return null;
  return [["shipslog", "send", String(to), t], { root: sd.path }];
}

// ------------------------------------------------------------ the screen

const NO_ALL = new Set(); // fleets whose fleetctl predates `shipslog --all` (fall back to per-spacedock reads)
const freshState = () => ({
  sd: null,
  pickedSd: null,
  sdKey: null, // null = all spacedocks in the selected fleet(s)
  sdMenu: false,
  projects: [],
  choices: [],
  fleetSources: new Map(), // fleet -> [{ sd, log }]
  fleetErrors: new Map(), // fleet -> error line from last read
  loadedFleet: null,
  errors: [],
  partial: false,
  log: { nodes: [], entries: [], multi: false, sources: [] },
  selected: OWNER,
  expanded: new Set(),
  loading: false,
  at: 0,
  failed: null,
  projectsFailed: false,
  sending: false,
});
const S = freshState();
const now = () => Date.now();
const firstLine = (s) => String(s ?? "").split(/\r?\n/)[0].trim();
const safeId = (s) => String(s ?? "").replace(/[^A-Za-z0-9_-]/g, "_");
// A nought or a "none" is said only of a read that worked (the rule of mailbox.js, task P30.SS2.SH3.T5).
const whole = () => S.readWhole !== false && !S.errors.length && !S.failed && !S.projectsFailed;
const counted = (n) => (n || whole() ? String(n) : "–");

// Tests: reset screen state and cached --all capability between runs.
export function resetShipsLogState() {
  NO_ALL.clear();
  Object.assign(S, freshState());
}
export const shipslogState = () => S;

function normalizeSd(raw, choices) {
  const fleet = normFleet(raw?.fleet);
  return {
    ...raw,
    name: String(raw?.name ?? raw?.spacedock ?? ""),
    path: String(raw?.path ?? ""),
    fleet,
    fleetLabel: raw?.fleetLabel || fleetLabelOf(fleet, choices),
    local: fleet === "local",
    sourceKey: sourceKeyOf({ ...raw, fleet }),
  };
}

async function readFleetLogs(fleet, fleetProjects, choices) {
  const label = fleetLabelOf(fleet, choices);
  if (!NO_ALL.has(fleet)) {
    const [pos, opts] = readAllCall();
    const r = await fleetctlFor(fleet, pos, opts).catch((e) => ({ ok: false, json: null, err: String(e?.message ?? e) }));
    if (r?.ok && Array.isArray(r.json?.spacedocks)) {
      const sources = r.json.spacedocks.map((item) => {
        const hit = fleetProjects.find((p) => (item.path && samePath(p.path, item.path)) || p.name === item.spacedock);
        const sd = hit ?? normalizeSd({ name: item.spacedock, path: item.path, fleet, fleetLabel: label, slug: `${fleet}:${item.spacedock}` }, choices);
        return { sd, log: { nodes: arr(item.nodes), entries: arr(item.entries) } };
      });
      return { fleet, ok: true, sources, err: "" };
    }
    if (!isMissingAllFlag(r)) {
      return { fleet, ok: false, sources: null, err: r?.err || "fleetctl shipslog did not answer" };
    }
    NO_ALL.add(fleet);
  }
  if (fleetProjects.length === 0) return { fleet, ok: true, sources: [], err: "" };
  const results = await Promise.all(fleetProjects.map(async (sd) => {
    const [pos, opts] = readCall(sd);
    const r = await fleetctlFor(fleet, pos, opts).catch((e) => ({ ok: false, json: null, err: String(e?.message ?? e) }));
    return { sd, r };
  }));
  const sources = [];
  let failed = 0;
  let firstErr = "";
  for (const { sd, r } of results) {
    if (r?.ok && r.json) sources.push({ sd, log: { nodes: arr(r.json.nodes), entries: arr(r.json.entries) } });
    else { failed++; if (!firstErr) firstErr = r?.err || "fleetctl shipslog did not answer"; }
  }
  if (failed === results.length) return { fleet, ok: false, sources: null, err: firstErr || "fleetctl shipslog did not answer" };
  return {
    fleet,
    ok: true,
    sources,
    err: failed ? `${failed} spacedock${failed === 1 ? "" : "s"} could not be read` : "",
  };
}

// A spacedock's name as the live keys write it (letters, digits, `-` and `_`; src/livestore-keys.ts nameToken).
const keyToken = (s) => String(s ?? "").replace(/[^A-Za-z0-9_-]/g, "_");

// One fleet's logs from the live values, in the shape readFleetLogs gives: every spacedock of the fleet with its log.
function liveFleetLogs(fleet, fleetProjects, choices) {
  const label = fleetLabelOf(fleet, choices);
  const sources = liveShipsLogNow().filter((l) => l.fleet === fleet).map((l) => {
    const hit = fleetProjects.find((p) => keyToken(p.name) === l.token);
    const sd = hit ?? normalizeSd({ name: l.spacedock, path: l.path, fleet, fleetLabel: label, slug: `${fleet}:${l.spacedock}` }, choices);
    return { sd, log: l.log };
  });
  return { fleet, ok: true, sources, err: "" };
}

function applyScope() {
  const fleetSel = selectedFleet();
  const choices = S.choices.length ? S.choices : fleetChoicesNow();
  const wantedFleets = targetFleets(fleetSel, choices);
  const wantSet = new Set(wantedFleets);
  const inFleetProjects = S.projects.filter((p) => wantSet.has(p.fleet));
  const inFleetSources = [];
  const seenKeys = new Set();
  for (const f of wantedFleets) {
    for (const src of arr(S.fleetSources.get(f))) {
      inFleetSources.push(src);
      seenKeys.add(src.sd.sourceKey);
    }
  }
  // Keep pickable spacedocks from the project list even if they have no entries yet.
  for (const p of inFleetProjects) {
    if (!seenKeys.has(p.sourceKey)) {
      inFleetSources.push({ sd: p, log: { nodes: [{ id: OWNER, rank: "fleet-admiral", label: "Fleet Admiral", parent: null, count: 0 }], entries: [] } });
      seenKeys.add(p.sourceKey);
    }
  }
  if (S.sdKey && !seenKeys.has(S.sdKey)) S.sdKey = null;
  let activeSources = inFleetSources;
  if (S.sdKey) {
    const hit = inFleetSources.find((s) => s.sd.sourceKey === S.sdKey);
    activeSources = hit ? [hit] : [];
    S.pickedSd = hit?.sd ?? null;
  } else {
    S.pickedSd = null;
  }
  S.log = mergeLogs(activeSources);
  // Task P30.SS1.SH1.T37: a machine that came back is a line of the fleet's, not of one spacedock.
  if (!S.sdKey) S.log = withReturns(S.log, returnLines(fleetReturns(), (name) => fleetSel === ALL_FLEETS || normFleet(fleetSel) === name || (normFleet(fleetSel) === "local" && name === fleetLabel("local"))));
  S.sd = S.pickedSd ?? activeSources[0]?.sd ?? inFleetProjects[0] ?? null;
  const scopeErrors = [];
  for (const c of choices) {
    if (c.all || c.reachable) continue;
    if (fleetSel === ALL_FLEETS || c.value === fleetSel) {
      scopeErrors.push(`${c.label}: ${c.reason || "unreachable"}`);
    }
  }
  for (const f of wantedFleets) {
    const err = S.fleetErrors.get(f);
    if (err) scopeErrors.push(`${fleetLabelOf(f, choices)}: ${err}`);
  }
  S.errors = scopeErrors;
  const anyLoaded = wantedFleets.some((f) => S.fleetSources.has(f));
  S.failed = scopeErrors.length > 0 && !anyLoaded ? scopeErrors.join("; ") : null;
  const missingFleet = wantedFleets.some((f) => !S.fleetSources.has(f));
  S.partial = !S.pickedSd && (scopeErrors.length > 0 || missingFleet);
  if (S.selected !== OWNER && !S.log.nodes.some((n) => n.id === S.selected)) S.selected = OWNER;
  S.logRev = revOf(S, "log", JSON.stringify(S.log));
}

// Task P32.SS1.SH2.T41: all the page shows of its read; whom the owner picked to read is a press.
const pageNews = () => liveNews(Boolean(S.at), S.failed ?? null, S.partial, S.errors, S.projectsFailed ?? false, S.logRev ?? 0,
  S.sd?.sourceKey ?? null, S.choices, arr(S.projects).map((p) => [p.sourceKey, p.name, p.fleetLabel]), needsYouNow() ?? null);
export const shipslogDraw = (cx) => drawRead(S, cx, pageNews());

// The header's number (shared "mp.shipslogN"): the badge's own, lib.js needsYouNow (task P30.SS2.SH3.T1), and none
// while it is not read. The log's own unanswered lines are not it: they hold every notice to the owner (P31.SS1.SH1.T9).
function publishWaiting() {
  const n = needsYouNow() ?? undefined;
  if (shared("mp.shipslogN") !== n) setShared("mp.shipslogN", n);
}

async function readLog() {
  if (demo()) {
    const sd = normalizeSd({ slug: "demo", name: "demo", path: "demo", fleet: "local", fleetLabel: "This fleet" }, []);
    S.projects = [sd];
    S.choices = [{ value: "local", label: "This fleet", local: true, reachable: true }, { value: ALL_FLEETS, label: "All fleets", all: true, reachable: true }];
    S.fleetSources = new Map([["local", [{ sd, log: DEMO_LOG }]]]);
    S.fleetErrors = new Map();
    S.loadedFleet = selectedFleet();
    applyScope();
    S.at = now();
    return;
  }
  const fleetSel = selectedFleet();
  const [choices, rawProjects] = await Promise.all([
    loadFleetChoices().catch(() => fleetChoicesNow()),
    listProjects().then((l) => ((S.projectsFailed = false), l), () => ((S.projectsFailed = true), [])),
  ]);
  const projects = arr(rawProjects)
    .filter((x) => x && !x.loose && x.path && !x.missing)
    .map((x) => normalizeSd(x, choices));
  S.projects = projects;
  S.choices = choices;
  const wantedFleets = targetFleets(fleetSel, choices);
  // Task P26.SS4.SH1.T3: with a store joined each spacedock's log is built from the live log lines: no program on any machine.
  const answers = liveJoined()
    ? wantedFleets.map((fleet) => liveFleetLogs(fleet, projects.filter((p) => p.fleet === fleet), choices))
    : await Promise.all(wantedFleets.map((fleet) => readFleetLogs(fleet, projects.filter((p) => p.fleet === fleet), choices)));
  for (const a of answers) {
    if (a.ok && a.sources) S.fleetSources.set(a.fleet, a.sources);
    if (a.err) S.fleetErrors.set(a.fleet, firstLine(a.err));
    else S.fleetErrors.delete(a.fleet);
  }
  S.loadedFleet = fleetSel;
  applyScope();
  S.at = now();
}

export async function loadShipsLog() {
  const here = livePageReady(); // read before the log's lines were in: empty, and read again once they are
  await readLog();
  S.readWhole = here;
  publishWaiting();
}

function refresh(cx) {
  runRefresh(S, cx, async (cx) => {
    try { await loadShipsLog(); } catch (e) { S.failed = String(e?.message ?? e); S.at = now(); }
    shipslogDraw(cx);
  });
}

// The reply field and the lines' scroll handle, one pair per view that draws the screen (bug B31, task
// P2.SS1.SH1.T54). Made in Workspace.init, never during render: InputState.new throws there, and the screen
// stayed on its loading skeleton with "InputState.new(...) cannot run during render" (task P8.SS1.SH1.T36).
// They were kept once for the whole module, made by whichever copy of the screen ran init first; when that
// copy closed (the other layout, a reload) its handles were released and the next draw threw "this input state
// has been released and can no longer be rendered". Each view now has its own, and a released one is made again.
const OWN = new WeakMap(); // view -> { view, input, scroll, shown }
const NO_OWNER = {}; // tests and callers without a view
export const shipslogHandles = (owner) => {
  const k = owner ?? NO_OWNER;
  let o = OWN.get(k);
  if (!o) OWN.set(k, (o = { view: owner, input: null, scroll: null, shown: null }));
  return o;
};
export function shipslogInput(owner) {
  const o = shipslogHandles(owner);
  o.scroll = liveHandle(o.scroll);
  if (!o.scroll) { try { o.scroll = ScrollHandle.new(); o.shown = null; } catch {} }
  o.input = liveHandle(o.input);
  if (!o.input) {
    const input = InputState.new({ placeholder: "Reply…" });
    input.on("submit", (_e, cx) => sendReply(cx, input));
    bindDraft(input, "shipslog-reply"); // task P10.SS1.SH1.T234
    o.input = input;
  }
  return o.input;
}
// Makes the view's field and scroll handle again when one was released. Called outside render, from the view's
// reload tick and from a press on the empty field: a task started from render did not run in the window (seen
// while proving B31), so render only leaves a released field out. True when something was made.
export function shipslogRepair(owner) {
  const o = shipslogHandles(owner);
  if (liveHandle(o.input) && liveHandle(o.scroll)) return false;
  shipslogInput(owner);
  return true;
}

function sendReply(cx, input) {
  if (!liveHandle(input)) return;
  const text = input.value().trim();
  const { to, sd } = replyDestination(S.log, S.selected, S.sd);
  if (!text) return;
  if (demo()) { toast(`Sent to ${to}`, "Demo mode: nothing was sent.", "success"); input.set_value(""); return; }
  const call = sd ? sendCall(sd, to, text) : null;
  if (!call) { toast("Not sent", "A reply is one line and needs a spacedock.", "error"); return; }
  S.sending = true;
  cx.notify();
  cx.spawn(async (cx) => {
    // Task P10.SS1.SH1.T234: kept in the owner-input backup before it is sent; the box clears only then.
    let kept = null;
    try { kept = await keepInput({ kind: "shipslog", where: sd.path ?? null, fleet: sd.fleet ?? "local", to: String(to), text }); } catch (e) {
      S.sending = false;
      toast("Not kept, so not sent", `Your reply could not be saved on this computer (${String(e?.message ?? e)}); it is still in the box.`, "error");
      cx.notify();
      return;
    }
    if (liveHandle(input) && input.value().trim() === text) input.set_value("");
    const r = await fleetctlFor(sd.fleet, call[0], call[1]);
    S.sending = false;
    if (r?.ok) { sentOk(kept); clearDraft("shipslog-reply", text); toast(`Sent to ${to}`, String(r.out ?? "").replace(/^sent;\s*/, "") || "It is in the log.", "success"); }
    else { sentSuperseded(kept, `not sent (${r?.err || "fleetctl shipslog send failed"}); the words went back into the box`); toast(`Not sent to ${to}`, r?.err || "fleetctl shipslog send failed", "error"); if (liveHandle(input) && !input.value().trim()) input.set_value(text); }
    await loadShipsLog().catch(() => {});
    cx.notify();
  });
}

const RANK_COLOR = { "fleet-admiral": WARN, spacedock: INFO, "first-mate": INFO, captain: INFO, commander: OK, fighter: OK, agent: null };
const STATE_COLOR = { working: OK, done: OK, blocked: BAD, failed: BAD, "needs-decision": WARN, unknown: WARN, paused: WARN };
const KIND_WORD = { say: "says to", report: "reports to", status: "reports to", order: "orders", beacon: "tells the" };
// The owner's own lines read "You say to", not "You says to".
const KIND_WORD_YOU = { say: "say to", report: "report to", status: "report to", order: "order", beacon: "tell the" };
export const SUPERVISOR_ACTION_WORD = {
  checked: "checked",
  nudged: "nudged",
  retried: "retried",
  left_for_owner: "left for owner",
  skipped: "skipped",
  started: "started",
  unblocked: "unblocked",
  raised: "raised to the First Mate",
  restart: "restarted",
  nudge: "nudged",
  gave_up: "gave up on",
  stuck: "flagged stuck",
  limit_hold: "held on limit",
  lease: "checked claim on",
};
const SUPERVISOR_ACTION_COLOR = {
  checked: INFO,
  nudged: INFO,
  retried: WARN,
  left_for_owner: WARN,
  skipped: null,
  started: OK,
  unblocked: OK,
  raised: WARN,
  restart: WARN,
  nudge: INFO,
  gave_up: BAD,
  stuck: WARN,
  limit_hold: WARN,
  lease: INFO,
};
export const supervisorActionLabel = (action) => SUPERVISOR_ACTION_WORD[action] ?? "noted";

function spacedockPicker(t) {
  const fleetSel = selectedFleet();
  const choices = S.choices.length ? S.choices : fleetChoicesNow();
  const wantedFleets = new Set(targetFleets(fleetSel, choices));
  const counts = new Map();
  const lasts = new Map();
  const byKey = new Map();
  for (const f of wantedFleets) {
    for (const src of arr(S.fleetSources.get(f))) {
      byKey.set(src.sd.sourceKey, src.sd);
      counts.set(src.sd.sourceKey, arr(src.log?.entries).length);
      lasts.set(src.sd.sourceKey, arr(src.log?.entries).at(-1)?.ts ?? "");
    }
  }
  for (const p of S.projects) {
    if (wantedFleets.has(p.fleet) && !byKey.has(p.sourceKey)) {
      byKey.set(p.sourceKey, p);
      counts.set(p.sourceKey, 0);
      lasts.set(p.sourceKey, "");
    }
  }
  const docks = [...byKey.values()].sort((a, b) => {
    const ca = counts.get(a.sourceKey) ?? 0;
    const cb = counts.get(b.sourceKey) ?? 0;
    if ((cb > 0) !== (ca > 0)) return cb > 0 ? 1 : -1;
    const la = lasts.get(a.sourceKey) ?? "";
    const lb = lasts.get(b.sourceKey) ?? "";
    return lb.localeCompare(la) || a.name.localeCompare(b.name) || a.fleet.localeCompare(b.fleet);
  });
  const totalLines = [...counts.values()].reduce((a, b) => a + b, 0);
  const pick = (key) => (_e, cx) => {
    S.sdKey = key;
    S.sdMenu = false;
    S.selected = OWNER;
    restoreFocus("sl-sd-menu");
    applyScope();
    cx.notify();
  };
  const item = (key, label, n, on, go) => h_flex().id(`mp-sl-sd-${safeId(key)}`).h(T.h.rowDense).mx(T.sp.xs).px(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
    .text_size(T.text.sm).hover((s) => s.bg(t.hover)).on_click(go)
    .child(div().flex_1().min_w(0).truncate().text_color(on ? t.foreground : t.muted).child(label))
    .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(counted(n)))
    .child(on ? iconEl("check", t.accent, 12) : div().w(12));
  const currentLabel = S.pickedSd ? spacedockTitle(S.pickedSd) : `All spacedocks (${counted(docks.length)})`;
  return Popover.new("mp-sl-sd-pop").anchor("top_left").open(S.sdMenu)
    .on_open_change((o, cx) => { S.sdMenu = o; popFocus(o, "sl-sd-menu"); cx.notify(); })
    .trigger(h_flex().id("mp-sl-sd-t").flex_none().h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).cursor_pointer()
      .bg(t.raised).border_1().border_color(S.sdMenu || S.pickedSd ? t.accent : t.border).text_size(T.text.sm)
      .child(div().text_color(t.dim).child("Spacedock"))
      .child(div().max_w(220).truncate().font_medium().text_color(t.foreground).child(currentLabel))
      .child(iconEl("chevron-down", t.dim, 11)))
    .content(v_flex().id("mp-sl-sd-l").w(300).max_h(320).overflow_y_scroll().py(T.sp.xs).mt(T.sp.xs).rounded(T.r.panel).bg(t.popover).border_1().border_color(t.border).shadow_md()
      .child(item("all", "All spacedocks", totalLines, !S.sdKey, pick(null)))
      .children(docks.map((d) => item(d.sourceKey, spacedockTitle(d), counts.get(d.sourceKey) ?? 0, S.sdKey === d.sourceKey, pick(d.sourceKey)))));
}

function treeColumn(t) {
  const rows = visibleTreeRows(S.log.nodes, S.expanded);
  return v_flex().flex_none().w(260).h_full().min_h(0).border_r_1().border_color(t.border)
    .child(div().flex_none().px(16).pt(8).pb(6).text_size(T.text.xs).text_color(t.dim).child("Chain of command"))
    .child(scrollY("mp-sl-tree", v_flex().gap(2).px(8).pb(8).children(rows.map((r) => {
      const on = S.selected === r.id;
      const isSd = r.rank === "spacedock";
      const isOpen = isSd && S.expanded.has(r.id);
      const agentName = r.agentId ?? r.id;
      const live = r.id === OWNER || isSd || agentName === FIRST_MATE ? null : r.sd?.agents ? liveAgent(r.sd, agentName) : null;
      const title = r.id === OWNER ? "Fleet Admiral (all)" : isSd ? r.spacedock : agentName;
      return h_flex().id(`mp-sl-n-${safeId(r.id)}`).h(T.h.rowTall).pl(8 + r.depth * 14).pr(8).gap(8).items_center().rounded(T.r.ctrl).cursor_pointer()
        .bg(on ? `${t.accent}26` : clear).hover((s) => s.bg(on ? `${t.accent}26` : t.hover))
        .on_click((_e, cx) => {
          if (isSd) {
            if (S.selected === r.id) { if (isOpen) S.expanded.delete(r.id); else S.expanded.add(r.id); }
            else { S.selected = r.id; S.expanded.add(r.id); }
          } else {
            S.selected = r.id;
          }
          cx.notify();
        })
        .child(r.id === OWNER || agentName === FIRST_MATE
          ? h_flex().flex_none().size(18).rounded_full().items_center().justify_center().bg(t.raised).child(iconEl(r.id === OWNER ? "compass" : "users", t.muted, 11))
          : isSd
            ? h_flex().flex_none().size(18).rounded_full().items_center().justify_center().bg(t.raised).child(iconEl(isOpen ? "chevron-down" : "chevron-right", t.muted, 11))
            : agentAvatar(t, agentName, live, 18))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(T.text.sm).font_medium().text_color(on ? t.foreground : t.muted).child(title))
          .child(div().truncate().text_size(T.text.xs).text_color(RANK_COLOR[r.rank] ?? t.dim).child(r.label)))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(counted(r.count)));
    }))));
}

// A file named in a line: its name and size, the whole path one hover away (the chat's chip, without its picture).
function fileChip(t, id, f) {
  return h_flex().id(id).flex_none().max_w(260).gap(6).px(6).py(2).items_center().rounded(T.r.ctrl).border_1().border_color(t.border).bg(t.background)
    .tooltip(f.path)
    .child(iconEl(f.image ? "eye" : "file-text", t.dim, 12))
    .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.foreground).child(f.name))
    .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(f.size));
}

export function line(t, e, i, waitingSet, showSource) {
  const mine = e.from === OWNER;
  const sup = e.kind === "supervisor";
  const waiting = waitingSet.has(entryKey(e));
  const target = e.to === OWNER ? "you" : e.to;
  const body = splitAttachments(sup ? (e.why || e.text) : e.text);
  const sent = sup && e.sent ? splitAttachments(e.sent) : null;
  const files = [...body.files, ...(sent?.files ?? [])];
  return v_flex().id(`mp-sl-l-${i}`).px(16).py(6).gap(2).border_b_1().border_color(t.border)
    .child(h_flex().gap(6).items_center()
      .child(div().text_size(T.text.xs).font_semibold().text_color(mine ? t.accent : t.foreground).child(mine ? "You" : e.from))
      .when(sup, (el) => el
        .child(div().text_size(T.text.xs).font_medium().text_color(SUPERVISOR_ACTION_COLOR[e.action] ?? t.dim).child(supervisorActionLabel(e.action)))
        .child(div().text_size(T.text.xs).text_color(t.dim).child(target))
        .when(e.source === "watcher", (x) => x.child(div().text_size(T.text.xs).text_color(t.dim).child("auto")))
        .when(Boolean(e.rule), (x) => x.child(div().text_size(T.text.xs).text_color(INFO).child(`rule ${e.rule}`))))
      .when(!sup, (el) => el
        .child(div().text_size(T.text.xs).text_color(t.dim).child(`${(mine ? KIND_WORD_YOU : KIND_WORD)[e.kind] ?? "to"} ${target}`)))
      .when(Boolean(e.state), (el) => el.child(div().text_size(T.text.xs).text_color(STATE_COLOR[e.state] ?? t.dim).child(e.state)))
      .when(e.kind === "order" && e.handled, (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child("acknowledged")))
      .when(waiting, (el) => el.child(div().text_size(T.text.xs).text_color(WARN).child("waiting for you")))
      .child(div().flex_1())
      .when(Boolean(showSource && e.spacedock), (el) => el.child(div().flex_none().max_w(220).truncate().text_size(T.text.xs).text_color(t.dim).child(spacedockTitle(e.sd ?? e))))
      .child(relTime(t, `mp-sl-ts-${i}`, e.ts)))
    .when(Boolean(body.text), (el) => el.child(div().text_size(T.text.sm).line_height(`${T.lh.base}px`).whitespace_normal().text_color(t.foreground).child(body.text)))
    .when(Boolean(sent?.text), (el) => el.child(div().text_size(T.text.xs).line_height(`${T.lh.base}px`).whitespace_normal().text_color(t.muted).child(`Sent: ${sent.text}`)))
    .when(files.length > 0, (el) => el.child(h_flex().flex_wrap().gap(6).pt(2).children(files.map((f, k) => fileChip(t, `mp-sl-f-${i}-${k}`, f)))));
}

// Who the reply goes to, whole: a long one wraps beside the field (task P30.SS2.SH3.T3). An agent, its spacedock and its
// fleet stand on one line: at 260 the last word of "This fleet" went under the other (task P30.SS2.SH4.T18).
export const replyTo = (t, label) => div().flex_none().max_w(420).whitespace_normal().text_size(T.text.xs).text_color(t.dim).child(label);

function conversationColumn(t, cx, own) {
  // Newest first, so the newest line is at the top under the reply field (P1.SS2.SH1.T11: the brief's "newest
  // first"; before, the oldest line was at the top and each conversation opened scrolled to the bottom).
  const lines = conversation(S.log, S.selected).slice(-SHOW).reverse();
  const dest = replyDestination(S.log, S.selected, S.sd);
  const to = dest.to;
  const waitingSet = new Set(countedLines(S.log).map(entryKey));
  const heading = conversationHeading({
    log: S.log,
    selected: S.selected,
    fleetSel: selectedFleet(),
    pickedSd: S.pickedSd,
    fleetChoices: S.choices.length ? S.choices : fleetChoicesNow(),
    partial: S.partial,
  });
  const showSource = S.log.multi && S.selected === OWNER;
  const replyLabel = S.log.multi && dest.sd ? `→ ${to} · ${spacedockTitle(dest.sd)}` : `→ ${to}`;
  // A conversation opened, or a new line arrived: back to the top, where the newest line is.
  const key = `${S.sdKey ?? "all"}:${S.selected}:${lines.length}:${lines[0]?.id ?? ""}`;
  // A field or handle whose view was closed is left out of this draw (B31); shipslogRepair makes it again.
  const input = (own.input = liveHandle(own.input));
  const scroll = (own.scroll = liveHandle(own.scroll));
  if (scroll && lines.length && own.shown !== key) {
    own.shown = key;
    cx.timer.after(1, (cx) => { try { scroll.scroll_to_item(0); } catch {} cx.notify(); }); // not during render
  }
  // The commands that scroll a long page (page:top, page:middle, page:bottom, palette.js): these lines scroll on their
  // own, so `window check` reads the ones below the fold through them (task P30.SS2.SH4.T18).
  const cmd = shared("mp.pageScroll");
  if (scroll && lines.length && cmd && cmd.n !== own.scrolled && Date.now() - cmd.n < 5000) {
    own.scrolled = cmd.n;
    const to = cmd.dir === "page:top" ? 0 : cmd.dir === "page:bottom" ? lines.length - 1 : Math.floor(lines.length / 2);
    cx.timer.after(1, (cx) => { try { scroll.scroll_to_item(to); } catch {} cx.notify(); });
  }
  return v_flex().flex_1().min_w(0).h_full().min_h(0)
    .child(h_flex().flex_none().h(T.h.row).px(16).gap(8).items_center().border_b_1().border_color(t.border)
      .child(div().truncate().text_size(T.text.sm).font_semibold().child(heading))
      .child(div().flex_1())
      .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(`${counted(lines.length)} line${lines.length === 1 ? "" : "s"}, newest first`)))
    .child(h_flex().flex_none().px(12).py(8).gap(6).items_center().border_b_1().border_color(t.border)
      .child(replyTo(t, replyLabel))
      .child(h_flex().id("mp-sl-in").flex_1().h(T.h.input).px(T.sp.md).items_center().rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.background)
        // The center view focuses itself on mouse down; without this the click never gave the field focus and the
        // letters typed ran as the view's shortcuts (task P8.SS1.SH1.T36, seen in his window).
        .on_mouse_down("left", (_e, cx) => {
          cx.stop_propagation();
          if (!input) { try { shipslogRepair(own.view); own.input?.focus(); } catch {} cx.notify(); } // B31: made again on a press
        })
        .child(input ? Input.new(input).flex_1().h(26).text_size(T.text.sm).text_color(t.foreground) : div().flex_1()))
      .child(iconButton(t, "mp-sl-send", "send", (_e, cx) => sendReply(cx, input), S.sending ? "Sending…" : "Send (Enter)", { size: T.h.btn, color: t.accent })))
    .child(scrollY("mp-sl-lines", v_flex().when(Boolean(scroll), (el) => el.track_scroll(scroll))
      .when(lines.length === 0, (el) => el.child(emptyLine(t, "mp-sl-empty", !S.at || S.readWhole === false ? "Loading…" : whole() ? "Nobody has spoken here yet." : "What was said is not known: the last read did not work.")))
      .children(lines.map((e, i) => line(t, e, i, waitingSet, showSource)))));
}

export function shipslogView(ws, t, cx) {
  publishWaiting(); // the counts change between two reads of the log
  const fleetSel = selectedFleet();
  if (S.at && S.loadedFleet !== fleetSel) {
    S.loadedFleet = fleetSel;
    applyScope();
    const choices = S.choices.length ? S.choices : fleetChoicesNow();
    const needsFetch = targetFleets(fleetSel, choices).some((f) => !S.fleetSources.has(f));
    if (needsFetch && !busy(S)) refresh(cx);
  } else if (!busy(S) && (now() - S.at > REFRESH_MS || (S.readWhole === false && livePageReady()))) {
    refresh(cx);
  }
  drawn(S, pageNews());
  const scopeBar = h_flex().id("mp-sl-scope").flex_none().px(16).py(8).gap(T.sp.lg).items_center().flex_wrap().border_b_1().border_color(t.border)
    .child(fleetBar(t, cx, "mp-sl-fleet"))
    .child(spacedockPicker(t));
  const warnBar = S.errors.length > 0
    ? h_flex().id("mp-sl-warn").flex_none().px(16).py(6).gap(8).items_center().border_b_1().border_color(t.border)
      .child(iconEl("alert", WARN, 12))
      .child(div().flex_1().min_w(0).text_size(T.text.xs).text_color(WARN).whitespace_normal().child(`Could not read every fleet: ${S.errors.join(" · ")}`))
    : null;
  if (!S.sd && S.at && !S.failed && !S.log.entries.length)
    return card(t, "mp-sl").child(scopeBar).when(Boolean(warnBar), (el) => el.child(warnBar)).child(emptyLine(t, "mp-sl-none", whole() ? "No spacedock to read a log from." : "Which spacedocks there are is not known: the last read did not work."));
  if (S.failed && !S.log.entries.length)
    return card(t, "mp-sl").child(scopeBar).child(emptyLine(t, "mp-sl-fail", `The log could not be read: ${S.failed}`));
  if (!S.at) return card(t, "mp-sl").child(skeleton(t, 6));
  return card(t, "mp-sl").flex_1().min_h(0).overflow_hidden()
    .child(scopeBar)
    .when(Boolean(warnBar), (el) => el.child(warnBar))
    .child(h_flex().flex_1().min_h(0).items_start().child(treeColumn(t)).child(conversationColumn(t, cx, shipslogHandles(ws))));
}

// Demo mode: a small conversation so the screen can be tried (nothing is sent).
const DEMO_LOG = {
  nodes: [
    { id: OWNER, rank: "fleet-admiral", label: "Fleet Admiral", parent: null, count: 2 },
    { id: FIRST_MATE, rank: "first-mate", label: "First Mate", parent: OWNER, count: 3 },
    { id: "P1.SS1.SH1.T1", rank: "commander", label: "Commander", parent: FIRST_MATE, count: 3 },
    { id: "P1.SS1.SH1.T2", rank: "commander", label: "Commander", parent: FIRST_MATE, count: 2 },
  ],
  entries: [
    { id: "d1", ts: new Date(Date.now() - 600000).toISOString(), kind: "report", from: "P1.SS1.SH1.T1", to: FIRST_MATE, text: "Started the migration script.", state: "working" },
    { id: "d2", ts: new Date(Date.now() - 480000).toISOString(), kind: "say", from: "P1.SS1.SH1.T2", to: "P1.SS1.SH1.T1", text: "Which table does the index go on?" },
    { id: "d3", ts: new Date(Date.now() - 420000).toISOString(), kind: "say", from: "P1.SS1.SH1.T1", to: "P1.SS1.SH1.T2", text: "orders.customer_id; run it after my migration." },
    { id: "d4", ts: new Date(Date.now() - 300000).toISOString(), kind: "order", from: FIRST_MATE, to: "P1.SS1.SH1.T1", text: "Keep the table lock under two minutes.", handled: true },
    { id: "d5", ts: new Date(Date.now() - 120000).toISOString(), kind: "say", from: "P1.SS1.SH1.T1", to: OWNER, text: "The index needs a table lock of about 2 minutes. May I run it now?" },
  ],
};

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./shipslog.js";
import { registerMod } from "./modreg.js";
registerMod("shipslog", SELF_MOD);
