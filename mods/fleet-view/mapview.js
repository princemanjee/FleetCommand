// Agent map (full-width view, shared("mp.view") = { kind: "map" }): every agent of every project as a ship
// on a Starfleet sector map. Where a ship sits says what it is doing (semantic zones):
//   Neutral Zone = working · Federation Space = waiting for orders · Ion Nebula = blocked · Spacedock = finished · Mothball Yard = asleep.
// A sixth sector, REA (the Borg cube), holds the Assimilations (REA tasks): one cube each, lit while it runs, dimmed once its
// report is in. They come from `fleetctl screen assimilations --json`, the same readout `fleetctl` gives, so screen and
// command agree on every state. Click a cube: its screen (program, feature, machine, project, state, the report).
// Agents are Federation ships, fighters Klingon ships; blocked tasks are Dominion and Romulan ships, work items held for
// the owner Romulan, Klingon, Cardassian and Breen ones.
// The map holds still: every ship is drawn at its slot, worked out on each draw from the map's size, its zoom and the
// ships alone (no animation, no wandering, no random place), so the same fleet always lands in the same place and a
// ship only moves when its state, the fleet or the window changes. Click a ship: a card shows its task, a mini
// kanban and actions (Chat, Assign task, Open, Start/Stop). Drag a ship: Mothball Yard = stop, Neutral Zone = start /
// resume, onto another ship = hand over the current task (always confirmed; demo mode only toasts).
// Keys (workspace.js onKey → mapKey): Tab / arrows cycle ships, Enter opens the card, Esc closes, c chat, t task, o open.
import { compareTasks, waitsOnOwner } from "./counts.js";
import { div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, setShared, run, settings } from "herdr";
import { T } from "./tokens.js";
import { runRefresh, busy } from "./pagerefresh.js";
import { kbd } from "./ide.js";
import {
  moving, fleetctl, demo, listAllProjects, listProjects, loadProject, liveAgent, currentTask, nextTask, isWaiting, startAgent, hp, toast, view, claimJob, arr,
  projectKind, sendToAgent, stopAgentTerminal, hcAddress, fmRefresh, taskSets, planOld, plansPart, planStopped, selectProject, showCenter,
  colorFor, iconEl, button, iconButton, meter, clear, barPicture, OK, WARN, BAD, INFO, TASK_COLOR, TASK_EN,
  say as fleetSay, askFirstmateStart, reqTime,
  agentMachine, machineShort, machineChip, tagChips, isLocalFleet,
  AGENT_WORDS, countOfShip, crewNow, waitingNow, fleetShips, unheardOf, wordOf, wordText, shipState, toolName, liveSync, awayText, hms, pastShipsDays, fmDataAt, engineHas, workerTasksOf, mateFirst, isWatcher,  fleetLabel, fleetDegraded, degradedFleets, liveUsable, liveWaiting, listAllProjectsLiveSliced, pause, readyForDraws, liveAssimilationsNow, fleetAgents,
  FIRST_MATE, eventsRead, needsYouNow, shortAgentName, everyPageRead, agentsKnown, liveNews,
  liveReadNow, liveReadIn, livePollNow, projectCopy, storeItem } from "./lib.js";
import { itemKey } from "./reads-shared.js";
import { wantKeys } from "./reads-map.js";
import { drawRead, drawn, numberOf, revOf } from "./drawpace.js";
import { readState, stateText } from "./readstate.js";
import { shownTags } from "./activityview.js";
import { agentsThatRan, noneRunningText } from "./projectactivity.js";
import { noteRoom, noteState } from "./updatenote.js";
import { openForm } from "./form.js";
import { keepInput, sentOk, sentSuperseded } from "./ownerkeep.js";
import { assimState, listState as assimListState, loadAssimilations, openAssimilations } from "./assimilationsview.js";
import { assimKey, stageKey, stageLabel, scanLabel, scanTone } from "./assimilationmodel.js";
import { openTaskPanel } from "./taskpanel.js";
import { openAgentPage } from "./toolbar.js";
import { markManualStop, resetRestarts } from "./supervisor.js";

const IW = 1376, IH = 768;
const MAX = 60; // ships drawn; the rest are counted ("+N")
const IDLE_C = "#9aa3ad";
// The map fills the whole view and is cut into six equal sectors, three across and two down, each framed and apart
// from the next. Coordinates are fractions of the map (0-1): `cell` is the sector's frame, `rect` where its ships sit
// (under the sign) and `sign` where its sign stands. Top: Mothball Yard, Spacedock, Neutral Zone. Bottom: Federation
// Space, REA, Ion Nebula. The top row starts below the filter chips and counts bar.
const SEC_COLS = [[0.008, 0.329], [0.339, 0.661], [0.671, 0.992]];
const SEC_ROWS = [[0.095, 0.537], [0.550, 0.992]];
const sector = (c, r, z) => {
  const [x0, x1] = SEC_COLS[c], [y0, y1] = SEC_ROWS[r];
  return { ...z, cell: [x0, y0, x1, y1], rect: [x0 + 0.008, y0 + 0.075, x1 - 0.008, y1 - 0.012], sign: [(x0 + x1) / 2, y0 + 0.032] };
};
export const ZONES = {
  idle: sector(0, 0, { place: "Mothball Yard", meaning: "Asleep; ended ones stand here too and are not counted", color: IDLE_C }),
  review: sector(1, 0, { place: "Spacedock", meaning: "Docked · finished", color: INFO }),
  working: sector(2, 0, { place: "Neutral Zone", meaning: "Working (battle)", color: OK }),
  waiting: sector(0, 1, { place: "Federation Space", meaning: "Waiting for orders, at a question or stopped on an error", color: WARN }),
  rea: sector(1, 1, { place: "REA", meaning: "Planned · coming later", color: "#5fbf7a", later: true }),
  blocked: sector(2, 1, { place: "Ion Nebula", meaning: "Task blocked", color: BAD }),
};
const ZONE_ORDER = ["waiting", "blocked", "working", "review", "idle", "rea"];
// What a ship does, in the one table of words (crew.js, task P30.SS1.SH1.T63): its place on the map (`state`) may differ, as a
// ship that starts stands where it will work.
// A ship whose Task is blocked says that too, whatever its terminal does.
export const says = (f) => (f.say ? wordText(f.say) : `${wordText(f.word)}${f.state === "blocked" ? " · Task blocked" : ""}`);
// Herdr's "Updated to" note (updatenote.js) covers the map's bottom right corner, 25 px high; in the LCARS look it sits below the map.
const noteLift = () => (shared("layout") !== "fleet-view-lcars" && noteRoom(noteState()) > 0 ? 22 : 0);
/** "2 Tasks blocked", for the header and the counts bar. What waits on the owner is said beside it, as every page counts it (task P30.SS2.SH4.T6). */
const blockedLabel = (n) => (n === 1 ? "Task blocked" : "Tasks blocked");
const STATE_C = { blockedT: BAD, owner: WARN,working: OK, waiting: WARN, blocked: BAD, review: INFO, idle: IDLE_C, stopped: "#6b6b80", asks: WARN, error: BAD, starting: IDLE_C, silent: BAD, unheard: BAD };
const RANK = { waiting: 0, blocked: 1, working: 2, review: 3, idle: 4, stopped: 5 };
const inFilter = (f) => !S.filter || (S.filter === "__loose" ? Boolean(f.p.loose) : f.p.slug === S.filter);
const zoneOf = (state) => (state === "stopped" ? "idle" : state);
const FOCUS = [0.5, 0.5];

const S = (globalThis.__fvMap ??= {
  at: 0, loading: 0, projects: [], pos: {}, sel: null, kb: null, drag: null, panStart: null, pan: { x: 0, y: 0 }, zoom: 1,
  filter: null, W: 0, H: 0, confirm: null, legend: false, lastTick: 0, cardH: 300, keys: [], facts: [],
});
S.W = 0; S.H = 0; S.pan = { x: 0, y: 0 }; S.zoom = 1; S.legend = false; // the legend starts folded, so it does not cover the Ion Nebula

// ------------------------------------------------------------ data
const ASSIM_EVERY = 60000;
async function load(beat) {
  const out = [], all = [];
  // Task P26.SS4.SH1.T2: with the live store the map reads memory: the projects, their plans and agents, and the
  // Assimilations come from the live values, so no fleetctl program starts and no other machine is asked.
  const fromLive = liveUsable();
  const nap = () => { beat?.(); return pause(1); };
  let from = Date.now();
  // What each project here was made from: one built anew is another object (lib.js projectsNews).
  const sources = [];
  for (const p0 of fromLive ? await listAllProjectsLiveSliced(nap) : await listAllProjects()) {
    if (fromLive && Date.now() - from >= 15) { await nap(); from = Date.now(); }
    const full = await loadProject(p0.slug).catch(() => null);
    const agents = arr(p0.agents).filter((a) => !isWatcher(a));
    const pastAgents = arr(p0.pastAgents).filter((a) => !isWatcher(a));
    const p = { ...(full ?? {}), ...p0, agents, pastAgents, tasks: arr(full?.tasks) };
    all.push(p);
    sources.push([p.slug, numberOf(full), numberOf(p0.tasks), agents.map((a) => a.name), pastAgents.map((a) => a.name)]);
    if (agents.length || pastAgents.length) out.push(p);
  }
  // This list's blocked ships are gathered here, not in the first draw after (task P30.SS1.SH1.T101).
  if (fromLive) await readyForDraws(all, nap);
  S.taskProjects = all;
  S.sourcesRev = revOf(S, "sources", JSON.stringify(sources));
  if (fromLive) {
    const items = liveAssimilationsNow().flatMap((g) => arr(g.items).map((i) => ({ fleet: g.fleet, ...i })));
    S.assim = { ...(S.assim ?? {}), assimilations: items };
    S.assimRev = revOf(S, "assim", JSON.stringify(items));
    try { await loadAssimilations({ force: true }); } catch {}
    return out;
  }
  // Task T17: the map refreshes every 6 s, but assimilation reports change rarely, so read them at most once a minute
  // (the map's start budget is 12 programs in any minute).
  if (!S.assimAt || Date.now() - S.assimAt >= ASSIM_EVERY) {
    S.assimAt = Date.now();
    try {
      const r = await fleetctl(["screen", "assimilations"], { json: true }, 60000);
      S.assim = r.ok && r.json && Array.isArray(r.json.assimilations) ? r.json : S.assim ?? null;
    } catch {}
    // Task P8.SS1.SH1.T65: the Assimilations (`assimilation list` on both machines), drawn as cubes with a sphere per Species.
    try { await loadAssimilations({ force: true }); } catch {}
  }
  return out;
}
/**
 * How many agents ended, for a map without a ship: { n, all }, by the rule of the Overview's line (projectactivity.js): the ones
 * the record of a project names, and the ones the crew and the past ships know (task P30.SS2.SH4.T6: "No agents yet" stood beside
 * three that ended). Only messages this window has read are looked at, so no program starts; `all` is false when some are not read.
 */
export function endedAgents(projects) {
  const { past, all: ships } = mapShipFacts(projects);
  if (ships.length) return { n: 0, all: true };
  const names = new Set();
  // The First Mate is one agent, whichever project's record names it.
  const add = (p, name) => names.add(name === FIRST_MATE ? name : `${String(p?.name).toLowerCase()}\0${name}`);
  let all = true;
  for (const p of arr(projects)) {
    const events = eventsRead(p.slug);
    if (!events) { all = false; continue; }
    for (const a of agentsThatRan({ events }, p)) add(p, a);
  }
  for (const f of past) add(f.p, f.a.name);
  for (const r of crewNow(projects).ended) add(r.p, r.a.name);
  return { n: names.size, all };
}
const taskOf = (a) => (a?.task ? String(a.task).replace(/@.*$/, "") : null);
/** The copy of the project in view among the ones on the map, or null. */
function inViewOf(projects) {
  const c = projectCopy();
  return c ? arr(projects).find((p) => { const s = storeItem(p.slug, ""); return s && s.project === c.name && s.machine === c.machine; }) ?? null : null;
}
/**
 * Task P39.SS2.SH2.T8: the map reads the summaries, and by key only what its ships need beyond them: the drawn agents'
 * tickets, and the agents of Tasks in review or just finished, whose ship still stands on the map. Every ended agent of the
 * project in view, with its ticket, is read only where `past` asks (the "Past ships" list, or a map without a ship).
 * Answers whether the past ships are here.
 */
function askReads(projects, ships, past, cx) {
  const tasks = [], agents = [];
  // A summary keeps the Tasks finished in the last 7 days; a ship stands docked as long as the "past ships" setting says.
  const days = pastShipsDays(), since = Date.now() - (days < 0 ? 7 : Math.min(days, 7)) * 86400000;
  // Every ship drawn, one of a machine not heard from too: its card shows its ticket.
  for (const f of ships) {
    const id = taskOf(f.a) ?? f.cur?.id;
    const c = id ? storeItem(f.p.slug, id) : null;
    if (c) tasks.push(itemKey(c, id));
  }
  for (const p of arr(projects)) {
    const c = storeItem(p.slug, "");
    if (!c) continue;
    // One finished with no date on record stays docked for good (lib.js shipState), so it is asked for too.
    for (const x of arr(p.tasks)) if (x.status === "review" || (x.status === "done" && !(Date.parse(x.completed ?? "") < since))) agents.push(itemKey(c, x.id));
  }
  // The draw calls this, and the store may not be asked from inside a draw: asking redraws.
  const asks = [], done = (here) => { if (asks.length) cx.timer.after(1, () => { for (const ask of asks) ask(); }); return here; };
  if (wantKeys(tasks, agents)) asks.push(livePollNow);
  const p = inViewOf(projects);
  if (!p) return done(true);
  // Kept for longer than the summaries reach: the older docked ships are among all the agents only.
  if (past || days < 0 || days > 7) asks.push(() => liveReadNow(p.slug, { everyAgent: true }));
  if (!liveReadIn(p.slug, { everyAgent: true })) return done(false);
  const ids = [...arr(p.agents), ...arr(p.pastAgents)].filter((a) => !a.liveStatus && a.task).map(taskOf);
  asks.push(() => liveReadNow(p.slug, { ids }));
  return done(liveReadIn(p.slug, { ids }));
}
// Task P32.SS1.SH2.T41: all the map shows of its read; its agents' states are in liveNews, what is pressed draws itself.
const pageNews = () => liveNews(Boolean(S.at), S.err ? String(S.err?.message ?? S.err) : null, S.ended ?? null, S.sourcesRev ?? 0, S.assimRev ?? 0, assimState().list, S.result?.at ?? 0, liveWaiting(), S.pastIn ?? true);
const mapDraw = (cx) => drawRead(S, cx, pageNews());
/** The view's own read came back: a change is read now, not at the map's next tick. */
export function mapRead(cx) {
  if (!liveWaiting() && !busy(S)) refresh(cx);
}

function refresh(cx) {
  runRefresh(S, cx, async (cx, beat) => {
    // A read that failed keeps the ships of the one before, and the map says so.
    try { S.projects = await load(beat); S.err = null; S.okAt = Date.now(); } catch (e) { S.err = e; }
    // Where not every ended agent is read, their count is "at least".
    try { const e = endedAgents(S.taskProjects ?? S.projects); S.ended = S.pastIn === false ? { ...e, all: false } : e; } catch {}
    S.at = Date.now();
    mapDraw(cx);
  }, { silentMs: liveUsable() ? 10000 : 60000 });
}

// One agent's place on the map. Its tasks come from the index lib.workerTasksOf keeps per data refresh (by name, queue id
// and the plan number in the worker's name), so this is a few Map lookups per ship on every draw.
function factsOf(p, a, live = liveAgent(p, a.name), ship = shipState(p, a, live), projects = undefined) {
  const mine = workerTasksOf(p, a);
  const cur = currentTask(p, a.name) ?? mine.find((x) => x.status === "doing") ?? mine.find((x) => x.status === "blocked") ?? null;
  const { state, why } = ship;
  return { key: `${p.slug}/${a.name}`, p, a, live, cur, mine, state, word: ship.word ?? wordOf(p, a, live, projects), say: ship.say ?? null, why, tool: toolName(live?.app ?? live?.agent ?? (a.herdr ? a.app : "")), zone: zoneOf(state), mach: agentMachine(p, a, live) };
}

// ------------------------------------------------------------ layout
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// The First Mate is pinned first: the first slot of its zone, and never among the ships the map leaves undrawn.
const byRank = (a, b) => mateFirst(a.a, b.a) || RANK[a.state] - RANK[b.state] || a.a.name.localeCompare(b.a.name) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
// Every zone is a grid of slots: room above the ship for its "!" or "z z", the ship, and two label lines under it. Ships
// take the slots in a fixed order (state, name), so labels never overlap and nothing wanders. A zone holds as many slots
// as fit; when its ships do not fit even at the smallest size, its last slot is a "+N more" object for the rest.
const BLK_CELL = [120, 76]; // the least room in which a blocked Task's ship, title and project can be read
function zoneGrid(G, z, n) {
  const [x0, y0, x1, y1] = ZONES[z].rect;
  // The blocked Tasks keep a row under the ships of their zone.
  const Wd = (x1 - x0) * G.iw, Hd = (y1 - y0) * G.ih - (z === "blocked" && S.blkTasks ? BLK_CELL[1] : 0);
  const top = Math.round(G.g * 0.5) + 2;
  const cw = G.lw + 10, chh = top + G.gh + 36;
  const colsMax = Math.max(1, Math.floor(Wd / cw)), rowsMax = Math.max(1, Math.floor(Hd / chh));
  return { x0, y0, Wd, Hd, top, chh, colsMax, cap: colsMax * rowsMax, fits: Math.ceil(n / colsMax) <= rowsMax };
}
const zonesOf = (shown) => { const by = {}; for (const f of shown) if (ZONES[f.zone]) (by[f.zone] ??= []).push(f); return by; };
// The ship size: the largest step at which every zone holds its ships. Worked out afresh on every draw from the map's size,
// its zoom and the ships, never from the last draw, so it cannot step up and down from one draw to the next.
const SHRINK = [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55, 0.5];
export function fitShips(shown) {
  const by = Object.entries(zonesOf(shown));
  let G = null;
  for (const s of SHRINK) {
    G = geo(s);
    if (by.every(([z, l]) => zoneGrid(G, z, l.length).fits)) break;
  }
  return G;
}
// Each shown ship's slot (S.pos[key] = { u, v, zone, lw, hidden }) and each full zone's "+N more" (S.more). A pure function
// of the geometry and the ships: the same input gives the same positions.
export function packZones(G, shown) {
  S.blkTop = 0;
  S.more = {};
  for (const [z, list] of Object.entries(zonesOf(shown))) {
    const Z = zoneGrid(G, z, list.length);
    const n = list.length;
    const slots = Math.min(n, Z.cap), draw = n > Z.cap ? Z.cap - 1 : n;
    const cols = Math.max(1, Math.min(slots, Z.colsMax)), rows = Math.ceil(slots / cols);
    const cellW = Z.Wd / cols, cellH = z === "blocked" ? Z.chh : Math.max(Z.chh, Z.Hd / rows);
    const lw = Math.max(40, Math.min(Math.max(G.lw, 170), Math.floor(cellW) - 6)); // a label never runs into the next slot or zone
    if (z === "blocked") S.blkTop = rows * Z.chh;
    list.sort(byRank);
    const at = (i) => {
      const c = i % cols, r = Math.floor(i / cols);
      const inRow = r === rows - 1 ? slots - cols * (rows - 1) : cols;
      return [(Z.x0 * G.iw + (c + 0.5 + (cols - inRow) / 2) * cellW) / G.iw, (Z.y0 * G.ih + r * cellH + Z.top + G.gh) / G.ih];
    };
    list.forEach((f, i) => {
      if (i >= draw) { S.pos[f.key] = { u: 0, v: 0, zone: z, lw, hidden: true }; return; }
      const [u, v] = at(i);
      S.pos[f.key] = { u, v, zone: z, lw, hidden: false };
    });
    if (draw < n) { const [u, v] = at(draw); S.more[z] = { u, v, lw, list: list.slice(draw) }; }
  }
}
// The map re-reads the fleet every 6 s while it is shown. Nothing else redraws it on a timer.
function ensureTick(cx) {
  if (Date.now() - S.lastTick < 3000) return;
  S.lastTick = Date.now();
  const mine = claimJob("map.tick");
  let task = null;
  task = cx.timer.every(1000, (cx) => {
    if (!mine() || view().kind !== "map") { if (mine()) S.lastTick = 0; try { task?.cancel(); } catch {} return; }
    S.lastTick = Date.now();
    if (!liveWaiting() && Date.now() - S.at > (liveUsable() ? 1500 : 6000) && !busy(S)) refresh(cx);
  });
}

// ------------------------------------------------------------ geometry
export function geo(shrink = 1) {
  const W = Math.max(200, S.W || 1000), H = Math.max(200, S.H || 700);
  // The map fills the whole view (the picture is stretched to it); zoom enlarges it from there.
  const iw = W * S.zoom, ih = H * S.zoom;
  const axis = (V, size, c, pan) => (size <= V ? (V - size) / 2 : clamp(V / 2 - c * size + pan, V - size, 0));
  const ox = axis(W, iw, FOCUS[0], S.pan.x), oy = axis(H, ih, FOCUS[1], S.pan.y);
  S.pan.x = iw <= W ? 0 : ox - (W / 2 - FOCUS[0] * iw);
  S.pan.y = ih <= H ? 0 : oy - (H / 2 - FOCUS[1] * ih);
  const g = Math.round(clamp(Math.min(iw / IW, ih / IH) * 40 * shrink, 20, 72));
  return { W, H, iw, ih, ox, oy, g, gh: Math.round(g * 1.225), lw: Math.round(clamp(g * 2.1, 80, 150)) };
}
// A Commander's short id ("cmd-p1.ss2.sh1.t16" -> "P1.2.1 T16"), as every list has it: without the Space Station and the Ship two
// agents of one Planet read the same (task P30.SS2.SH2.T3). The full name stays in the tooltip and ship card.
export const mapShipName = (name) => shortAgentName(name);
const shipNo = (name, n = 4) => [...String(name)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % n;
// An agent is a Federation ship, a fighter a Klingon one; the same name always gets the same ship.
const isFighter = (a) => /fighter/i.test(String(a?.role ?? ""));
const ghostImg = (a, sleepy) => barPicture(`ships/${isFighter(a) ? "kli" : "fed"}-${shipNo(a?.name)}-${sleepy ? "sleep" : "awake"}.png`);
// A blocked target: a task is a Dominion or Romulan warship, a work item held for the owner a smaller raider.
const targetImg = (key, item) => barPicture(`ships/${item ? `item-${shipNo(key, 5)}` : `task-${shipNo(key, 3)}`}.png`);
const alpha = (c, a) => (typeof c === "string" && c.length === 7 ? `${c}${a}` : c);
// Pointer positions arrive in window units, the map is drawn in units scaled by the app zoom.
export const appZoom = () => { try { return Number(settings()?.zoom) || 1; } catch { return 1; } };
export const toMap = (ev) => { const zm = appZoom(); return { lx: (ev?.local_position?.x ?? 0) / zm, ly: (ev?.local_position?.y ?? 0) / zm }; };
function zoneAt(u, v) {
  for (const z of ZONE_ORDER) {
    const [x0, y0, x1, y1] = ZONES[z].cell;
    if (u >= x0 && u <= x1 && v >= y0 && v <= y1) return z;
  }
  return null;
}
function ghostAt(G, lx, ly, except) {
  let best = null, bd = G.g * 0.9;
  for (const f of S.facts) {
    if (f.key === except) continue;
    const p = S.pos[f.key];
    if (!p || p.hidden) continue; // a ship behind "+N more" is not on the map
    const x = G.ox + p.u * G.iw, y = G.oy + p.v * G.ih - G.gh / 2;
    const d = Math.hypot(x - lx, y - ly);
    if (d < bd) { bd = d; best = f; }
  }
  return best;
}

// ------------------------------------------------------------ actions
const factByKey = (key) => S.facts.find((f) => f.key === key) ?? null;
function select(key, cx) {
  S.sel = key; S.kb = key ?? S.kb;
  cx?.notify?.();
}
export function chatWith(f, cx) {
  const go = () => setShared("mp.chatGo", { name: f.p.loose ? null : f.a.name, text: f.p.loose ? "" : `@${f.a.name} `, at: Date.now() });
  if (shared("mp.project") !== f.p.slug) { setShared("mp.project", f.p.slug); cx.timer.after(900, () => go()); } else go();
}
const assign = (f) => openForm("task-add", { project: f.p.slug, for: f.a.name });
const openPage = (f) => openAgentPage(f.p.slug, f.a.name, f.p.loose ? "agents" : "projects");
const ownKind = (f) => projectKind(f.p) === "real";
const isFm = (f) => projectKind(f.p).startsWith("fm-");
const whoRuns = (f) => (isFm(f) ? `firstmate${f.p.fmMachine || f.a.machine ? ` on ${f.a.machine ?? f.p.fmMachine}` : ""}` : "its Herdr space");
function cannotStart(f) {
  if (ownKind(f) || isFm(f)) return null;
  return isFm(f)
    ? `${f.a.name} is a firstmate worker and has ended. firstmate starts its workers (a new one per task); ask firstmate in its space to run it again.`
    : `${f.a.name}'s terminal in the Herdr space ${f.p.name} has ended. Open that space and start an agent in a new tab.`;
}
function cannotHandOver(f) {
  if (ownKind(f)) return null;
  return isFm(f) ? "firstmate assigns its workers' tasks; hand-over is for Fleet-View projects. Ask firstmate in its space to move the task."
    : `${f.p.name} is a plain Herdr space: it has no task list to hand over.`;
}
function startStop(f, cx, what = f.live ? "stop" : "start") {
  if (demo()) { toast(`${what === "stop" ? "Stopped" : "Started"} ${f.a.name}`, "Demo mode: nothing was changed.", "success"); return; }
  if (what === "stop") {
    if (!f.live) { say(`${f.a.name} is ${says(f).toLowerCase()}`, "It has no running terminal.", "info"); return; }
    if (ownKind(f)) markManualStop(f.p.slug, f.a.name);
    working(`Stopping ${f.a.name} on ${machineShort(f.mach)}…`);
    cx.spawn(async (cx) => {
      const err = await stopAgentTerminal(f.p, f.a.name, f.live);
      if (err) say(`Could not stop ${f.a.name}`, err, "error", { live: f.live });
      else say(`Stopped ${f.a.name}`, ownKind(f) ? "It moves to the Mothball Yard." : `Its terminal${f.live.remote ? ` (${hcAddress(f.p, f.a.name, f.live)})` : ""} was ended; ${whoRuns(f)} sees it as finished. It moves to the Mothball Yard.`, "success");
      fmRefresh();
      await cx.sleep(1500);
      refresh(cx);
    });
    return;
  }
  if (f.live) { say(`${f.a.name} is already running`, "", "info"); return; }
  if (isFm(f)) { askStart(f, "pressed Start on the agent map"); return; }
  const why = cannotStart(f);
  if (why) { say(`Cannot start ${f.a.name} from here`, why, "info"); return; }
  resetRestarts(f.p.slug, f.a.name);
  if (startAgent(f.p, f.a)) say(`Starting ${f.a.name}`, "It moves to the Neutral Zone once its terminal is up.", "success");
  else say(`${f.a.name} was not started`, "See the message in the corner for why.", "info");
  cx.timer.after(1500, (cx) => refresh(cx));
}
function ask(text, sub, label, go, danger = false) { S.confirm = { text, sub, label, go, danger }; }
function say(title, body, level = "info", opts) { toast(title, body, level, opts); S.result = { title, body: body ?? "", level, at: Date.now() }; }
const working = (title) => { S.result = { title, body: "Working on it…", level: "busy", at: Date.now() }; };
function askStart(f, note) {
  const r = f.a.startReq;
  if (r?.state === "pending") { say(`Start already requested for ${f.a.name}`, `Sent to firstmate at ${reqTime(r)}; it has not answered yet.`, "info"); return; }
  ask(`Ask firstmate to start ${f.a.name}?`, `Sends firstmate${f.p.fmMachine ? ` on ${f.p.fmMachine}` : ""} a start request; firstmate decides and starts it.`, "Send request", (cx) =>
    { working(`Sending a start request for ${f.a.name} to firstmate…`); cx.spawn(async (cx) => { const o = await askFirstmateStart(f.p, f.a, note); S.result = { title: o.title, body: o.body ?? "", level: o.level, at: Date.now() }; refresh(cx); }); });
}
async function sayDo(slug, to, text, ok) {
  if (demo()) { say(ok, "Demo mode: nothing was changed.", "success"); return; }
  const r = await fleetSay(slug, to, text);
  if (!r.ok) say(r.refused ? "Not available for this project" : `Failed: ${ok.toLowerCase()}`, r.err || "The engine gave no reason.", r.refused ? "info" : "error");
  else say(ok, "", "success");
}
async function hpDo(args, opts, ok) {
  if (demo()) { say(ok, "Demo mode: nothing was changed.", "success"); return true; }
  const r = await hp(args, opts);
  if (!r.ok) say(r.refused ? "Not available for this project" : `Failed: ${ok.toLowerCase()}`, r.err || "The engine gave no reason.", r.refused ? "info" : "error");
  else say(ok, "", "success");
  return r.ok;
}
function resume(f) {
  if (ownKind(f)) {
    return ask(`Ask ${f.a.name} to resume its tasks?`, "Sends it a message in the project chat.", "Send", (cx) =>
      cx.spawn(async () => sayDo(f.p.slug, f.a.name, `Please resume your tasks (fleetctl task list).`, `Asked ${f.a.name} to resume`)));
  }
  if (f.word === "asks") {
    say(`${f.a.name} is waiting for your answer`, `Click the toast to open its terminal and answer${isFm(f) ? " (or answer under Decisions)" : ""}.`, "info", { live: f.live });
    return;
  }
  const line = "Please carry on with your task.";
  ask(`Ask ${f.a.name} to carry on?`, `Types "${line}" into its terminal${f.live?.remote ? ` (${hcAddress(f.p, f.a.name, f.live)})` : ""}.`, "Send", (cx) => {
    working(`Typing "${line}" into ${f.a.name}'s terminal on ${machineShort(f.mach)}…`);
    cx.spawn(async (cx) => {
      const err = await sendToAgent(f.p, f.a.name, f.live, line);
      if (err) say(`Could not reach ${f.a.name}`, err, "error", { live: f.live }); else say(`Asked ${f.a.name} to carry on`, `Typed into its terminal on ${machineShort(f.mach)}. Click the toast to watch it.`, "success", { live: f.live });
      await cx.sleep(1500);
      refresh(cx);
    });
  });
}
function drop(G, f, d, cx) {
  const other = ghostAt(G, d.lx, d.ly, f.key);
  const zone = zoneAt(d.u, d.v);
  if (other) {
    if (other.p.slug !== f.p.slug) say("Different projects", `${f.a.name} and ${other.a.name} are not in the same project.`, "info");
    else if (cannotHandOver(f)) say("No hand-over here", cannotHandOver(f), "info");
    else if (!f.cur) say(`${f.a.name} has no current task`, "Nothing to hand over.", "info");
    else if (!engineHas("task", "handoff")) say("No hand-over here", "fleetctl has no hand-over command yet.", "info");
    else ask(`Hand #${f.cur.id} ${f.cur.title} to ${other.a.name}?`, `${f.a.name} → ${other.a.name} · with a handoff note, ack requested`, "Hand over", (cx) =>
      cx.spawn(async (cx) => {
        const note = `Handed over from ${f.a.name} by the human (Agent map).`;
        // Kept as his order, so fleetctl knows it is, whichever terminal started this window (task P21.SS2.SH1.T2).
        const input = demo() ? null : await keepInput({ kind: "handoff", where: f.p.slug, to: other.a.name, task: String(f.cur.id), text: note }).catch(() => null);
        const ok = await hpDo(["task", "handoff", String(f.cur.id)], { p: f.p.slug, to: other.a.name, as: "ty", note, ...(input ? { input } : {}) }, `#${f.cur.id} handed to ${other.a.name}`);
        if (input) { if (ok) sentOk(input); else sentSuperseded(input, "the task was not handed over"); }
        refresh(cx);
      }));
  } else if (zone === "idle") {
    if (!f.live) say(`${f.a.name} is ${says(f).toLowerCase()}`, "It has no running terminal.", "info");
    else ask(`Stop ${f.a.name}?`, ownKind(f) ? (f.cur ? `It is on #${f.cur.id} ${f.cur.title}; the task stays assigned.` : "Stopping closes its terminal.")
      : `Ends its terminal${f.live.remote ? ` ${hcAddress(f.p, f.a.name, f.live)}` : ""}; ${whoRuns(f)} sees it as finished.`, "Stop", (cx) => startStop(f, cx, "stop"), true);
  } else if (zone === "working") {
    if (!f.live && isFm(f)) askStart(f, "dragged to the Neutral Zone on the agent map");
    else if (!f.live) {
      const why = cannotStart(f);
      if (why) say(`Cannot start ${f.a.name} from here`, why, "info");
      else ask(`Start ${f.a.name}?`, nextTask(f.p, f.a.name) ? `Next up: #${nextTask(f.p, f.a.name).id} ${nextTask(f.p, f.a.name).title}` : "It reads its tasks and inbox first.", "Start", (cx) => startStop(f, cx, "start"));
    } else if (f.state === "working") say(`${f.a.name} is already working`, "Click the toast to watch its terminal.", "info", { live: f.live });
    else resume(f);
  } else say("Nothing happens there", "Drop on the Neutral Zone to start or resume, the Mothball Yard to stop, or on another ship to hand over the task.", "info");
  cx.notify(); // the ship goes back to its slot on this draw
}

// ------------------------------------------------------------ keys (workspace.js onKey)
export function mapKey(e, cx) {
  const k = e.key, m = e.modifiers ?? {};
  if (k === "escape") {
    if (S.confirm) { S.confirm = null; return true; }
    if (S.sel) { S.sel = null; return true; }
    if (S.assimSel) { S.assimSel = null; return true; }
    if (S.blList) { S.blList = false; return true; }
    if (S.pastOpen) { S.pastOpen = false; return true; }
    if (S.moreOpen) { S.moreOpen = null; return true; }
    if (S.legend) { S.legend = false; return true; }
    return false;
  }
  if (S.confirm && k === "enter") { const c = S.confirm; S.confirm = null; c.go(cx); return true; }
  const list = S.facts.filter(inFilter).map((f) => f.key);
  if (!list.length) return false;
  const i = list.indexOf(S.sel ?? S.kb);
  const step = (d) => {
    const j = i < 0 ? (d > 0 ? 0 : list.length - 1) : (i + d + list.length) % list.length;
    S.kb = list[j]; if (S.sel) S.sel = list[j];
    return true;
  };
  if (k === "tab") return step(m.shift ? -1 : 1);
  if (k === "right" || k === "down" || k === "j" || k === "l") return step(1);
  if (k === "left" || k === "up" || k === "k" || k === "h") return step(-1);
  if (k === "enter") { if (S.sel) { const f = factByKey(S.sel); if (f) openPage(f); } else S.sel = S.kb ?? list[0]; return true; }
  const f = S.sel ? factByKey(S.sel) : null;
  if (!f) return false;
  if (k === "c") { chatWith(f, cx); return true; }
  if (k === "t" && engineHas("task", "assign")) { assign(f); return true; }
  if (k === "o") { openPage(f); return true; }
  return false;
}

// ------------------------------------------------------------ pieces
const stopDown = (_e, cx) => cx.stop_propagation();
function panel(t) {
  return h_flex().rounded(T.r.panel).bg(alpha(t.surface, "eb")).border_1().border_color(t.border).shadow_md();
}
function ghostEl(t, G, f, dropOn) {
  const p = S.pos[f.key];
  const dragging = S.drag?.moved && S.drag.key === f.key;
  const u = dragging ? S.drag.u : p.u, v = dragging ? S.drag.v : p.v;
  const sel = S.sel === f.key, kb = !S.sel && S.kb === f.key;
  const dim = !inFilter(f);
  const sleepy = f.state === "stopped";
  const c = STATE_C[f.state];
  const { g, gh } = G;
  const req = f.a.startReq;
  const reqTxt = req ? (req.state === "refused" ? "start refused" : `start requested ${reqTime(req)}`) : "";
  const tip = `${f.a.name} · ${f.p.loose ? "loose agent" : f.p.name} · on ${f.mach ?? "this computer"}${f.tool ? ` · ${f.tool}` : ""}\n${says(f)}: ${f.why}${req ? ` · ${reqTxt}${req.reason ? `: ${req.reason}` : ""}` : ""}`;
  const ring = div().absolute().left(-Math.round(g * 0.12)).top(gh - Math.round(g * 0.2)).w(Math.round(g * 1.24)).h(Math.round(g * 0.34)).rounded_full();
  let shadow;
  if (f.state === "working") shadow = ring.bg(alpha(OK, "88")).border_1().border_color(OK).when(moving(), (e) => e.loop("opacity", { from: 0.35, to: 1, period: 1400 }));
  else if (f.state === "waiting") shadow = ring.bg(alpha(WARN, "33")).border_2().border_color(WARN);
  else if (f.state === "blocked") shadow = ring.bg(alpha(BAD, "55")).border_2().border_color(BAD);
  else if (f.state === "review") shadow = ring.bg(alpha(INFO, "44")).border_1().border_color(INFO);
  else shadow = ring.bg("#00000055");
  const bubble = (txt, bg, fg = "#ffffff") => h_flex().absolute().top(-Math.round(g * 0.32)).left(Math.round(g * 0.72)).size(Math.round(clamp(g * 0.42, 14, 22))).rounded_full()
    .items_center().justify_center().bg(bg).border_1().border_color("#1b2824").text_size(T.text.xs).font_semibold().text_color(fg).child(txt);
  const labelW = p.lw ?? G.lw; // the slot's width: never wider than its cell
  // In a full zone the machine stands on the second line: beside it every name was cut to "P21…" (task P30.SS2.SH2.T3).
  const narrow = labelW < 140;
  // No animated left/top and no bob: a ship is drawn exactly at its slot. (A native left/top transition kept ships showing
  // an earlier layout's positions after every resize and refresh, and the bob and the bouncing "!" moved them on every frame.)
  const el = div().id(`mp-map-g-${f.key}`).absolute().left(Math.round(G.ox + u * G.iw - g / 2)).top(Math.round(G.oy + v * G.ih - gh)).w(g).h(gh)
    .cursor_pointer().tooltip(tip)
    .when(Boolean(dim), (e) => e.opacity(0.28))
    .on_mouse_down("left", (ev, _cx) => { S.drag = { key: f.key, x: ev.position.x, y: ev.position.y, t: Date.now(), moved: false }; })
    .on_click((_e, cx) => { if (S.drag?.moved) return; S.drag = null; select(S.sel === f.key ? null : f.key, cx); })
    .on_hover((h, _cx) => { if (h) S.hover = f.key; else if (S.hover === f.key) S.hover = null; })
    .child(shadow)
    .when(sel || kb || dropOn, (e) => e.child(div().absolute().left(-Math.round(g * 0.2)).top(gh - Math.round(g * 0.26)).w(Math.round(g * 1.4)).h(Math.round(g * 0.46)).rounded_full()
      .border_2().border_color(dropOn ? "#ffffff" : t.accent)))
    .child(div().absolute().left(0).top(0).w(g).h(gh)
      .when(sleepy, (e) => e.opacity(0.6))
      .child(image(ghostImg(f.a, sleepy)).w(g).h(gh)))
    .when(Boolean(req), (e) => e.child(h_flex().absolute().top(gh + 20).left(Math.round((g - labelW) / 2)).w(labelW).justify_center()
      .child(div().h(15).px(T.sp.sm).rounded(T.r.chip).bg(req.state === "refused" ? alpha(BAD, "dd") : alpha(INFO, "dd")).text_size(T.text.micro).text_color("#ffffff").child(reqTxt))))
    .when(f.state === "waiting", (e) => e.child(bubble("!", WARN)))
    .when(f.state === "blocked", (e) => e.child(bubble("!", BAD)))
    .when(sleepy, (e) => e.child(div().absolute().top(-Math.round(g * 0.3)).left(Math.round(g * 0.7)).text_size(T.text.sm).font_semibold().text_color("#e8efe9")
      .when(moving(), (e) => e.loop("opacity", { from: 0.2, to: 1, period: 2400 })).child("z z")))
    .child(h_flex().absolute().top(gh + 2).left(Math.round((g - labelW) / 2)).w(labelW).justify_center()
      .child(h_flex().max_w(labelW).h(16).px(narrow ? 2 : T.sp.sm).gap(T.sp.xs).items_center().rounded(T.r.chip).bg(sel ? t.accent : "#0d1410cc")
        .when(!narrow, (e) => e.child(div().flex_none().size(T.dot).rounded_full().bg(c)))
        .child(div().min_w(0).truncate().text_size(narrow ? T.text.micro : T.text.xs).font_medium().text_color(sel ? t.accent_foreground : "#eef3ee").child(mapShipName(f.a.name)))
        .when(!narrow, (e) => e.child(machineChip(t, f.mach, T.text.micro))))
      .when(!req, (e) => e.child(h_flex().absolute().top(16).left(0).w(labelW).gap(T.sp.xs).items_center().justify_center()
        .when(narrow, (e) => e.child(div().flex_none().child(machineChip(t, f.mach, T.text.micro))))
        .child(div().min_w(0).whitespace_normal().text_center().text_size(T.text.micro).text_color("#c9d4cc")
        // What it does comes first. A long line wraps under the ship (task P30.SS2.SH3.T3).
        .child([f.state === "blocked" ? "Task blocked" : f.word === "working" && !f.say ? null : says(f).toLowerCase(), f.tool, shownTags(f.p.slug, f.a, f.live)?.model].filter(Boolean).join(" · "))))));
  return el;
}
// REA: a sector kept for a feature still to come. The Borg cube marks it; no ship is placed there yet.
// Each sector's frame: a darkened, bordered panel in its colour, with a gap to the next, so the six never run together.
// Each sector has its own picture (icons/.bar/sectors/, cut from the old one-piece map), drawn to cover its frame.
const SEC_PIC = { idle: [640, 370], working: [640, 370], waiting: [640, 370], blocked: [640, 370], review: [440, 400], rea: [640, 540] };
function frames(G, dropZone) {
  return Object.entries(ZONES).map(([z, Z]) => {
    const [x0, y0, x1, y1] = Z.cell;
    const hot = dropZone === z;
    const w = Math.round((x1 - x0) * G.iw), h = Math.round((y1 - y0) * G.ih);
    const [pw, ph] = SEC_PIC[z];
    const k = Math.max(w / pw, h / ph), iw = Math.round(pw * k), ih = Math.round(ph * k);
    return div().id(`mp-map-cell-${z}`).absolute().left(Math.round(G.ox + x0 * G.iw)).top(Math.round(G.oy + y0 * G.ih))
      .w(w).h(h).rounded(T.r.panel).overflow_hidden().bg("#05080c")
      .child(image(barPicture(`sectors/${z}.jpg`)).absolute().left(Math.round((w - iw) / 2)).top(Math.round((h - ih) / 2)).w(iw).h(ih))
      .child(div().absolute().left(0).top(0).w(w).h(h).rounded(T.r.panel).bg(hot ? alpha(Z.color, "26") : "#00000026")
        .border_2().border_color(alpha(Z.color, hot ? "ff" : "aa")));
  });
}
// The words the sector says about itself: "Planned · coming later" goes once doctor reports REA installed here.
export const reaMeaning = (assim = S.assim) => assim?.sector?.meaning ?? ZONES.rea.meaning;
export const cubeKey = (a) => `${a.fleet}/${a.project}/${a.id}`;
// Task P8.SS1.SH1.T65: each Assimilation is a Borg cube (lit until it is done), each of its Species a Borg sphere under it
// (icons/.bar/borg-sphere.png; lit while its Scan runs or waits, dimmed once its report is in or it was dropped, ringed red
// while paused). A cube opens the Assimilation's page, a sphere its Species tab.
export const sphereLit = (s) => { const st = String(s?.scan?.state ?? "").toLowerCase(); return !["done", "review", "report in", "dropped", "continued", "skipped", "paused", "failed", "declined", "blocked"].includes(st); };
/** The room a cube's name gets in a cell `cw` wide: as wide as the cell allows, and high enough for the longest name whole. */
export function cubeName(cw, list) {
  const w = Math.round(Math.min(cw - 6, 260)), longest = Math.max(0, ...list.map((a) => String(a?.title ?? "").length));
  // About 6.5 px a letter; words wrap early, so a name of several lines is given one more.
  const lines = Math.ceil((longest * 6.5) / Math.max(1, w));
  return { w, h: 14 * Math.max(1, lines > 1 ? lines + 1 : lines) };
}
function borgSector(t, G, list) {
  const [x0, y0, x1, y1] = ZONES.rea.rect;
  const w = (x1 - x0) * G.iw, h = (y1 - y0) * G.ih;
  const L = Math.round(G.ox + x0 * G.iw), Tp = Math.round(G.oy + y0 * G.ih);
  const cols = clamp(Math.ceil(Math.sqrt(list.length * (w / h))), 1, list.length), rows = Math.ceil(list.length / cols);
  const cw = w / cols, ch = h / rows;
  const name = cubeName(cw, list);
  const s = Math.round(clamp(Math.min(cw * 0.5, (ch - 16 - name.h) * 0.6), 20, 96));
  return div().id("mp-map-rea").absolute().left(0).top(0).size_full()
    .children(list.map((a, i) => {
      const c = i % cols, r = Math.floor(i / cols), key = assimKey(a);
      const lit = !["done", "stopped"].includes(stageKey(a.stage));
      const sp = arr(a.species);
      const bw = Math.min(cw - 6, 170);
      const ss = Math.round(clamp(Math.min((bw - 4) / Math.max(1, Math.min(sp.length, 5)) - 4, s * 0.6), 14, 48));
      return v_flex().id(`mp-map-cube-${i}`).absolute().left(Math.round(L + c * cw + (cw - name.w) / 2)).top(Math.round(Tp + r * ch + Math.max(0, (ch - s - ss - 20 - name.h) / 2)))
        .w(name.w).items_center().on_mouse_down("left", stopDown)
        .child(div().id(`mp-map-cube-${i}-c`).relative().w(s).h(s).cursor_pointer().opacity(lit ? 1 : 0.35)
          .tooltip(`Assimilation: ${a.title}
${stageLabel(a.stage)} · ${a.project} · ${fleetLabel(a.fleet)}
Click to open it`)
          .on_click(() => openAssimilations(key))
          .when(lit, (e) => e.child(div().absolute().left(-4).top(-4).w(s + 8).h(s + 8).rounded(T.r.chip).border_2().border_color("#5fbf7a").when(moving(), (e) => e.loop("opacity", { from: 0.3, to: 1, period: 1600 }))))
          .child(image(barPicture("borg-cube.png")).w(s).h(s)))
        .child(h_flex().mt(4).gap(4).justify_center().flex_wrap().max_w(bw).children(sp.map((x, j) => {
          const on = sphereLit(x), paused = scanTone(x?.scan?.state) === "bad";
          return div().id(`mp-map-cube-${i}-s${j}`).relative().w(ss).h(ss).cursor_pointer().opacity(on ? 1 : 0.35)
            .tooltip(`Species: ${x.name}
${x.path}
on ${x.sector} · Scan ${scanLabel(x?.scan?.state).toLowerCase()}
Click to open it`)
            .on_click(() => openAssimilations(key, `species:${x.name}`))
            .when(on, (e) => e.child(div().absolute().left(-2).top(-2).w(ss + 4).h(ss + 4).rounded_full().border_1().border_color("#5fbf7a").when(moving(), (e) => e.loop("opacity", { from: 0.3, to: 1, period: 1600 }))))
            .when(paused, (e) => e.child(div().absolute().left(-2).top(-2).w(ss + 4).h(ss + 4).rounded_full().border_2().border_color("#e5484d")))
            .child(image(barPicture("borg-sphere.png")).w(ss).h(ss));
        })))
        .child(div().w(name.w).mt(2).text_center().whitespace_normal().text_size(T.text.micro).text_color("#c9d4cc").child(a.title));
    }));
}
export function reaSector(t, G) {
  const borg = arr(assimState().list);
  if (borg.length) return borgSector(t, G, borg);
  // Task P10.SS1.SH1.T93: the cubes in one order on every machine (by machine, project and id), not this machine's first.
  const list = [...arr(S.assim?.assimilations)].sort((a, b) => fleetLabel(a.fleet).localeCompare(fleetLabel(b.fleet)) || String(a.project).localeCompare(String(b.project)) || String(a.id).localeCompare(String(b.id)));
  const [x0, y0, x1, y1] = ZONES.rea.rect;
  const w = (x1 - x0) * G.iw, h = (y1 - y0) * G.ih;
  if (list.length) {
    const L = Math.round(G.ox + x0 * G.iw), Tp = Math.round(G.oy + y0 * G.ih);
    const cols = clamp(Math.ceil(Math.sqrt(list.length * (w / h))), 1, list.length), rows = Math.ceil(list.length / cols);
    const cw = w / cols, ch = h / rows, name = cubeName(cw, list), s = Math.round(clamp(Math.min(cw * 0.7, ch - 20 - name.h), 24, 110));
    return div().id("mp-map-rea").absolute().left(0).top(0).size_full()
      .children(list.map((a, i) => {
        const c = i % cols, r = Math.floor(i / cols), sel = S.assimSel === cubeKey(a);
        // The click goes by what is chosen at the press, not at the draw (task P30.SS2.SH1.T14).
        return v_flex().id(`mp-map-cube-${i}`).absolute().left(Math.round(L + c * cw + (cw - name.w) / 2)).top(Math.round(Tp + r * ch + Math.max(0, (ch - s - 16 - name.h) / 2)))
          .w(name.w).items_center().cursor_pointer().on_mouse_down("left", stopDown)
          .tooltip(`Assimilation: ${a.title}
${a.state}${a.lit ? "" : " (dimmed)"}
Click to open it`)
          .on_click((_e, cx) => { S.assimSel = S.assimSel === cubeKey(a) ? null : cubeKey(a); if(S.assimSel) { S.pastOpen = false; S.moreOpen = null; } cx.notify(); })
          .child(div().relative().w(s).h(s).opacity(a.lit ? 1 : 0.35)
            .when(a.lit, (e) => e.child(div().absolute().left(-4).top(-4).w(s + 8).h(s + 8).rounded(T.r.chip).border_2().border_color("#5fbf7a").when(moving(), (e) => e.loop("opacity", { from: 0.3, to: 1, period: 1600 }))))
            .child(image(barPicture("borg-cube.png")).w(s).h(s)))
          .child(div().w(name.w).mt(2).text_center().whitespace_normal().text_size(T.text.micro).text_color(sel ? "#ffffff" : "#c9d4cc").child(a.title));
      }));
  }
  const s = Math.round(Math.min(w, h) * 0.85);
  return div().id("mp-map-rea").absolute().left(Math.round(G.ox + x0 * G.iw + (w - s) / 2)).top(Math.round(G.oy + y0 * G.ih + (h - s) / 2)).w(s).h(s)
    .opacity(0.85).tooltip(`REA: ${reaMeaning().toLowerCase()}\nNo Assimilation yet.`)
    .child(image(barPicture("borg-cube.png")).w(s).h(s));
}
const assimOpen = () => arr(S.assim?.assimilations).find((a) => cubeKey(a) === S.assimSel) ?? null;
// An Assimilation's own screen: program, feature, machine, project and state, then its report, or plainly "no report yet".
export function assimilationRows(a) {
  return [["Program", a.program], ["Feature", a.feature], ["Machine", a.machine ?? "not chosen"], ["Project", a.project], ["State", a.state + (a.status ? ` (plan status: ${a.status})` : "")]];
}
function assimilationScreen(t, G, a) {
  const W = 420;
  return v_flex().id("mp-map-assim").absolute().right(T.sp.lg).top(T.sp.lg + T.h.btn + 36).w(W).max_h(Math.max(200, G.H - 120)).p(T.sp.md).gap(T.sp.sm)
    .rounded(T.r.panel).bg(alpha(t.surface, "f8")).border_1().border_color("#5fbf7a").shadow_lg()
    .on_mouse_down("left", stopDown).on_scroll_wheel((_e, cx) => cx.stop_propagation())
    .child(h_flex().items_center().gap(T.sp.sm)
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.base).font_semibold().child(`Assimilation: ${a.title}`))
      .child(iconButton(t, "mp-map-assim-x", "x", (_e, cx) => { S.assimSel = null; cx.notify(); }, "Close", { size: 20 })))
    .children(assimilationRows(a).map(([k, v], i) => h_flex().id(`mp-map-assim-r${i}`).gap(T.sp.sm)
      .child(div().flex_none().w(70).text_size(T.text.xs).text_color(t.dim).child(k))
      .child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.xs).text_color(t.foreground).child(String(v)))))
    .child(div().text_size(T.text.xs).font_medium().text_color(t.dim).child("Report"))
    .child(v_flex().id("mp-map-assim-report").overflow_y_scrollbar().max_h(Math.max(100, G.H - 360)).p(T.sp.sm).rounded(T.r.ctrl).bg(t.surface).border_1().border_color(t.border)
      .child(div().whitespace_normal().text_size(T.text.xs).text_color(a.report ? t.foreground : t.muted).child(a.report ?? "no report yet")));
}
// A sector sign stays inside its sector's own header strip (above Z.rect[1], the ship grid) at every zoom so
// zooming in never shoves the sign down onto the ships in Spacedock or Neutral Zone.
export function signPos(G, Z) {
  return { x: Math.round(G.ox + Z.sign[0] * G.iw), y: Math.round(G.oy + Z.sign[1] * G.ih) };
}
/**
 * What the REA sign adds while no cube is drawn: an empty zone looked like "no Assimilation" before the list was read
 * (task P30.SS2.SH2.T1). The Map starts no program for them; a click opens their page, which reads this machine's.
 */
export function reaSaid() {
  if (arr(assimState().list).length || arr(S.assim?.assimilations).length) return "";
  return { reading: "not read yet", failed: "could not be read" }[assimListState().is] ?? "";
}
function signs(t, G, counts, dropZone) {
  return Object.entries(ZONES).map(([z, Z]) => {
    const n = z === "blocked" ? (counts.blockedTasks ?? 0) : counts[z] ?? 0;
    // Its ships and its Tasks apart: read as one number they were no part of "All". And the ships drawn that no figure counts.
    const ships = z === "blocked" ? counts[z] ?? 0 : 0, off = counts.off?.[z] ?? 0;
    const said = [n > 0 ? `${n}${z === "blocked" ? `${counts.blockedLeast ?? ""} Task${n === 1 ? "" : "s"}` : ""}` : "", ships ? `${ships} ship${ships === 1 ? "" : "s"}` : "", off ? `+${off} not counted` : "", z === "rea" ? reaSaid() : ""].filter(Boolean).join(" · ");
    const hot = dropZone === z;
    const { x, y } = signPos(G, Z);
    return h_flex().id(`mp-map-sign-${z}`).absolute().left(x - 130).top(y - 11).w(260).justify_center()
      .child(h_flex().h(22).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).bg(hot ? alpha(Z.color, "ee") : "#0d1410d0")
        .border_1().border_color(hot ? "#ffffff" : alpha(Z.color, "aa"))
        .tooltip(`${Z.place}: ${(z === "rea" ? reaMeaning() : Z.meaning).toLowerCase()}${z === "working" ? "\nDrop a ship here to start it" : z === "idle" ? "\nDrop a ship here to stop it" : z === "blocked" ? "\nEach blocked task is drawn here. Click for the list" : z === "rea" ? "\nEach Assimilation is a cube, each Species a sphere. Click for the Assimilations view" : ""}`)
        .when(z === "blocked", (e) => e.cursor_pointer().on_mouse_down("left", stopDown).on_click((_e, cx) => { S.blList = !S.blList; cx.notify(); }))
        .when(z === "rea", (e) => e.cursor_pointer().on_mouse_down("left", stopDown).on_click(() => openAssimilations()))
        .child(div().flex_none().size(T.dot).rounded_full().bg(hot ? "#ffffff" : Z.color))
        .child(div().text_size(T.text.xs).font_medium().text_color("#eef3ee").child(Z.place))
        .when(Boolean(said), (e) => e.child(div().text_size(T.text.xs).text_color(hot ? "#ffffff" : "#b9c4bb").child(said))));
  });
}
// Every filter chip names the machine its spacedock is on, so "FleetCommand · Mac" and "FleetCommand · PC" are never
// two identical chips. Task P10.SS1.SH1.T93: on every machine (the viewing machine's own chips went unnamed, so the
// chips read differently on each machine).
export function chipLabel(p, _named = []) {
  const mach = machineShort(p?.local === false ? (p?.fleet ?? p?.fmMachine ?? null) : null);
  return `${p?.name ?? ""} · ${mach}`;
}
// The chips count as the bar and the zones do: an ended ship still docked with its finished Task is drawn and in no figure.
// The project list (top left) and the counts box (top right) never cover each other (task P30.SS1.SH1.T93): where a
// window of width `W` has no room for both, the counts go to the bottom left.
export function mapTop(W, countsW) {
  const beside = W - countsW - 3 * T.sp.lg;
  const countsBelow = beside < 240;
  return { countsBelow, chipsMax: countsBelow ? Math.max(240, W - 420) : Math.min(beside, Math.max(240, W - 420)) };
}
// About how wide the counts box is: its zoom controls and one part for each figure that is not nought.
const countsWidth = (by, nb) => 130 + (Object.values(by).filter((n) => n > 0).length + (nb ? 1 : 0)) * 135;
function chips(t, every, max) {
  const all = every.filter((f) => countOfShip(f));
  const projs = [];
  for (const f of every) if (!projs.some((p) => p.slug === f.p.slug)) projs.push(f.p);
  const chip = (id, label, color, n, on, go) => h_flex().id(id).flex_none().h(T.h.btnSm - 2).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).cursor_pointer()
    .bg(on ? t.selected : clear).hover((s) => s.bg(t.hover)).on_mouse_down("left", stopDown).on_click((_e, cx) => { go(); cx.notify(); })
    .when(Boolean(color), (e) => e.child(div().flex_none().size(T.dot).rounded(2).bg(color)))
    .child(div().max_w(190).truncate().text_size(T.text.xs).font_medium().text_color(on ? t.foreground : t.muted).child(label))
    .child(div().text_size(T.text.xs).text_color(t.dim).child(String(n)));
  const named = projs.filter((p) => !p.loose), loose = projs.filter((p) => p.loose);
  const items = [chip("mp-map-f-all", "All", null, all.length, !S.filter, () => { S.filter = null; })]
    .concat(named.map((p) => chip(`mp-map-f-${p.slug}`, chipLabel(p, named), p.color ?? colorFor(`project:${p.name}`), all.filter((f) => f.p.slug === p.slug).length, S.filter === p.slug, () => { S.filter = S.filter === p.slug ? null : p.slug; })));
  if (loose.length) items.push(chip("mp-map-f-loose", "Loose", "#5f7f76", all.filter((f) => f.p.loose).length, S.filter === "__loose", () => { S.filter = S.filter === "__loose" ? null : "__loose"; }));
  // The list ends above the top row of sectors and scrolls: with many projects its rows lay over the top left one (task
  // P30.SS2.SH4.T18). The wheel over it scrolls the list, not the map's zoom.
  const room = Math.max(T.h.btnSm + T.sp.xs * 2, Math.floor(ZONES.idle.cell[1] * (S.H || 700)) - T.sp.lg);
  return panel(t).id("mp-map-chips").absolute().top(T.sp.lg).left(T.sp.lg).max_w(max).max_h(room).overflow_y_scroll().p(T.sp.xs).gap(T.sp.xxs).flex_wrap()
    .on_scroll_wheel((_ev, cx) => cx.stop_propagation())
    .on_mouse_down("left", stopDown).children(items);
}
/** How far the fleet on the map is read, with `n` ships: "No agents" is said only of a read that worked (readstate.js). */
export const fleetState = (n) => readState({ done: Boolean(S.at) && everyPageRead() && (!S.err || Boolean(S.okAt)), n, err: S.err, old: S.err && S.okAt ? `as of ${hms(S.okAt)}` : "" });
const FLEET = { what: "the fleet", none: "No agents" };
function countsBar(t, by, extra, nb = 0, least = "", n = 0, below = false, workingAsOf = "") {
  const part = (k, label) => (by[k] ? h_flex().gap(T.sp.xs).items_center().child(div().size(T.dot).rounded_full().bg(STATE_C[k]))
    .child(div().text_size(T.text.xs).text_color(t.foreground).child(`${by[k]}${k === "blockedT" ? least : ""}`)).child(div().text_size(T.text.xs).text_color(t.muted).child(label)) : null);
  const parts = [part("working", `working${workingAsOf}`),part("waiting", "waiting for orders"), ...["asks", "error", "starting", "silent"].map((k) => part(k, AGENT_WORDS[k])), nb ? part("blockedT", blockedLabel(nb)) : null, part("owner", "waiting on you"), part("review", "finished"), part("stopped", "asleep"), part("unheard", "not counted")].filter(Boolean);
  const zoomBtn = (id, ic, tip, fn) => iconButton(t, id, ic, (_e, cx) => { fn(); cx.notify(); }, tip, { size: 22 });
  const at = panel(t).id("mp-map-counts").absolute();
  return (below ? at.bottom(T.sp.lg + noteLift()).left(T.sp.lg) : at.top(T.sp.lg).right(T.sp.lg)).h(T.h.btn + 2).pl(T.sp.md).pr(T.sp.xs).gap(T.sp.md).items_center()
    .on_mouse_down("left", stopDown)
    .children(parts.length ? parts : [div().text_size(T.text.xs).text_color(t.dim).child(stateText(fleetState(n), FLEET) ?? "None counted")])
    .when(extra > 0, (e) => e.child(div().id("mp-map-more").text_size(T.text.xs).text_color(t.dim).tooltip(`${extra} more agents are not drawn (the map shows ${MAX})`).child(`+${extra}`)))
    .child(div().w(1).h(14).bg(t.border))
    .child(zoomBtn("mp-map-zout", "minus", "Zoom out  (wheel)", () => { S.zoom = clamp(S.zoom / 1.25, 0.6, 2.6); }))
    .child(div().id("mp-map-zreset").w(36).text_center().text_size(T.text.xs).text_color(t.muted).cursor_pointer().tooltip("Reset zoom")
      .on_click((_e, cx) => { S.zoom = 1; S.pan = { x: 0, y: 0 }; cx.notify(); }).child(`${Math.round(S.zoom * 100)}%`))
    .child(zoomBtn("mp-map-zin", "plus", "Zoom in  (wheel)", () => { S.zoom = clamp(S.zoom * 1.25, 0.6, 2.6); }));
}
// The read times change every 3 s: they are set in a fixed-width face, so the strip (anchored at the right) keeps its width.
const MONO = "JetBrains Mono";
// When what is running was last read from each machine; a machine that could not be read says
// so in red instead of its ships looking current. And the past ships (off the map), with the setting for when they leave.
function syncStrip(t, past, pastIn) {
  // A machine every count has left out is not a green one here, though its last read is seconds old (task P30.SS1.SH1.T63).
  const rows = liveSync().map((r) => { const gone = r.ok && r.machine ? awayText(r.machine) : ""; return gone ? { ...r, ok: false, err: gone } : r; });
  const days = pastShipsDays();
  // Task P10.SS1.SH1.T131: a member whose upgrade failed or has not finished is in the fleet, Degraded with why.
  const seen = new Set(rows.map((r) => r.machine ?? "local"));
  const degraded = degradedFleets().filter((d) => !seen.has(d.name) && !(d.name === "local" && seen.has("local")));
  return h_flex().id("mp-map-sync").absolute().top(T.sp.lg + T.h.btn + 8).right(T.sp.lg).gap(T.sp.sm).items_center().on_mouse_down("left", stopDown)
    .children(degraded.map((d) => h_flex().id(`mp-map-deg-${d.name}`).h(20).px(T.sp.sm).gap(T.sp.xs).items_center().rounded(T.r.chip).bg(alpha(WARN, "e6"))
      .tooltip(`${d.label} is Degraded: ${d.degraded}. It is still in the fleet.`)
      .child(div().flex_none().size(6).rounded_full().bg("#ffffff"))
      .child(div().text_size(T.text.micro).text_color("#1a1300").font_family(MONO).child(`${machineShort(d.label)}: degraded`))))
    .children(rows.map((r) => fleetDegraded(r.machine ?? "local") ? h_flex().h(20).px(T.sp.sm).gap(T.sp.xs).items_center().rounded(T.r.chip).bg(alpha(WARN, "e6"))
      .tooltip(`${r.machine ?? "This computer"} is Degraded: ${fleetDegraded(r.machine ?? "local")}. It is still in the fleet; what is running there was read at ${hms(r.at)}.`)
      .child(div().flex_none().size(6).rounded_full().bg("#ffffff"))
      .child(div().text_size(T.text.micro).text_color("#1a1300").font_family(MONO).child(`${machineShort(r.machine)}: degraded`)) : h_flex().h(20).px(T.sp.sm).gap(T.sp.xs).items_center().rounded(T.r.chip).bg(r.ok ? "#0d1410d0" : alpha(BAD, "e6"))
      .tooltip(r.ok ? `What is running on ${r.machine ?? "this computer"} was read at ${hms(r.at)} (every 3 s)` : `${r.machine ?? "This computer"} could not be read: ${r.err}. ${r.at ? `Its ships show the last state read at ${hms(r.at)}, not now.` : "None of its ships is known until it is."}`)
      .child(div().flex_none().size(6).rounded_full().bg(r.ok ? OK : "#ffffff"))
      .child(div().text_size(T.text.micro).text_color("#ffffff").font_family(MONO).child(r.ok ? `${machineShort(r.machine)} ${hms(r.at)}` : `${machineShort(r.machine)}: ${r.at ? `not read since ${hms(r.at)}` : "not read yet"}`))))
    .child(h_flex().h(20).px(T.sp.sm).items_center().rounded(T.r.chip).bg("#0d1410d0").tooltip("firstmate's projects, plans, tasks and queue (both homes) are re-read every 60 s")
      .child(div().text_size(T.text.micro).text_color("#ffffff").font_family(MONO).child(`tasks ${hms(fmDataAt())}`)))
    .child(h_flex().id("mp-map-past").h(20).px(T.sp.sm).gap(T.sp.xs).items_center().rounded(T.r.chip).bg("#0d1410d0").cursor_pointer()
      .tooltip(`Ships whose work is finished and landed and whose terminal is gone leave the map after ${days < 0 ? "never" : `${days} day${days === 1 ? "" : "s"}`}. Click for the list.`)
      .on_click((_e, cx) => { S.pastOpen = !S.pastOpen; if (S.pastOpen) { S.moreOpen = null; S.assimSel = null; } cx.notify(); })
      .child(div().text_size(T.text.micro).text_color("#ffffff").child(pastIn ? `Past ships ${past.length}` : "Past ships")))
    .when(Boolean(S.pastOpen), (e) => e);
}
function pastPanel(t, past, pastIn) {
  const days = pastShipsDays();
  const opt = (d, label) => div().id(`mp-map-past-d${d}`).px(T.sp.sm).rounded(T.r.chip).cursor_pointer().text_size(T.text.xs)
    .bg(days === d ? t.selected : clear).text_color(days === d ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { setShared("mp.pastShipsDays", d); S.at = 0; cx.notify(); }).child(label);
  return v_flex().id("mp-map-pastp").absolute().top(T.sp.lg + T.h.btn + 36).right(T.sp.lg).w(360).max_h(420).p(T.sp.md).gap(T.sp.xs).rounded(T.r.panel)
    .bg(alpha(t.surface, "f2")).border_1().border_color(t.border).shadow_md().on_mouse_down("left", stopDown).on_scroll_wheel((_e, cx) => cx.stop_propagation())
    .child(h_flex().items_center().gap(T.sp.sm)
      .child(div().flex_1().text_size(T.text.xs).font_medium().text_color(t.muted).child(pastIn ? `Past ships · ${past.length}` : "Past ships"))
      .child(iconButton(t, "mp-map-past-x", "x", (_e, cx) => { S.pastOpen = false; cx.notify(); }, "Close", { size: 18 })))
    .child(h_flex().gap(T.sp.xs).items_center().flex_wrap().text_size(T.text.xs).text_color(t.dim).child("Leave the map after").child(opt(1, "1 day")).child(opt(7, "7 days")).child(opt(30, "30 days")).child(opt(-1, "never")))
    .child(v_flex().id("mp-map-past-list").overflow_y_scrollbar().max_h(320)
      .children(!pastIn ? [div().id("mp-map-past-wait").text_size(T.text.xs).text_color(t.dim).child(planStopped() ? "The live store stopped answering" : "Reading…")] : past.length ? past.map((f, i) => h_flex().id(`mp-map-past-${i}`).flex_none().h(24).px(T.sp.xs).gap(T.sp.sm).items_center().rounded(T.r.chip).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(f.why).on_click(() => openPage(f))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).child(f.a.name))
        .child(machineChip(t, f.mach, T.text.micro))
        .child(tagChips(t, shownTags(f.p.slug, f.a, f.live, true), { size: T.text.micro, compact: true }))
        .child(div().flex_none().max_w(150).truncate().text_size(T.text.xs).text_color(t.muted).child(f.p.name))) : [div().text_size(T.text.xs).text_color(t.dim).child("None yet.")]));
}
function legend(t) {
  if (!S.legend) {
    return panel(t).id("mp-map-legend-open").absolute().bottom(T.sp.lg + noteLift()).right(T.sp.lg).h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).items_center().cursor_pointer()
      .on_mouse_down("left", stopDown).on_click((_e, cx) => { S.legend = true; cx.notify(); })
      .child(iconEl("map", t.muted, 12)).child(div().text_size(T.text.xs).text_color(t.muted).child("Legend"));
  }
  const row = (z) => h_flex().h(18).gap(T.sp.sm).items_center()
    .child(div().flex_none().size(T.dot).rounded_full().bg(ZONES[z].color))
    .child(div().w(112).flex_none().text_size(T.text.xs).font_medium().text_color(t.foreground).child(ZONES[z].place))
    .child(div().text_size(T.text.xs).text_color(t.muted).child((z === "rea" ? reaMeaning() : ZONES[z].meaning)));
  return v_flex().id("mp-map-legend").absolute().bottom(T.sp.lg + noteLift()).right(T.sp.lg).w(330).p(T.sp.md).gap(T.sp.xxs).rounded(T.r.panel)
    .bg(alpha(t.surface, "eb")).border_1().border_color(t.border).shadow_md().on_mouse_down("left", stopDown)
    .child(h_flex().items_center().pb(T.sp.xs)
      .child(div().flex_1().text_size(T.text.xs).font_medium().text_color(t.muted).child("Where ships go"))
      .child(iconButton(t, "mp-map-legend-x", "x", (_e, cx) => { S.legend = false; cx.notify(); }, "Hide legend", { size: 18 })))
    .children(ZONE_ORDER.map(row))
    .child(div().h(1).my(T.sp.xs).bg(t.border))
    .child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal()
      .child("Drag a ship: Neutral Zone deploys it, Mothball Yard stops it, onto another ship hands over its task. Each blocked task is a disabled ship in the Ion Nebula (red ring, \"!\"): click it to open the task or its decision; click the nebula's sign for the list."))
    .child(h_flex().pt(T.sp.xs).gap(T.sp.sm).items_center().flex_wrap().text_size(T.text.xs).text_color(t.dim)
      .child(kbd(t, "Tab")).child("cycle").child(kbd(t, "↵")).child("card").child(kbd(t, "C")).child("chat").child(kbd(t, "Wheel")).child("zoom"));
}
// Every blocked task is an object in the Ion Nebula: a disabled ship (dimmed, no bob) on a
// pulsing red ring with a red "!", labelled with a short title and its project.
const openBlocked = ({ x, p }) => () => {
  if (x.hold != null) { setShared("mp.view", { kind: "decisions", slug: p.slug }); showCenter("mp-view"); return; }
  selectProject(p.slug, "tasks"); showCenter("mp-view"); openTaskPanel(p.slug, x.id);
};
// A task's project and, when clones of the same project on several machines hold it (plan task 159), which
// machines: "wipEout · PC + Mac" (long: "wipEout, on PC and Mac").
// `names`: the machines' short names and the texts worked out so far in this draw (hundreds of blocked Tasks, a handful of
// projects and machines).
function holdersText(it, long = false, names = new Map()) {
  const key = `${long ? "long" : "short"}\0${it.p.name ?? ""}\0${arr(it.holders).join("\0")}`;
  let said = names.get(key);
  if (said === undefined) names.set(key, (said = holdersSaid(it, long, names)));
  return said;
}
function holdersSaid(it, long, names) {
  const proj = String(it.p.name ?? "").replace(/ \([^)]*\)$/, "");
  const short = (f) => { if (!names.has(f)) names.set(f, machineShort(isLocalFleet(f) ? null : f)); return names.get(f); };
  const ms = [...new Set(arr(it.holders).map(short))];
  if (ms.length < 2) return proj;
  return long ? `${proj}, on ${ms.join(" and ")}` : `${proj} · ${ms.join(" + ")}`;
}
/** The Ion Nebula's blocked Tasks, as many as can be read; the last place says how many more there are and opens their list. */
export function blockedObjects(t, G, every) {
  if (!every.length) return [];
  const [x0, y0, x1, y1] = ZONES.blocked.rect;
  const L = G.ox + x0 * G.iw, Tp = G.oy + y0 * G.ih + (S.blkTop ?? 0);
  let Wr = (x1 - x0) * G.iw, Hr = Math.max(60, (y1 - y0) * G.ih - (S.blkTop ?? 0));
  const lgL = G.W - (S.legend ? 330 : 90) - T.sp.lg - 8, lgT = G.H - (S.legend ? 240 : 44) - T.sp.lg - 8 - noteLift();
  // They step left of the legend whenever there is room for two objects, else above it; and never past the map's right edge.
  if (L + Wr > lgL && Tp + Hr > lgT) { if (lgL - L >= 150) Wr = lgL - L; else Hr = Math.max(40, lgT - Tp); }
  Wr = Math.max(60, Math.min(Wr, G.W - 8 - L));
  // 189 of them in what was left of the zone lay over each other, 9 pixels to a row (task P30.SS2.SH2.T3).
  const colsFit = Math.max(1, Math.floor(Wr / BLK_CELL[0])), rowsFit = Math.max(1, Math.floor(Hr / BLK_CELL[1]));
  const n = Math.min(every.length, colsFit * rowsFit), list = every.length > n ? every.slice(0, n - 1) : every, more = every.length - list.length;
  const cols = clamp(Math.round(Math.sqrt((n * (Wr / Hr)) / 1.5)), Math.ceil(n / rowsFit), Math.min(n, colsFit));
  const rows = Math.ceil(n / cols);
  const cw = Wr / cols, ch = Hr / rows;
  const lw = Math.round(clamp(cw - 8, 56, 170));
  // Plan task 159: the label under a ship is two lines (title, project) with padding and border, about LABEL_H
  // tall; the ship is sized so ship and label fit in their row (they ran into the row below at 100%).
  const LABEL_H = 44;
  const s = Math.round(clamp(Math.min(G.g * 0.8, (ch - LABEL_H - 4) / 1.225, cw * 0.6), 12, 64)), sh = Math.round(s * 1.225);
  const names = new Map(), ring = alpha(BAD, "99"), edge = alpha(BAD, "cc");
  const midOf = (i) => { const r = Math.floor(i / cols), inRow = r === rows - 1 ? n - cols * (rows - 1) : cols; return L + ((i % cols) + 0.5 + (cols - inRow) / 2) * cw; };
  const rest = more ? [h_flex().id("mp-map-bo-more").absolute().left(Math.round(midOf(n - 1) - lw / 2)).top(Math.round(Tp + (rows - 1) * ch)).w(lw).h(Math.round(ch)).items_center().justify_center().cursor_pointer()
    .on_mouse_down("left", stopDown).tooltip(`${more} more blocked Tasks. Click for the list of all ${every.length}`).on_click((_e, cx) => { S.blList = true; cx.notify(); })
    .child(div().h(26).px(T.sp.md).flex().items_center().rounded(T.r.ctrl).bg("#1c0d0ee8").border_1().border_color(edge).text_size(T.text.sm).font_semibold().text_color("#ffe9e6").child(`+${more} more`))] : [];
  return list.map((it, i) => {
    const r = Math.floor(i / cols), mid = midOf(i);
    const top = Tp + r * ch + Math.max(0, (ch - sh - LABEL_H) / 2);
    const held = it.x.hold != null, proj = holdersText(it, false, names);
    return v_flex().id(`mp-map-bo-${i}`).absolute().left(Math.round(mid - lw / 2)).top(Math.round(top)).w(lw).items_center().cursor_pointer()
      .on_mouse_down("left", stopDown)
      .tooltip(`${waitsOnOwner(it.x, it.p?.planItems ?? it.p?.tasks) ? "Blocked · waiting on you" : "Blocked"}\n#${it.x.id} ${it.x.title}\n${holdersText(it, true, names)}${it.x.blocked_reason ? `\n${it.x.blocked_reason}` : ""}\nClick to open ${held ? "the decision" : "the task"}`)
      .on_click(openBlocked(it))
      .child(div().relative().w(s).h(sh)
        .child(div().absolute().left(-Math.round(s * 0.18)).top(Math.round(sh * 0.58)).w(Math.round(s * 1.36)).h(Math.round(s * 0.44)).rounded_full()
          .bg(ring).border_2().border_color("#ff8a80").when(moving(), (e) => e.loop("opacity", { from: 0.6, to: 1, period: 1100 })))
        .child(div().absolute().left(0).top(0).w(s).h(sh).opacity(0.78).child(image(targetImg(`${it.p.slug}:${it.x.id}`, it.x.hold != null)).w(s).h(sh)))
        .child(h_flex().absolute().top(Math.round(sh * 0.3)).left(Math.round(s * 0.82)).size(Math.round(clamp(s * 0.38, 13, 20))).rounded_full().items_center().justify_center()
          .bg(BAD).border_1().border_color("#2a1210").text_size(T.text.xs).font_semibold().text_color("#ffffff").child("!")))
      .child(v_flex().max_w(lw).mt(2).px(T.sp.sm).rounded(T.r.chip).bg("#1c0d0ee8").border_1().border_color(edge).items_center()
        .child(div().max_w(lw - 14).truncate().text_size(T.text.xs).font_medium().text_color("#ffe9e6").child(it.x.title))
        .child(div().max_w(lw - 14).truncate().text_size(T.text.micro).text_color("#f0b5ae").child(held ? `${proj} · held for your call` : proj)));
  }).concat(rest);
}
// A full zone's last slot: "+N more", the ships it does not draw (the zone's sign counts them too). Click: their list.
function moreObjects(t, G) {
  return Object.entries(S.more ?? {}).map(([z, m]) => {
    const x = Math.round(G.ox + m.u * G.iw), y = Math.round(G.oy + m.v * G.ih);
    return v_flex().id(`mp-map-more-${z}`).absolute().left(x - Math.round(m.lw / 2)).top(y - G.gh).w(m.lw).h(G.gh + 18).items_center().justify_center().cursor_pointer()
      .on_mouse_down("left", stopDown).on_click((_e, cx) => { S.moreOpen = S.moreOpen === z ? null : z; if (S.moreOpen) { S.pastOpen = false; S.assimSel = null; } cx.notify(); })
      .tooltip(`${m.list.length} more ships in ${ZONES[z].place}: ${m.list.map((f) => f.a.name).join(", ")}\nClick for the list.`)
      .child(h_flex().h(26).px(T.sp.md).items_center().rounded(T.r.ctrl).bg("#0d1410e0").border_1().border_color(alpha(ZONES[z].color, "cc"))
        .child(div().text_size(T.text.sm).font_semibold().text_color("#eef3ee").child(`+${m.list.length} more`)));
  });
}
function morePanel(t) {
  const z = S.moreOpen, m = S.more?.[z];
  if (!m) return null;
  return v_flex().id("mp-map-morep").absolute().top(T.sp.lg + T.h.btn + 36).right(T.sp.lg).w(380).max_h(440).p(T.sp.md).gap(T.sp.xs).rounded(T.r.panel)
    .bg(alpha(t.surface, "f2")).border_1().border_color(t.border).shadow_md().on_mouse_down("left", stopDown).on_scroll_wheel((_e, cx) => cx.stop_propagation())
    .child(h_flex().items_center().gap(T.sp.sm)
      .child(div().flex_1().text_size(T.text.xs).font_medium().text_color(t.muted).child(`${ZONES[z].place} · ${m.list.length} more (not drawn: the zone is full)`))
      .child(iconButton(t, "mp-map-more-x", "x", (_e, cx) => { S.moreOpen = null; cx.notify(); }, "Close", { size: 18 })))
    .child(v_flex().id("mp-map-more-list").overflow_y_scrollbar().max_h(360)
      .children(m.list.map((f, i) => h_flex().id(`mp-map-more-${i}`).flex_none().h(24).px(T.sp.xs).gap(T.sp.sm).items_center().rounded(T.r.chip).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(f.why).on_click(() => openPage(f))
        .child(div().flex_none().size(T.dot).rounded_full().bg(STATE_C[f.state]))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).child(f.a.name))
        .child(machineChip(t, f.mach, T.text.micro))
        .child(tagChips(t, shownTags(f.p.slug, f.a, f.live, true), { size: T.text.micro, compact: true }))
        .child(div().flex_none().max_w(170).truncate().text_size(T.text.xs).text_color(t.muted).child(f.why)))));
}
/** A press on the Ion Nebula with no blocked Task to list says so, once the plans are read; it did nothing (task P30.SS2.SH2.T1). */
function noneBlocked(t, G, st, name) {
  const [x0, y0] = ZONES.blocked.rect;
  return h_flex().id("mp-map-blocked-none").absolute().left(Math.round(G.ox + x0 * G.iw + T.sp.md)).top(Math.round(Math.max(60, G.oy + y0 * G.ih + 40)))
    .h(30).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.panel).bg(alpha(t.surface, "f2")).border_1().border_color(t.border).on_mouse_down("left", stopDown)
    .child(div().text_size(T.text.xs).text_color(t.foreground).child(stateText(st, { what: "the Tasks", none: `Nothing is blocked${name ? ` in ${name}` : ""}` })))
    .child(iconButton(t, "mp-map-blocked-x", "x", (_e, cx) => { S.blList = false; cx.notify(); }, "Close", { size: 18 }));
}
function blockedPanel(t, G, list) {
  const [x0, y0, x1] = ZONES.blocked.rect;
  const ROW = 24, HEAD = 30;
  const W = Math.round(clamp((x1 - x0) * G.iw * 0.62, 300, 400));
  const left = Math.round(clamp(G.ox + x0 * G.iw + T.sp.md, T.sp.lg, G.W - W - T.sp.lg));
  const legendW = S.legend ? 330 : 90, legendH = S.legend ? 230 : 44;
  const under = left + W > G.W - legendW - 2 * T.sp.lg;
  const floor = G.H - T.sp.lg - (under ? legendH + T.sp.md : 0);
  const top = Math.round(clamp(G.oy + y0 * G.ih, 60, Math.max(60, floor - HEAD - ROW * 4 - 2 * T.sp.sm)));
  const rowsH = Math.max(ROW * 3, Math.min(list.length * ROW, floor - top - HEAD - 2 * T.sp.sm));
  const fp = S.filter && S.filter !== "__loose" ? (S.taskProjects ?? S.projects).find((p) => p.slug === S.filter) : null;
  const mine = (p) => Boolean(fp) && p.slug === fp.slug;
  const rows = [...list].sort((a, b) => Number(mine(b.p)) - Number(mine(a.p)));
  const open = openBlocked;
  return v_flex().id("mp-map-blocked").absolute().left(left).top(top).w(W).p(T.sp.sm).gap(T.sp.xxs).rounded(T.r.panel)
    .bg(alpha(t.surface, "f2")).border_1().border_color(alpha(BAD, "cc")).shadow_md().on_mouse_down("left", stopDown)
    .on_scroll_wheel((_e, cx) => cx.stop_propagation())
    .child(h_flex().h(HEAD - T.sp.xs).px(T.sp.xs).gap(T.sp.sm).items_center()
      .child(div().flex_none().size(T.dot).rounded_full().bg(BAD))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).font_medium().text_color(t.foreground)
        .child(`${list.length} blocked task${list.length === 1 ? "" : "s"}${fp ? ` · ${rows.filter((r) => mine(r.p)).length} in ${fp.name}` : ""}`))
      .child(div().id("mp-map-blocked-dec").flex_none().text_size(T.text.xs).text_color(t.accent).cursor_pointer().tooltip("Decisions: what firstmate asks you")
        .on_click(() => { setShared("mp.view", { kind: "decisions", at: Date.now() }); showCenter("mp-view"); }).child("Decisions"))
      .child(iconButton(t, "mp-map-blocked-x", "x", (_e, cx) => { S.blList = false; cx.notify(); }, "Hide the list (the objects stay)", { size: 18 })))
    .child(v_flex().id("mp-map-blocked-list").h(rowsH).overflow_y_scrollbar()
      .children(rows.map((it, i) => h_flex().id(`mp-map-bt-${i}`).flex_none().h(ROW - 2).px(T.sp.xs).gap(T.sp.sm).items_center().rounded(T.r.chip).cursor_pointer()
        .when(mine(it.p), (e) => e.bg(alpha(BAD, "1f")))
        .hover((s) => s.bg(t.hover)).tooltip(`#${it.x.id} ${it.x.title} · ${it.p.name}${it.x.blocked_reason ? `\n${it.x.blocked_reason}` : ""}\nClick to open the task`).on_click(open(it))
        .child(div().flex_none().size(6).rounded_full().bg(BAD))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.foreground).child(it.x.title))
        .child(div().flex_none().max_w(110).truncate().text_size(T.text.xs).text_color(t.muted).child(it.p.name.replace(/ \([^)]*\)$/, ""))))));
}
const COLS = ["backlog", "todo", "doing", "review", "blocked", "done"];
const COL_SHORT = { backlog: "Backlog", todo: "To do", doing: "Doing", review: "Review", blocked: "Blocked", done: "Done" };
// A plan not whole here says no nought and no "none" of the ship's Tasks (task P30.SS2.SH3.T5).
export function card(t, G, f, unread = plansPart([f.p]), cut = planStopped()) {
  const notRead = cut ?"Its Tasks could not be read" : "Its Tasks are not read yet";
  const p0 = S.pos[f.key];
  const p = p0?.hidden ? (S.more?.[p0.zone] ?? p0) : p0; // a ship behind "+N more": the card stands by that object
  const CW = 312;
  const gx = G.ox + p.u * G.iw, gy = G.oy + p.v * G.ih;
  const off = Math.max(G.g * 0.8, 80);
  const right = gx + off + CW < G.W - T.sp.lg;
  const left = right ? gx + off : gx - off - CW;
  const top = clamp(gy - G.gh - 40, 60, Math.max(60, G.H - S.cardH - T.sp.lg));
  const counts = Object.fromEntries(COLS.map((c) => [c, f.mine.filter((x) => x.status === c).length]));
  const order = { doing: 0, blocked: 1, review: 2, todo: 3, backlog: 4 };
  const top3 = f.mine.filter((x) => x.status !== "done").sort((a, b) => (order[a.status] ?? 5) - (order[b.status] ?? 5) || compareTasks(a, b)).slice(0, 3);
  const c = STATE_C[f.state];
  const nt = !f.cur ? nextTask(f.p, f.a.name) : null;
  const stopped = !f.live;
  return v_flex().id("mp-map-card").absolute().left(Math.round(clamp(left, T.sp.lg, G.W - CW - T.sp.lg))).top(Math.round(top)).w(CW)
    .rounded(T.r.panel).bg(t.popover).border_1().border_color(t.border).shadow_lg().overflow_hidden()
    .on_mouse_down("left", stopDown)
    .on_size_change((size, cx) => { const h = size.height / appZoom(); if (Math.abs(h - S.cardH) > 4) { S.cardH = h; cx.notify(); } })
    .child(h_flex().px(T.pad.card).pt(T.pad.card).pb(T.sp.md).gap(T.sp.md).items_center()
      .child(h_flex().flex_none().size(36).rounded(T.r.panel).bg(alpha(colorFor(`agent:${f.a.name}`), "33")).items_center().justify_center()
        .child(image(ghostImg(f.a, stopped)).w(24).h(29)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().w_full().whitespace_normal().text_size(T.text.base).font_semibold().child(f.a.name))
        .child(h_flex().gap(T.sp.sm).items_center().min_w(0)
          .child(div().flex_none().size(T.dot).rounded(2).bg(f.p.loose ? "#5f7f76" : f.p.color ?? colorFor(`project:${f.p.name}`)))
          .child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.xs).text_color(t.muted).child(f.p.loose ? "loose agent" : f.p.name)))
        // Chips and state have their own row, which wraps: on the project's row they pushed its name out of the card.
        .child(h_flex().flex_wrap().gap(T.sp.sm).items_center().min_w(0)
          .child(machineChip(t, f.mach))
          .child(tagChips(t, shownTags(f.p.slug, f.a, f.live)))
          .child(h_flex().id("mp-map-card-state").gap(T.sp.sm).items_center().min_w(0)
            .child(div().flex_none().size(T.dot).rounded_full().bg(c))
            .child(div().min_w(0).whitespace_normal().text_size(T.text.xs).font_medium().text_color(c).child(says(f))))))
      .child(iconButton(t, "mp-map-card-x", "x", (_e, cx) => select(null, cx), "Close  (Esc)", { size: 22 })))
    .child(div().mx(T.pad.card).mb(T.sp.md).text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(`${says(f)}: ${f.why}${f.tool ? ` · ${f.tool}` : ""}`))
    .when(Boolean(f.a.startReq), (e) => e.child(h_flex().mx(T.pad.card).mb(T.sp.md).px(T.sp.sm).py(T.sp.xs).gap(T.sp.sm).items_center().rounded(T.r.ctrl)
      .bg(alpha(f.a.startReq.state === "refused" ? BAD : INFO, "1f"))
      .child(div().flex_none().size(T.dot).rounded_full().bg(f.a.startReq.state === "refused" ? BAD : INFO))
      .child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.xs).text_color(t.foreground)
        .child(f.a.startReq.state === "refused" ? `firstmate refused the start request (${reqTime(f.a.startReq)}): ${f.a.startReq.reason || "no reason given"}`
          : `Start requested ${reqTime(f.a.startReq)} · waiting for firstmate to start it`))))
    .child(v_flex().px(T.pad.card).pb(T.sp.md).gap(T.sp.xs)
      .child(div().text_size(T.text.xs).font_medium().text_color(t.dim).child(f.cur ? "Now" : nt ? "Next" : "Now"))
      .child(h_flex().id("mp-map-card-cur").gap(T.sp.sm).items_center().min_w(0).when(Boolean(f.cur || nt), (e) => e.cursor_pointer().hover((s) => s.opacity(0.85))
        .on_click(() => openTaskPanel(f.p.slug, (f.cur ?? nt).id)))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(f.cur || nt ? t.foreground : t.dim)
          .child(f.cur ? `#${f.cur.id} ${f.cur.title}` : nt ? `#${nt.id} ${nt.title}` : unread ? notRead : "No task"))
        .when(Boolean(f.cur), (e) => e.child(div().flex_none().text_size(T.text.xs).text_color(t.muted).child(`${Math.round(f.cur.progress ?? 0)}%`))))
      .when(Boolean(f.cur), (e) => e.child(meter(t, f.cur.progress ?? 0, f.cur.status === "blocked" ? BAD : OK, 4)))
      .when(f.cur?.status === "blocked" && Boolean(f.cur?.blocked_reason), (e) => e.child(div().text_size(T.text.xs).text_color(BAD).whitespace_normal().child(f.cur.blocked_reason))))
    .child(v_flex().mx(T.pad.card).mb(T.sp.md).p(T.sp.sm).gap(T.sp.sm).rounded(T.r.ctrl).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().gap(T.sp.xxs).children(COLS.map((col) => v_flex().flex_1().min_w(0).gap(T.sp.xxs).items_center()
        .child(div().text_size(T.text.sm).font_medium().text_color(counts[col] ? t.foreground : t.dim).child(counts[col] || !unread ? String(counts[col]) : "–"))
        .child(div().h(3).w_full().rounded_full().bg(counts[col] ? TASK_COLOR[col] : t.border))
        .child(div().w_full().text_center().truncate().text_size(T.text.micro).text_color(t.dim).child(COL_SHORT[col])))))
      .children(top3.map((x) => h_flex().id(`mp-map-card-t-${x.id}`).h(T.h.rowDense - 6).px(T.sp.xs).gap(T.sp.sm).items_center().rounded(T.r.chip).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(`${TASK_EN[x.status] ?? x.status} · open the task`).on_click(() => openTaskPanel(f.p.slug, x.id))
        .child(div().flex_none().size(T.dot).rounded_full().bg(TASK_COLOR[x.status] ?? t.dim))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(`#${x.ref ?? x.id}`))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.foreground).child(x.title))))
      .when(top3.length === 0, (e) => e.child(div().px(T.sp.xs).text_size(T.text.xs).text_color(t.dim).child(unread ? notRead : "No open tasks"))))
    .child(h_flex().px(T.pad.card).pb(T.pad.card).gap(T.sp.sm).items_center().flex_wrap()
      .child(button(t, "mp-map-chat", "Chat", (_e, cx) => chatWith(f, cx), { small: true, primary: true, iconName: "messages" }))
      // fleetctl cannot assign a task to an agent (a Commander takes a Task by dispatch): no button that would leave it unassigned
      .when(engineHas("task", "assign"), (el) => el.child(button(t, "mp-map-task", "Assign task", () => assign(f), { small: true, iconName: "plus" })))
      .child(button(t, "mp-map-open", "Open", () => openPage(f), { small: true, ghost: true }))
      .child(div().flex_1())
      .child(iconButton(t, "mp-map-ss", stopped ? "play" : "square", (_e, cx) => {
        if (stopped && isFm(f)) askStart(f, "pressed Start on the agent map card");
        else if (stopped && cannotStart(f)) toast(`Cannot start ${f.a.name} from here`, cannotStart(f), "info");
        else if (stopped) ask(`Start ${f.a.name}?`, "It reads its tasks and inbox first.", "Start", (cx) => startStop(f, cx, "start"));
        else ask(`Stop ${f.a.name}?`, ownKind(f) ? (f.cur ? `It is on #${f.cur.id} ${f.cur.title}; the task stays assigned.` : "Stopping closes its terminal.")
          : `Ends its terminal${f.live.remote ? ` ${hcAddress(f.p, f.a.name, f.live)}` : ""}; ${whoRuns(f)} sees it as finished.`, "Stop", (cx) => startStop(f, cx, "stop"), true);
        cx.notify();
      }, stopped ? (isFm(f) ? (f.a.startReq?.state === "pending" ? `Start requested ${reqTime(f.a.startReq)}; waiting for firstmate` : "Ask firstmate to start it") : cannotStart(f) ? `Cannot start here: ${cannotStart(f)}` : "Start agent") : "Stop agent", { size: T.h.btnSm, filled: true, color: stopped ? (cannotStart(f) ? t.dim : OK) : BAD })));
}
function resultBar(t) {
  const r = S.result;
  const col = r.level === "error" ? BAD : r.level === "success" ? OK : r.level === "busy" ? INFO : WARN;
  return h_flex().id("mp-map-result").absolute().bottom(T.sp.xl).left(0).right(0).justify_center()
    .child(panel(t).p(T.sp.md).pl(T.pad.card).gap(T.sp.lg).items_center().max_w(640).border_color(col).on_mouse_down("left", stopDown)
      .child(div().flex_none().size(10).rounded_full().bg(col).when(r.level === "busy", (e) => e.when(moving(), (e) => e.loop("opacity", { from: 0.3, to: 1, period: 900 }))))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(T.text.sm).font_medium().child(r.title))
        .when(Boolean(r.body), (e) => e.child(div().text_size(T.text.xs).text_color(t.muted).child(r.body))))
      .child(iconButton(t, "mp-map-result-x", "x", (_e, cx) => { S.result = null; cx.notify(); }, "Close", { size: 22 })));
}
function confirmBar(t) {
  const c = S.confirm;
  return h_flex().id("mp-map-confirm").absolute().bottom(T.sp.xl).left(0).right(0).justify_center()
    .child(panel(t).p(T.sp.md).pl(T.pad.card).gap(T.sp.lg).items_center().max_w(560).on_mouse_down("left", stopDown)
      .child(v_flex().flex_1().min_w(0)
        .child(div().w_full().whitespace_normal().text_size(T.text.sm).font_medium().child(c.text))
        .when(Boolean(c.sub), (e) => e.child(div().w_full().whitespace_normal().text_size(T.text.xs).text_color(t.dim).child(c.sub))))
      .child(button(t, "mp-map-cf-no", "Cancel", (_e, cx) => { S.confirm = null; cx.notify(); }, { small: true, ghost: true }))
      .child(button(t, "mp-map-cf-yes", c.label, (_e, cx) => { S.confirm = null; c.go(cx); cx.notify(); }, { small: true, primary: !c.danger, danger: c.danger })));
}

// Ships drawn on the map and past ships, watchers left out (bug B11).
export function mapShipFacts(projects) {
  const list = arr(projects);
  // Task P30.SS1.SH1.T10: each agent once: every spacedock of a fleet lists the same agents, so a ship was drawn and counted once per spacedock.
  // Task P30.SS1.SH1.T63: an agent that runs is drawn from the crew (crew.js), one no project lists yet too, and `works` marks
  // the ones every other place counts as working. The Mothball Yard is its Asleep; an agent of a machine not heard from is not drawn.
  const every = fleetShips(list).map((s) => ({ ...factsOf(s.p, s.a, s.live, s), works: s.works }));
  const past = [...every.filter((f) => f.state === "gone"), ...list.flatMap((p) => arr(p?.pastAgents).filter((a) => !isWatcher(a)).map((a) => factsOf(p, a, undefined, undefined, list)))];
  return { every, past, all: every.filter((f) => f.state !== "gone").sort(byRank) };
}

// ------------------------------------------------------------ view
export function mapView(ws, t, cx) {
  drawn(S, pageNews());
  // Task P10.SS1.SH1.T222: no read until the window knows whether a store is joined (see tasksview.js).
  if (liveWaiting()) { try { cx.timer.after(40, (cx2) => { try { cx2.notify(); } catch {} }); } catch {} }
  else if (Date.now() - S.at > (liveUsable() ? 1500 : 6000) && !busy(S)) refresh(cx);
  ensureTick(cx);
  const dev = shared("mp.devMapSel");
  if (dev && dev.at !== S.devAt) { S.devAt = dev.at; S.pendingSel = dev.name ?? null; if (!dev.name) S.sel = null; }
  const { past, all } = mapShipFacts(S.projects);
  const shown = all.slice(0, MAX);
  if (S.pastOpen) S.pastAsked = true;
  S.pastIn = askReads(S.taskProjects ?? S.projects, all, Boolean(S.pastOpen) || (S.at > 0 && all.length === 0), cx);
  if (S.pendingSel) { const f = shown.find((x) => x.a.name === S.pendingSel || x.key === S.pendingSel); if (f) { S.sel = f.key; S.kb = f.key; S.pendingSel = null; } }
  S.facts = shown.filter(inFilter).concat(shown.filter((f) => !inFilter(f)));
  if (S.sel && !shown.some((f) => f.key === S.sel)) S.sel = null;
  const by = {};
  for (const f of all) { const k = countOfShip(f); if (k) by[k] = (by[k] ?? 0) + 1; }
  // Who waits is the status bar's number, asked of the same function.
  const waiting = waitingNow(S.projects);
  if (waiting) by.waiting = waiting; else delete by.waiting;
  const zc = {};
  // Of every ship, also those past the most the map draws, so the zones add up to "All" (task P30.SS2.SH2.T3).
  zc.off = {};
  for (const f of all) { const to = countOfShip(f) ? zc : zc.off; to[f.zone] = (to[f.zone] ?? 0) + 1; }
  const TS = taskSets(S.taskProjects ?? S.projects);
  const nBlocked = TS.blocked.length;
  const top = mapTop(S.W || 900, countsWidth(by, nBlocked));
  const fpB = S.filter && S.filter !== "__loose" ? (S.taskProjects ?? S.projects).find((p) => p.slug === S.filter) : null;
  // All: each project's task once (clones on several machines merged); one spacedock: that spacedock's own (plan task 159).
  const blockedShown = S.filter === "__loose" ? [] : fpB ? taskSets([fpB]).blocked : TS.blocked;
  by.working ??= 0; // the crew's working agents, as every place counts them (crew.js)
  const lost = unheardOf(crewNow(S.projects));
  if (lost.length) by.unheard = lost.length;
  // With the store away the agents counted last stay, with their time, as on the Dashboard: the Map said 0 working
  // (task P30.SS2.SH4.T18).
  const known = agentsKnown(S.projects);
  const workingAsOf = known.at ? ` as of ${hms(known.at).slice(0, 5)}` : "";
  if (known.at) { by.working = known.working; delete by.unheard; }
  by.blockedT = nBlocked;
  by.owner = needsYouNow() ?? 0; // the badge's own number: a part not read yet is not said as 0
  const yours = by.owner ? ` · ${by.owner} waiting on you` : "";
  zc.blockedTasks = blockedShown.length;
  // "At least" while a plan is here in part only (task P30.SS1.SH1.T60).
  const least = plansPart(S.taskProjects ?? S.projects) ? "+" : "";
  const planAge = planOld(S.taskProjects ?? S.projects); // the last whole plan, while a store started again is filled
  zc.blockedLeast = fpB ? (plansPart([fpB]) ? "+" : "") : least;
  const sub = all.length || nBlocked || known.at ? `${by.working ?? 0} working${workingAsOf} · ${by.waiting ?? 0} waiting for orders${nBlocked ? ` · ${nBlocked}${least} ${blockedLabel(nBlocked)}` : ""}${yours}${planAge ? ` · ${planAge}` : ""}` : `${stateText(fleetState(0), FLEET)}${yours}`;
  // Also before its first own read, once the shared list has agents: the header then said less than this page's own bar.
  if ((S.at || all.length) && shared("mp.mapSub") !== sub) cx.spawn(async () => setShared("mp.mapSub", sub));
  const mf = shared("mp.mapFocus");
  if (mf && mf.at !== S.focusAt) {
    S.focusAt = mf.at;
    const Z = ZONES[mf.zone];
    if (Z && Date.now() - mf.at < 15000) {
      S.filter = null; S.zoom = 1.5; S.pan = { x: 0, y: 0 };
      const g0 = geo();
      S.pan = { x: (FOCUS[0] - (Z.rect[0] + Z.rect[2]) / 2) * g0.iw, y: (FOCUS[1] - (Z.rect[1] + Z.rect[3]) / 2) * g0.ih };
    }
  }
  // "map-zoom:<percent>" (palette.js) sets the map's zoom as the +/- buttons do; the request is cleared once taken.
  const mzr = shared("mp.mapZoomReq");
  if (mzr && mzr.at !== S.zoomAt) {
    S.zoomAt = mzr.at;
    if (Date.now() - mzr.at < 15000) { S.zoom = clamp(Number(mzr.zoom) || 1, 0.6, 2.6); S.pan = { x: 0, y: 0 }; }
    cx.spawn(async () => setShared("mp.mapZoomReq", null));
  }
  // One layout per draw, before anything reads a ship's place: the ship size that fits, then every ship's slot.
  S.blkTasks = blockedShown.length;
  const G = fitShips(shown);
  packZones(G, shown);
  const dm = shared("mp.devMap");
  if (dm && dm.at !== S.devMapAt) {
    S.devMapAt = dm.at;
    if (!dm.drop) S.confirm = null;
    if (dm.zoom) { S.zoom = clamp(dm.zoom, 1, 2.6); S.pan = { x: 0, y: 0 }; }
    const f = dm.drop && shown.find((x) => x.a.name === dm.drop.who);
    const o = dm.drop && shown.find((x) => x.a.name === dm.drop.on);
    if (f) {
      const tp = o ? S.pos[o.key] : null, z = ZONES[dm.drop.on];
      const u = tp ? tp.u : z ? (z.rect[0] + z.rect[2]) / 2 : 0.5, v = tp ? tp.v : z ? (z.rect[1] + z.rect[3]) / 2 : 0.5;
      cx.timer.after(1, (cx) => drop(G, f, { u, v, lx: G.ox + u * G.iw, ly: G.oy + v * G.ih - G.gh / 2 }, cx));
    }
  }
  let dropZone = null, dropKey = null;
  if (S.drag?.moved) {
    const o = ghostAt(G, S.drag.lx, S.drag.ly, S.drag.key);
    if (o) dropKey = o.key; else dropZone = zoneAt(S.drag.u, S.drag.v);
  }
  const sel = S.sel ? shown.find((f) => f.key === S.sel) : null;
  const order = [...shown].sort((a, b) => {
    const lift = (f) => (S.drag?.moved && S.drag.key === f.key ? 2 : f.key === S.sel ? 1 : 0);
    return lift(a) - lift(b) || S.pos[a.key].v - S.pos[b.key].v;
  });
  return div().id("mp-map").relative().size_full().overflow_hidden().bg("#17221a")
    .on_size_change((size, cx) => {
      let zm = 1;
      try { zm = Number(settings()?.zoom) || 1; } catch {}
      const w = size.width / zm, h = size.height / zm;
      if (Math.abs(w - S.W) > 2 || Math.abs(h - S.H) > 2) { S.W = w; S.H = h; cx.notify(); }
    })
    .on_mouse_down("left", (ev, cx) => {
      if (S.drag && Date.now() - S.drag.t < 80) return;
      S.drag = null;
      if (S.sel || S.confirm) { S.sel = null; S.confirm = null; cx.notify(); }
      S.panStart = { x: ev.position.x, y: ev.position.y, px: S.pan.x, py: S.pan.y, moved: false };
    })
    .on_mouse_move((ev, cx) => {
      const zm = appZoom(), { lx, ly } = toMap(ev);
      if (S.drag) {
        const d = Math.hypot(ev.position.x - S.drag.x, ev.position.y - S.drag.y);
        if (!S.drag.moved && d < 5) return;
        if (!S.drag.moved) { S.drag.moved = true; if (S.sel === S.drag.key) S.sel = null; }
        S.drag.lx = lx; S.drag.ly = ly;
        S.drag.u = clamp((lx - G.ox) / G.iw, 0, 1); S.drag.v = clamp((ly + G.gh / 2 - G.oy) / G.ih, 0, 1);
        cx.notify();
      } else if (S.panStart) {
        const dx = (ev.position.x - S.panStart.x) / zm, dy = (ev.position.y - S.panStart.y) / zm;
        if (!S.panStart.moved && Math.hypot(dx, dy) < 4) return;
        S.panStart.moved = true;
        S.pan = { x: S.panStart.px + dx, y: S.panStart.py + dy };
        cx.notify();
      }
    })
    .on_mouse_up("left", (_ev, cx) => {
      const d = S.drag;
      S.panStart = null;
      if (d?.moved) { S.drag = null; const f = factByKey(d.key); if (f) drop(G, f, d, cx); }
      else if (d) cx.timer.after(1, () => { if (S.drag === d) S.drag = null; });
    })
    .on_hover((h, cx) => { if (!h && (S.drag || S.panStart)) { const moved = S.drag?.moved; S.drag = null; S.panStart = null; if (moved) cx.notify(); } })
    .on_scroll_wheel((ev, cx) => {
      const dy = ev.delta?.y ?? 0;
      if (!dy) return;
      const z0 = S.zoom, z1 = clamp(z0 * Math.exp(dy * 0.0025), 0.6, 2.6);
      if (Math.abs(z1 - z0) < 0.001) return;
      const { lx, ly } = ev.local_position ? toMap(ev) : { lx: G.W / 2, ly: G.H / 2 };
      const u = (lx - G.ox) / G.iw, v = (ly - G.oy) / G.ih;
      S.zoom = z1;
      const iw = G.iw * (z1 / z0), ih = G.ih * (z1 / z0);
      S.pan = { x: (lx - u * iw) - (G.W / 2 - FOCUS[0] * iw), y: (ly - v * ih) - (G.H / 2 - FOCUS[1] * ih) };
      cx.stop_propagation();
      cx.notify();
    })
    .children(frames(G, dropZone))
    .child(reaSector(t, G))
    .children(signs(t, G, zc, dropZone))
    .children(blockedObjects(t, G, blockedShown))
    .children(order.filter((f) => !S.pos[f.key]?.hidden).map((f) => ghostEl(t, G, f, f.key === dropKey)))
    .children(moreObjects(t, G))
    .when(!S.at || (!all.length && fleetState(0).is === "reading"), (e) => e.child(h_flex().absolute().top(0).left(0).size_full().items_center().justify_center()
      .child(panel(t).px(T.pad.card).h(T.h.row).items_center().text_size(T.text.sm).text_color(t.muted).child("Hailing the fleet…"))))
    .when(S.at > 0 && all.length === 0 && fleetState(0).is !== "reading", (e) => e.child(h_flex().absolute().top(0).left(0).size_full().items_center().justify_center()
      .child(panel(t).p(T.pad.cardRoomy).gap(T.sp.lg).items_center().on_mouse_down("left", stopDown)
        .child(div().text_size(T.text.sm).text_color(t.muted).child(stateText(fleetState(0), { ...FLEET, none: noneRunningText(S.ended?.n ?? 0, S.ended?.all ?? false) })))
        .child(button(t, "mp-map-add", "Add an agent", () => openForm("loose-agent", {}), { small: true, primary: true, iconName: "plus" })))))
    .when(all.length > 0, (e) => e.child(chips(t, all, top.chipsMax)))
    .child(countsBar(t, by, all.length - shown.length, nBlocked, least, all.length, top.countsBelow, workingAsOf))
    // A number only once the list was asked for: the same on every visit, whatever other pages have read.
    .child(syncStrip(t, past, S.pastIn && (Boolean(S.pastAsked) || !liveUsable())))
    .when(Boolean(S.pastOpen), (e) => e.child(pastPanel(t, past, S.pastIn)))
    .when(Boolean(S.moreOpen && S.more?.[S.moreOpen]), (e) => e.child(morePanel(t)))
    .when(Boolean(assimOpen()), (e) => e.child(assimilationScreen(t, G, assimOpen())))
    .when(Boolean(S.blList) && blockedShown.length > 0, (e) => e.child(blockedPanel(t, G, blockedShown)))
    .when(Boolean(S.blList) && blockedShown.length === 0, (e) => e.child(noneBlocked(t, G, zc.blockedLeast ? { is: "reading" } : fleetState(0), fpB?.name)))
    .child(legend(t))
    .when(Boolean(sel) && !S.drag?.moved, (e) => e.child(card(t, G, sel)))
    .when(Boolean(S.confirm), (e) => e.child(confirmBar(t)))
    .when(!S.confirm && Boolean(S.result) && (S.result.level === "busy" ? Date.now() - S.result.at < 60000 : Date.now() - S.result.at < 12000), (e) => e.child(resultBar(t)));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./mapview.js";
import { registerMod } from "./modreg.js";
registerMod("mapview", SELF_MOD);
