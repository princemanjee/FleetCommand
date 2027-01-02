// Right panel: the selected project's agent conversation (from the hp event store).
// Tabs: Conversation (messages + task updates), Activity (everything), Commands (tool calls).
// Collapses to a 60 px rail of agent avatars; hidden altogether in modes without chat (toolbar.js MODES).
// On an agent page it is that agent's chat (filtered to it, messages go to it).
// Automatic message nudges run in `fleetctl watch` (src/supervisor.ts), not on a screen timer.
import { T } from "./tokens.js";
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { theme, run, shared, setShared, exec, layout, settings, appHome, home } from "herdr";
import * as herdrApp from "herdr"; // pickFiles is read from the namespace: a Herdr without it leaves the paperclip saying so
import { liveNews,
  currentSlug, startAgent, loadProject, watchData, liveAgent, crewOfProject, agentsText, terminalsKnown, agentAvatar, fmtTime, hp, toast, iconButton, icon, iconEl,
  openTab, showCenter, clear, OK, BAD, colorFor, tile, openDecisions,
  measure, leadOf, mentionsOf, tourSizes, scrollY, listProjects, selectProject, view, say,
  isEngineProject, sendToAgent, logLocalChat, localChat, keepCenter, firstMateMessage, FIRST_MATE, liveFirstMate, liveReadMoreChat, liveChatLimit,
  screenContext, showFirstMate, noFirstMate, firstMateTalk, watchFirstMateReply, waitingLine, firstMateBusy, sentLineState, sendToFirstMate,
  sentLine, withSent, cachedSpacedock, parseSpacedockSlug, isLocalFleet, recordChatLine, chatKeptTag, withChatKept, unrecordedLocal, fleetctlFor,
  readChatFile, localSpacedockPath, sayArgv, localLine, foundEmpty, agentInTerminal, startFirstMate, awayFirstMate, seen, reachMate, mateComesBack, noteMateHere, withAnswered, SEND_LIMIT_MS,
  pause, claimJob, chatUnread, chatNote, liveInboxNow, liveNewest, isHerdrSlug, WARN, everyPageReady, oldText, liveValues, projectInCopy, repeat, isCurrentBuild, isFirstMateSpace, FIRST_MATE_SPACE_SLUG, firstMateHomeCopy, demo, ORCHESTRATOR, orchestratorTalk, orchestratorTerminal, agentOnShow, shortAgentName, liveHandle, openPath, openerFor, hostOs, planHolds,
} from "./lib.js";
import { drawNews, numberOf } from "./drawpace.js";
import { CHAT_MORE } from "./reads-chat.js";
import { modOf } from "./modreg.js";
import { keepInput, sentOk, sentFailed, sentSuperseded, inputState, waitingInputs, typedLines, terminalLines } from "./ownerkeep.js";
import { temporaryFolder } from "./livestore.js";
import { keepMateLine, mateLines, giveMateLines, laneOf, laneMate, refuseMateLine, refusedMateLines } from "./mateline.js";
import { plainError } from "./ownerinputs.js";
import { bindDraft, clearDraft, draftsStore } from "./drafts.js";
import { readSavedChat, saveChat, asOfText, sharedSaved, savedKey } from "./chatsaved.js";
import { joinEvents, saveKept } from "./chatkept.js";
import * as fs from "./safefs.js";
import { loadConversation, loadFirstMateConversation, forgetConversation, conversationOf } from "./conversation.js";
import { decisionsNow } from "./decisions.js";
import { asksForYes, routeSlug } from "./onechat.js";
import { stageFiles, stagePaste, deliverFiles, fetchFile, splitAttachments, withAttachments, thumbRel, fmtSize, MAX_FILES } from "./attachments.js";
import { RIGHT, LEFT, isCollapsed, togglePanel, chatHidden, rememberLayout, windowWidth, openChat, toggleFullChat } from "./toolbar.js";

// The agent whose page is open (project agents; a loose agent's chat is its own anyway), or null.
const agentCtxOf = () => { const v = view(); return v.kind === "project" && v.tab === "agent" && v.agent ? v.agent : null; };
import { landTick, forgetShown } from "./landpress.js";
import { taskPanel, landEnded, taskNoteMoved, openTaskPanel, closeTaskPanel, panelLeft } from "./taskpanel.js";
import { relTime, kbd } from "./ide.js";
import { answeredLater, asksSomething, formatAnswerLabel, questionAnswer, replyThread, supersededInThread, decisionsPageAnswer, placeOf, readyAsks, readyLines, sameLines } from "./counts.js";
import { loadMailbox, publishCount, readMarksNow } from "./mailbox.js";
import { isPlain, LETTER_PX } from "./answershape.js";
import { answerView, filesText } from "./selectable.js";
import { fileOfRef, onlyShows, openArgs } from "./textrefs.js";
import { traceSend, traceSaid, traceShown, traceChatStart, traceFirstLines } from "./chattrace.js";

// Quick answers to a question addressed to you (buttons + keys while the message list has the keyboard,
// Mailbox-style): [key, label, color (null = muted), text sent].
const QUICK = [["a", "Approve", OK, "Approved. Go ahead."], ["r", "Reject", BAD, "Rejected. Do not do it; tell me the alternative."], ["w", "Wait", null, "Wait. I will get back to you."]];
// The path a picture is opened by: on Windows with backslashes (the Windows file window opens a folder when given "/").
export const picturePath = (path, os = hostOs()) => (os === "windows" ? String(path).replace(/\//g, "\\") : String(path));
// Task P31.SS1.SH1.T35: the app's fs refuses (throws) any path outside the mod's granted folders, and a refusal says
// nothing about the file. The system is asked then, without a shell: the path comes from a message. true: the file is
// there; false: it is not; null: the question could not be asked.
export async function systemSeesFile(path, os = hostOs()) {
  let program = "test";
  let args = ["-f", String(path)];
  if (os === "windows") {
    const full = picturePath(path, os);
    const cut = full.lastIndexOf("\\");
    const folder = full.slice(0, cut), name = full.slice(cut + 1);
    if (/[*?]/.test(name)) return false; // no Windows file has such a name, and where.exe would take it as a pattern
    if (cut < 0 || folder.includes(";") || folder.startsWith("$")) return null; // where.exe would read it as something else
    program = "where.exe";
    args = ["/Q", `${folder.endsWith(":") ? `${folder}\\` : folder}:${name}`];
  }
  try {
    const { code } = await exec(program, args, { timeout: 10000 });
    return code === 0 ? true : code === 1 ? false : null;
  } catch { return null; }
}
// Focus handle of the message list (kept outside the instance: Herdr's in-place reload keeps instance fields only).
const KCM = new WeakMap();
const KC = (o) => { let s = KCM.get(o); if (!s) KCM.set(o, (s = {})); return s; };

// A line the Fleet Admiral ("ty" on the screens) wrote to the whole team.
export const adminTeamLine = (e) => e?.type === "message" && e.from === "ty" && (!e.to || e.to === "all");
// Which names the chat's header row shows (task P30.SS2.SH4.T5): the First Mate's pill alone while its conversation is
// on show, else the project's name and the pill of the agent whose box is open. Never two for one conversation.
export function chatHeads({ project, firstMate, filter }) {
  const fm = Boolean(firstMate);
  return { firstMate: fm, project: Boolean(project) && !fm, filter: Boolean(project) && Boolean(filter) && !fm };
}
// A message's words: every line shown, wrapped to the column's width, never cut off (task P4.SS1.SH1.T15: long
// lines were one cut-off row). The width comes from the row (w_full, flex_1, min_w 0), so it wraps at any width.
// `row`: beside other parts in a row, where it takes the room they leave; in a column it takes the column's width.
export const wrapText = (row = true) => (row ? div().flex_1() : div()).w_full().min_w(0).whitespace_normal();

// Task P10.SS1.SH1.T133 (the owner, 18 Dec): "i only want to seee reports from first mate or director in the chat box
// not every subagent". The main chat lists only lines from or to the First Mate or the Director (and the owner's own
// team lines, which the First Mate answers); every other agent's lines are in that agent's own box, opened from its
// icon in the side strip, which stays on screen while the chat is open or full width.
export const DIRECTOR = "director";
// The names of the main chat's voices: the First Mate, the Director, the Orchestrator (the owner, 27 Dec: its lines were left
// out, task P30.SS2.SH4.T7), and any roster agent marked as a First Mate.
export function mainVoices(project) {
  const out = new Set([FIRST_MATE, DIRECTOR, ORCHESTRATOR]);
  for (const a of project?.agents ?? []) if (a?.firstMate || a?.role === FIRST_MATE || a?.role === DIRECTOR) out.add(a.name);
  return out;
}
// A line the main chat lists: the owner's own lines and lines from the First Mate or the Director (task
// P10.SS1.SH1.T136: a Commander's line to the First Mate showed in the main chat; it is in that Commander's box).
// Task P30.SS2.SH4.T7: what the First Mate and the Orchestrator say to each other is agents talking: it is in the Orchestrator's box.
export const mainLine = (e, voices) => e?.from === "ty" || ((voices.has(e?.from) || sameName(e?.from, ORCHESTRATOR)) && !betweenMates(e));
const MATES = new Set([FIRST_MATE, DIRECTOR, ORCHESTRATOR]);
export const betweenMates = (e) => MATES.has(String(e?.from ?? "").toLowerCase()) && MATES.has(String(e?.to ?? "").toLowerCase())
  && (sameName(e.from, ORCHESTRATOR) || sameName(e.to, ORCHESTRATOR));
// Task P30.SS1.SH1.T91: the one conversation with the First Mate. With the First Mate's own space open (its terminal, or
// its agent page), or no project, the chat lists what FleetCommand's main chat lists: the First Mate writes there, and the
// owner's lines to it are kept there. The saved list (chatsaved.js) goes under this name.
export const FM_CHAT = "first-mate-chat";
/** How often the chat looks whether the open project has come in (ms). */
const AWAIT_EVERY_MS = 250;
const CHAT_KINDS = new Set(["message", "task", "approval"]);
/** FleetCommand itself: its main chat is that conversation too, so it lists the lines typed in the First Mate's space. */
export const isFirstMateHomeProject = (p) => Boolean(p) && isEngineProject(p) && !p.loose && String(p.name ?? "").toLowerCase() === "fleetcommand";
/**
 * `list` with the owner's typed lines `typed` (ownerkeep.js typedLines) in time order. A line this window sent itself is
 * in `list` already, with its input's id: it is not listed twice.
 */
export function withTyped(list, typed) {
  if (!typed?.length) return list;
  const have = new Set(list.map((e) => e?.input).filter(Boolean));
  const more = typed.filter((e) => !have.has(e.input));
  return more.length ? inTime(list, more) : list;
}
/**
 * Two lists of lines, each oldest first, as one (task P30.SS1.SH1.T98: sorting the whole conversation with localeCompare at
 * every draw took 17 ms of its 50 with ten times the owner's lines). At one time those of `a` come first.
 */
export function inTime(a, b) {
  if (!a.length || !b.length) return a.length ? a : b;
  const out = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) out.push(String(b[j].ts) < String(a[i].ts) ? b[j++] : a[i++]);
  while (i < a.length) out.push(a[i++]);
  while (j < b.length) out.push(b[j++]);
  return out;
}
/** Of two lists oldest first, the newest `SHOW` lines of both together. */
const newestOf = (a, b) => inTime(a.slice(-SHOW), b.slice(-SHOW)).slice(-SHOW);
const byTime = (a, b) => { const x = String(a.ts), y = String(b.ts); return x < y ? -1 : x > y ? 1 : 0; };
/** How far apart the copies of one answer are written (ms). */
const ONE_ANSWER_MS = 60 * 1000;
/**
 * Task P30.SS1.SH1.T98: the owner's four lines waited in the First Mate's queue, and its one answer was written to the ledger
 * four times within two seconds, once in the thread of each line ("Removing that one sentence, nothing else." four times at
 * 20:23). An answer with the same words, from and to the same, in another thread within a minute is listed once. The owner's
 * own lines are never left out: the same words sent twice are two lines.
 */
export function answersOnce(list) {
  const last = new Map();
  const out = list.filter((e) => {
    if (e?.type !== "message" || e.from === "ty" || !e.thread) return true;
    const k = `${e.from}|${e.to}|${String(e.text ?? "").trim()}`, at = Date.parse(e.ts), was = last.get(k);
    if (was && was.thread !== e.thread && at - was.at <= ONE_ANSWER_MS) return false;
    last.set(k, { at, thread: e.thread });
    return true;
  });
  return out.length === list.length ? list : out;
}
const NONE = [];
/** `make()` once for as long as nothing in `parts` changes; kept on `o` under `name`. */
const KEEPERS = (globalThis.__fvChatKeepers ??= []); // the chats that keep such lists: one for each of the two looks at most
/** Task P30.SS2.SH2.T9: what those lists were made of holds the project as it was, its whole plan with it. The next draw makes them again. */
export function letChatGo() {
  for (const o of KEEPERS) { delete o.keptLines; delete o.keptSent; o.project = liveNewest(o.project); }
}
function keptWhile(o, name, parts, make) {
  if (!KEEPERS.includes(o)) { KEEPERS.push(o); if (KEEPERS.length > 2) KEEPERS.shift(); }
  const was = o[name];
  if (was && was.parts.length === parts.length && was.parts.every((x, i) => Object.is(x, parts[i]))) return was.value;
  const value = make();
  o[name] = { parts, value };
  return value;
}
// Who leads is looked for among every agent the project ever had, and each question on show asks it.
const LEADS = new WeakMap();
function leadFor(p) {
  if (!p) return leadOf(p);
  const was = LEADS.get(p);
  if (was && was.agents === p.agents && was.n === p.agents?.length) return was.lead;
  const lead = leadOf(p);
  LEADS.set(p, { agents: p.agents, n: p.agents?.length, lead });
  return lead;
}
// Agent names compare without case (task P10.SS1.SH1.T136): a Commander's terminal is `cmd-p16.ss1.sh1.t1`
// (src/dispatch.ts terminalNameOf lower-cases it) while its reports are ledgered by `cmd-P16.SS1.SH1.T1`, so its box
// said "No messages yet" over several reports.
// A draw has about 50 ms of script time (docs/development.md, task P4.SS1.SH1.T10): equal names are the usual case
// and cost nothing, and a name of another length is never lower-cased.
export const sameName = (a, b) => {
  if (!a || !b) return false;
  if (a === b) return true;
  const x = String(a), y = String(b);
  return x.length === y.length && x.toLowerCase() === y.toLowerCase();
};
// A line in the agent `name`'s own box: from it or to it.
// An agent of another machine seen from here is named "<its Task or name>@<machine>" (src/livestore-agents.ts), while its lines
// carry its own name: a Task's agent writes as `cmd-<Task>`, one Task being one agent in every copy; any other name (a First
// Mate runs on each machine) counts only in that machine's copy (`src`). Its box said "No messages yet" over its reports.
export const boxLine = (e, name) => {
  if (sameName(e?.from, name) || sameName(e?.to, name)) return true;
  const at = typeof name === "string" ? name.lastIndexOf("@") : -1;
  if (at <= 0) return false;
  const own = name.slice(0, at), is = (n) => sameName(e?.from, n) || sameName(e?.to, n);
  if (/^P\d+(\.[A-Z]+\d+)+$/i.test(own)) return is(`cmd-${own}`) || is(own);
  return is(own) && Boolean(e?.src) && parseSpacedockSlug(e.src).fleet === name.slice(at + 1);
};
// Every `cmd-` name in an event list, lower-cased, to the spelling its writer used last; one pass per list, kept.
const CMD_NAMES = new WeakMap();
function cmdNames(events) {
  if (!Array.isArray(events)) return new Map();
  let m = CMD_NAMES.get(events);
  if (m) return m;
  m = new Map();
  for (const e of events) {
    const f = e?.from;
    if (typeof f === "string" && f.length > 4 && (f[0] === "c" || f[0] === "C") && /^cmd-/i.test(f)) {
      const k = f.toLowerCase();
      if (f !== k || !m.has(k)) m.set(k, f);
    }
  }
  CMD_NAMES.set(events, m);
  return m;
}
// A project's agents by name in lower case, the first of two alike, gathered once per list: the strip asks for every agent the
// project ever had in each draw, and each asking went through them all (task P30.SS1.SH1.T101).
const ROSTERS = new WeakMap();
function rosterOf(agents) {
  if (!Array.isArray(agents)) return new Map();
  let x = ROSTERS.get(agents);
  if (x?.n !== agents.length) {
    x = { n: agents.length, by: new Map() };
    for (const a of agents) { const k = String(a?.name ?? "").toLowerCase(); if (k && !x.by.has(k)) x.by.set(k, a); }
    ROSTERS.set(agents, x);
  }
  return x.by;
}
// The Task id of the agent `name`, as the ledger and the inbox spell it: its roster entry's task, else the id in a
// report it wrote (`cmd-<Task>`), else its terminal name without `cmd-`; null for an agent with no Task.
export function boxTask(project, events, name) {
  const a = rosterOf(project?.agents).get(String(name ?? "").toLowerCase());
  // Another machine's agent carries its machine ("P1.SS1.SH1.T5@pc", src/livestore-agents.ts): its Task is what comes before.
  const bare = (s) => String(s ?? "").replace(/@[^@]*$/, "");
  if (a?.task) return bare(a.task);
  const n = bare(name);
  if (/^P\d+(\.[A-Z]+\d+)+$/i.test(n)) return n;
  if (!/^cmd-./i.test(n)) return null;
  return (cmdNames(events).get(n.toLowerCase()) ?? n).slice(4);
}
// `fleetctl inbox list <task> --all --json` rows as the box's lines: what was sent to the agent's steering inbox.
export function inboxLines(rows, task, to) {
  if (!Array.isArray(rows)) return [];
  return rows.filter((m) => m && typeof m.line === "string").map((m) => ({
    type: "inbox", id: `inbox:${task}:${m.id ?? m.num}`, ts: m.acceptedAt ?? m.sent ?? "", from: String(m.from ?? "supervisor"), to,
    text: m.line, task, num: m.num, state: m.state ?? null, machine: m.machine ?? null,
  }));
}
// The short label under an agent's icon, two lines that fit the strip: a Commander's Task id as its project,
// sector and ship numbers, then its Task (`P15.2.1` over `T1`; P15.SS2.SH1.T1 and P15.SS3.SH1.T1 differ), else the
// first letters of its name.
export function shortLabel(project, events, name) {
  const task = boxTask(project, events, name);
  const m = task ? /^P(\d+)\.SS(\d+)\.SH(\d+)\.T(\d+)$/i.exec(task) : null;
  if (m) return [`P${m[1]}.${m[2]}.${m[3]}`, `T${m[4]}`];
  const n = String(name ?? "");
  return [n.length > 7 ? `${n.slice(0, 6)}…` : n];
}
/**
 * The icons of the strip and the rail: sideAgents without the agents that do not run (task P30.SS1.SH1.T63: T1 and T7 stood
 * there after they had ended), nor those of a machine not heard from: nobody there reads what is written. `keep`: the box on
 * show, which stays. A voice that is no agent (a watcher) stays. What an ended agent wrote is in All.
 */
export function stripAgents(project, events, keep = null) {
  const all = sideAgents(project, events);
  const bare = (s) => String(s ?? "").replace(/@[^@]*$/, "").toLowerCase();
  // Each one's short name and Task stand as long as the list does; only who runs is asked again with each crew. Worked out
  // before the terminals are known too, or the first draw that knows them does it all.
  let boxes = BOXES.get(all);
  if (!boxes) {
    boxes = { list: all.map((n) => ({ n, name: bare(n), task: bare(boxTask(project, events, n)) })), roster: new Set((project?.agents ?? []).map((a) => bare(a?.name))) };
    BOXES.set(all, boxes);
  }
  if (!terminalsKnown()) return all;
  // Kept with the crew's own answer for the project, which is another one as soon as a terminal or a row moves (T101).
  const c = crewOfProject(project), was = STRIPS.get(c);
  if (was && was.project === project && was.all === all && was.keep === keep) return was.out;
  // One whose last live sign is old may still run, and its machine is reached: it keeps its box.
  const on = [...c.running, ...c.away.filter((m) => m.old).flatMap((m) => m.rows)];
  const names = new Set(on.map((r) => bare(r.name))), tasks = new Set(on.map((r) => bare(r.task)).filter(Boolean));
  const lost = new Set(c.away.filter((m) => !m.old).flatMap((m) => m.rows).map((r) => bare(r.name)));
  const out = boxes.list.filter(({ n, name, task }) => n === keep || names.has(name) || (task ? tasks.has(task) : !boxes.roster.has(name) && !lost.has(name))
    || liveAgent(project, n)).map((x) => x.n);
  STRIPS.set(c, { project, all, keep, out });
  return out;
}
const STRIPS = new WeakMap(), BOXES = new WeakMap();
/** What an icon's dot says: the crew's word on that agent, also one of another machine or a box named by its Task; null when none runs. */
export function stripLive(project, events, name) {
  const own = liveAgent(project, name);
  if (own || !terminalsKnown()) return own;
  const bare = (s) => String(s ?? "").replace(/@[^@]*$/, "").toLowerCase(), task = bare(boxTask(project, events, name));
  const r = crewOfProject(project).running.find((x) => bare(x.name) === bare(name) || (task && bare(x.task) === task));
  return r ? { status: r.state } : null;
}
/** The label for the closed chat's strip, which is narrower: `P21` over `2.2` over `T1`, where `P21.2.2` was cut to "P21…" on every icon. */
export const railLabel = ([top, ...rest]) => { const m = /^(P\d+)\.(\d+\.\d+)$/.exec(top ?? ""); return m ? [m[1], m[2], ...rest] : [top, ...rest]; };
// A Task's numbers are short already, and are never cut by their box: in the dark plain look "P1.2.1" was
// (task P30.SS2.SH3.T5). A name is one line, held to its column and cut at its end (task P31.SS1.SH1.T42): wider
// than the column it spilled out of both sides, and its first letters were gone. The icon's hover has it whole.
export const RAIL_LABEL = 36, STRIP_LABEL = 50;
export const labelLines = (t, lit, lines, id, width = STRIP_LABEL) => v_flex().id(id).items_center()
  .children(lines.map((l, i) => {
    const el = div().id(`${id}-${i}`).text_size(T.text.xs).text_color(lit ? t.accent : t.muted).child(l);
    return lines.length > 1 ? el.flex_none().whitespace_nowrap() : el.min_w(0).max_w(width).truncate();
  }));
// The hover text of an agent's icon: its name, and its Task when it has one.
export function agentTip(project, events, name) {
  const task = boxTask(project, events, name);
  return task && !sameName(`cmd-${task}`, name) ? `${name} · Task ${task}` : task ? `${name} (Task ${task})` : name;
}
// Who gets an icon in the side strip: the project's agents and anyone else who wrote or was written to in its
// conversation (a watcher's post to the owner too), never the owner, the team or a main-chat voice. The roster comes
// first, then the others with the latest line first (a project's ledger holds every Commander that ever reported).
// One icon per agent whatever the case of its name (the roster's spelling wins). One pass per event list and
// project, kept: the rail and the strip ask on every draw.
const SIDE = new WeakMap();
export function sideAgents(project, events) {
  const list = Array.isArray(events) ? events : [];
  const kept = SIDE.get(list);
  if (kept && kept.project === project) return kept.out;
  const seen = new Set(["", "ty", "all"]);
  for (const v of mainVoices(project)) if (!sameName(v, ORCHESTRATOR)) seen.add(String(v).toLowerCase()); // it has a box of its own too
  const out = [];
  const add = (n) => {
    if (typeof n !== "string" || seen.has(n) || seen.has(n.toLowerCase())) return;
    seen.add(n);
    seen.add(n.toLowerCase());
    out.push(n);
  };
  for (const a of project?.agents ?? []) add(a?.name);
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e?.type === "message" || e?.type === "task" || e?.type === "approval") { add(e.from); add(e.to); }
  }
  SIDE.set(list, { project, out });
  return out;
}

// How many of them one draw of the strip shows (task P30.SS1.SH1.T64: a project's ledger holds hundreds of agents, and
// their icons took half of what a draw may); the rest are a click away, and the one in view is always there.
export const STRIP_PAGE = 30;
export function stripPage(names, all, on = null, size = STRIP_PAGE) {
  if (all || names.length <= size) return { names, more: 0 };
  const few = names.slice(0, size);
  if (on && names.includes(on) && !few.includes(on)) few.push(on);
  return { names: few, more: names.length - few.length };
}

const GROUP_MS = 5 * 60 * 1000;
const SHOW = 400;
// How many of them one draw builds (task P30.SS1.SH1.T13, message 30: 400 rows took 50 ms, the runtime cut the draw off and
// the chat stood empty). The rest are a click away.
export const PAGE = 80;
// While draws must be short (drawpace.js, task P30.SS1.SH1.T64): what fills a tall panel.
export const PAGE_LIGHT = 20;
export const STRIP_LIGHT = 15;
/** The `PAGE` lines `back` lines before the end of `list`, with how many are earlier and newer. */
export function chatPage(list, back = 0, size = PAGE) {
  const end = Math.max(Math.min(size, list.length), list.length - Math.max(0, back));
  const from = Math.max(0, end - size);
  return { lines: list.slice(from, end), earlier: from, newer: list.length - end };
}
const FULL = "mp.chatFull"; // chat covers the main column, from the right edge to the sidebar
const READ_W = 820; // readable column width while full
const MAX_PX = 4000;
// Task P30.SS2.SH1.T12: "Earlier" moves the page this many lines back and keeps the line that was on top on screen, with
// EARLIER_LEAD older lines above it.
const EARLIER_STEP = 40;
const EARLIER_LEAD = 3;
const PLACE_TRIES = 50; // looks of 60 ms for a scroll request to show
const sameLine = (a, b) => (a.id != null ? a.id === b.id : a.ts === b.ts && a.text === b.text);
const ease = (x) => 1 - Math.pow(1 - x, 3);

// Ctrl+Enter sends too (the composer row declares "MpChat" while the @ popup is closed). Bound once per app;
// also from a task after a hot reload (which keeps instances without re-running init; illegal in render).
function bindSendKey(cx) {
  if (globalThis.__fvChatSendKeys) return;
  try {
    cx.bind_keys(["MpChat > Input", "MpChatAt > Input"].map((context) => ({ keystroke: "ctrl-enter", action: "mp_chat_send", context })));
    globalThis.__fvChatSendKeys = true;
  } catch (err) { console.warn("chat: send key", err); }
}

/** How often a terminal in which no First Mate was found is looked at again, while a line waits for it. */
const MATE_LOOK_MS = 9000;
/** How long the agent's Stop hook has to write its answer before the window writes what it read from the screen. */
const HOOK_FIRST_MS = 20000;
/** The room of an answer's words in the chat, in characters: the column without the avatar and the edges (item()). */
export const answerCols = (width, full) => Math.max(24, Math.floor((Math.min(width || 380, full ? READ_W : Infinity) - 60) / LETTER_PX / 4) * 4);

// Task P30.SS2.SH4.T10: the end of the chat's list. `scroll_to_item` shows the top of an item that is higher than the list, so
// the end of a long answer stayed under the box. The list ends in a mark of its own (END_MARK_PX), and that is scrolled to.
const END_MARK_PX = 12;
/** When the list is looked at after a draw, each after the one before (ms). */
const END_LOOKS_MS = [80, 250, 700];
/** The most lines a page gets over PAGE for a reader who scrolled up. */
const HELD_MORE = 40;
const scrollPlace = (scroll) => { try { return { y: scroll.offset().y, all: scroll.content_size().height, seen: scroll.viewport_size().height }; } catch { return null; } };
const nearEnd = (at, px) => at.y + at.seen >= at.all - px;
/** Whether the reader is at the end of the list, also while a line just drawn is not in view yet; false once they scrolled up. */
export function atListEnd(chat) {
  const now = scrollPlace(chat.scroll), was = chat.endWas;
  return !now || !was || nearEnd(now, 16) || Boolean(was.end && now.y >= was.y - 1);
}
// Task P30.SS2.SH2.T3: which lines of a page are drawn. 80 of them took up to 54 ms of a draw that may take 50, so only those near
// the part on screen are made; in the place of each other one stands an empty room as high as it was when it was last drawn.
// Each keeps its place among the list's children, for `scroll_to_item` counts them.
const LINES_MORE_PX = 500; // drawn above and below the part on screen
const LINES_LOOK_MS = 100; // how often the chat looks where its reader is
const LINES_BATCH = 12; // lines never drawn before that one draw makes only to learn their height, while the reader is at the end
const LINE_GUESS = 70;
const lineKey = (e, prev) => `${e.id ?? ""}|${e.ts}|${e.type}|${String(e.text ?? "").length}|${prev?.id ?? prev?.ts ?? ""}`;
/**
 * For each line of `list` null when it is to be drawn, else the height of its room. `known`: heights by lineKey; `at`: scrollPlace();
 * `end`: whether the reader is at the end, where the newest lines are first and the others are learned in batches; `keep(e, i)`: one
 * that is drawn wherever it is. `top`: where the reader stands; `more`: some are not learned yet; `fresh`: some are drawn for the first time.
 */
export function lineRooms(list, known, at, end, keep) {
  const keys = list.map((e, i) => lineKey(e, list[i - 1])), hs = keys.map((k) => known.get(k) ?? LINE_GUESS);
  const seen = at.seen || 1200, top = end ? Math.max(0, hs.reduce((n, h) => n + h, 0) - seen) : at.y;
  const rooms = Array(list.length).fill(null);
  let y = 0, more = false, fresh = false, batch = LINES_BATCH;
  const far = hs.map((h) => { const from = y; y += h; return y < top - LINES_MORE_PX || from > top + seen + LINES_MORE_PX; });
  for (let i = list.length - 1; i >= 0; i--) {
    const old = known.has(keys[i]);
    if (far[i] && !keep(list[i], i) && (old || (end && batch-- <= 0))) { rooms[i] = hs[i]; more ||= !old; } else fresh ||= !old;
  }
  return { rooms, keys, hs, top, more, fresh };
}
/** Shows the end of the list, and again when the lines turn out higher than they were (stayAtEnd). */
export function toEnd(chat, lines = Chat.prototype.visible.call(chat).length) {
  chat.scroll.scroll_to_item(lines);
  chat.held = null;
  chat.jumped = null;
  chat.endWas = { y: -Infinity, end: true };
}
/** The window's own copy of the ledger's line `e`, which knows how its sending went; `e` itself when there is none. */
export const ownCopy = (e) => (e.input && localLine(`fm:${e.to}`, e.input)) || e;
/** The chat's line of a kept input (mateline.js): the one this window drew at the press, else made from the backup. */
function keptLine(s) {
  const key = `fm:${s.input.to ?? FIRST_MATE}`;
  const have = localLine(key, s.input.id);
  if (have) return have;
  // Drawn at the press, and not told its id yet: the backup has it a moment before the press's own code knows.
  const pressed = localChat(key).find((l) => l.from === "ty" && l.wait && !l.input && l.text === s.input.text);
  if (pressed) { pressed.input = s.input.id; return pressed; }
  return logLocalChat(key, { to: s.input.to ?? FIRST_MATE, text: s.input.text, ts: s.input.at, input: s.input.id, wait: "away" });
}

// Task P10.SS1.SH1.T234: the owner's chat lines still on their way, from the owner-input backup: after a restart they
// show again, marked "Not yet delivered, retrying", and once one lands its mark goes and the ledger's line takes its
// place. A plain function of the chat view (`v`), so it runs on any view the chat's functions are called with.
export function syncOwnerLines(v) {
  // Task P30.SS1.SH1.T96: the lines kept for the First Mate stand in its conversation after a restart too.
  for (const s of mateLines()) keptLine(s);
  // Task P31.SS1.SH1.T17: one that was not delivered says so after a restart too, with its words.
  for (const s of refusedMateLines()) {
    const key = `fm:${s.input.to ?? FIRST_MATE}`;
    if (!localLine(key, s.input.id)) logLocalChat(key, { to: s.input.to ?? FIRST_MATE, text: s.input.text, ts: s.input.at, input: s.input.id, failed: s.superseded, once: true });
  }
  // A First Mate line sent again through the ledger and landed: its "not delivered" mark goes.
  if (v.fmTo?.name) {
    for (const l of localChat(`fm:${v.fmTo.name}`)) {
      const st = l.input ? inputState(l.input) : null;
      if (st?.delivered && l.failed) { l.failed = null; l.delivered = st.delivered; }
    }
  }
  const p = v.project;
  if (!p?.slug) return;
  const here = new Set([p.slug, v.sendSlug, savedKey(p.slug)].filter(Boolean).map(String));
  const mine = (where) => here.has(String(where)) || here.has(savedKey(where));
  const sent = v.sent ?? [];
  let added = false;
  for (const s of waitingInputs((x) => x.kind === "chat" && mine(x.where))) {
    if (!s.delivered && !sent.some((l) => l.input === s.input.id)) {
      sent.push({ ...sentLine([], s.input.to, s.input.text, s.input.task, Date.parse(s.input.at)), before: Number.POSITIVE_INFINITY, input: s.input.id, failed: s.err || "the window closed before it was sent", of: p.slug, ofHome: isFirstMateHomeProject(p) });
      added = true;
    }
  }
  for (const l of sent) {
    if (!l.input) continue;
    const st = inputState(l.input);
    if (st?.delivered) { if (l.failed) { l.failed = null; l.before = Math.min(l.before ?? 0, 0); } }
    else if (st?.err) l.failed = st.err;
  }
  if (added) v.sent = sent.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
}

/** The name the unsent words for the agent on show are kept under: each terminal has its own. */
const terminalDraft = (to) => `chat:terminal:${to.address}:${to.name}`;
/** How often the chat looks whether another terminal is on show (ms). */
const TERMINAL_LOOK_MS = 500;

export class Chat {
  // The composer shown (`this.input`): the First Mate's while talking to a First Mate, else the team's.
  pickInput() { if (this.termTo && this.termBoxes?.has(this.termTo.address)) this.input = this.termBoxes.get(this.termTo.address); else if (this.teamInput) this.input = !this.fmTo ? this.teamInput : this.fmTo.role === ORCHESTRATOR ? this.orchInput ?? this.fmInput : this.fmInput; }
  // The name the shown composer's unsent words are kept under.
  draftKey() { return this.termTo ? terminalDraft(this.termTo) : !this.fmTo ? "chat:team" : this.fmTo.role === ORCHESTRATOR ? "chat:orchestrator" : "chat:first-mate"; }
  init(cx) {
    this.project = null;
    this.events = [];
    this.doneIds = new Set();
    this.tab = "chat"; // fixed: messages and task updates
    this.filter = null;
    this.pair = null;
    this.lastAt = 0;
    this.madeAt = Date.now();
    this.unread = 0;
    this.w = 380;
    this.hoverMsg = null;
    this.replyTo = null; // event being answered (task id carried along)
    this.scroll = ScrollHandle.new();
    this.linesFollowed = true; // a chat kept over a reload of this file has no such look, and draws every line
    repeat(cx, LINES_LOOK_MS, (cx) => {
      const y = this.linesTop == null ? null : scrollPlace(this.scroll)?.y;
      // Once for each place: a room that is not as high as its line must not have it drawn again and again.
      if (y == null || Math.abs(y - this.linesTop) <= 200 || y === this.linesAsked) return;
      this.linesAsked = y;
      cx.notify();
    }, claimJob("chat.lines"));
    // Two composers: the team's, and the First Mate's while its pill is on (`input` picks the one shown). A placeholder
    // is fixed when the input is made, so the First Mate's has its own (task P8.SS1.SH1.T41: it said "Message the team").
    this.teamInput = InputState.new({ placeholder: "Message the team… or @name" });
    this.fmInput = InputState.new({ placeholder: "Message the First Mate…" });
    this.orchInput = InputState.new({ placeholder: "Message the Orchestrator…" });
    this.input = this.teamInput;
    for (const box of [this.teamInput, this.fmInput, this.orchInput]) this.bindBox(box);
    // An unsent draft survives a page switch and a window restart (task P10.SS1.SH1.T234).
    bindDraft(this.teamInput, "chat:team", (d) => { if (this.input === this.teamInput) this.draft = d; });
    bindDraft(this.fmInput, "chat:first-mate", (d) => { if (this.input === this.fmInput) this.draft = d; });
    bindDraft(this.orchInput, "chat:orchestrator", (d) => { if (this.input === this.orchInput) this.draft = d; });
    this.termBoxes = new Map(); // the box of each agent whose terminal was on show, by its address (task P30.SS2.SH4.T12)
    this.files = []; // staged attachments: { id, name, size, path, image } on this machine
    this.thumbs = new Map(); // a file's local copy -> whether it is there (thumbnails of sent pictures)
    this.draft = "";
    this.atIdx = 0;
    this.atShut = null; // draft at which Esc closed the popup (it reopens once the draft changes)
    // @ popup keys. The Input's own bindings (context "Input") eat ↑ ↓ Enter Tab before any on_key_down,
    // so while the popup is open the composer row declares "MpChatAt" and these bindings — same depth as
    // the Input's, installed later — win. on_key_down on the row stays as a fallback.
    if (!globalThis.__fvChatAtKeys) try {
      const keys = [["up", "mp_at_up"], ["down", "mp_at_down"], ["tab", "mp_at_pick"], ["enter", "mp_at_pick"], ["escape", "mp_at_close"]];
      cx.bind_keys(keys.flatMap(([k, a]) => [{ keystroke: k, action: a, context: "MpChatAt > Input" }, { keystroke: k, action: a, context: "MpChatAt" }]));
      globalThis.__fvChatAtKeys = true; // the keymap is the app's: bind once per process, not per Chat
    } catch (err) { console.warn("chat: @ key bindings", err); }
    bindSendKey(cx);
    // "Chat with …" from the palette / list actions (actions.js chatWith): shared "mp.chatGo" = { name, text, at }.
    this.cgAt = shared("mp.chatGo")?.at;
    // A scripted line for the First Mate (palette "first-mate-say:<text>", shared "mp.fmSay"); one kept from before
    // a restart is not sent again.
    this.fsAt = shared("mp.fmSay")?.at;
    // A scripted team line (palette "chat-say:<text>", shared "mp.chatSay"); one kept from before a restart is not sent again.
    this.csAt = shared("mp.chatSay")?.at;
    // Scripted attachments (palette "chat-attach:<path>", "chat-paste", "chat-send:<text>", shared "mp.chatFiles").
    this.cfAt = shared("mp.chatFiles")?.at;
    // Task detail panel (shared "mp.taskPanel"); only opens that happen after start expand the panel.
    this.tpProject = null;
    this.tpEvents = [];
    this.tpSeenAt = shared("mp.taskPanel")?.at;
    this.otSeen = shared("mp.openTask")?.at;
    try { KC(this).fh = cx.focus_handle(); } catch {}
    traceChatStart();
    // The last list saved in the shared store, in the first frame (task P10.SS1.SH1.T176).
    // Task P30.SS1.SH1.T91: with the First Mate's space open, or no project, the First Mate conversation's.
    { const slug = this.firstMateHome() || shared("mp.fmTalk") ? FM_CHAT : currentSlug(), saved = slug ? sharedSaved(slug) : null;
      // Which of the lines the first frame shows ask something is found out here, not while it draws (T101).
      if (saved) { for (const e of saved.events.filter((x) => x?.type === "message").slice(-15)) asksForYes(e); this.showSaved(saved, slug); } }
    // A scripted line or draft (chat-say, chat-type, chat-send, first-mate-say) is taken when the chat draws, and an
    // idle chat did not draw for minutes, so the line waited (the proof window, 21 Dec): the watch asks for a frame.
    const scripted = () => {
      const cs = shared("mp.chatSay"), cf = shared("mp.chatFiles"), fs = shared("mp.fmSay");
      return Boolean((cs && cs.at !== this.csAt) || (cf && cf.at !== this.cfAt) || (fs && fs.at !== this.fsAt));
    };
    watchData(cx, (cx) => { if (scripted()) cx.notify(); if (!chatHidden()) this.reload(cx, true); }, 3000, "chat", () => !chatHidden() || scripted());
    // A link that is cut or back changes no line, so nothing else asks for a frame (task P30.SS1.SH1.T26).
    repeat(cx, 3000, (cx) => {
      // A landing is followed from here, chat hidden or not (task P30.SS2.SH5.T14).
      if (!shared("mp.taskPanel")?.slug) forgetShown("panel");
      landTick("panel", cx, (cx) => cx.notify(), landEnded(this));
      this.mateTick(cx); // before the test: a kept line goes out with the chat hidden too (task P30.SS1.SH1.T96)
      if (chatHidden() || isCollapsed(RIGHT)) return;
      // A line on its way says so by the clock (lib.js sentLineState).
      if ((this.drawn ?? []).some((e) => e?.wait)) { cx.notify(); return; }
      if (shared("mp.taskPanel")?.slug ? taskNoteMoved(this) : this.drawn && this.note(this.drawn) !== this.noted) cx.notify();
    }, isCurrentBuild);
    // Another terminal on show changes who the box offers, and nothing else may ask for a frame (task P30.SS2.SH4.T12).
    repeat(cx, TERMINAL_LOOK_MS, (cx) => {
      if (!chatHidden() && !isCollapsed(RIGHT) && (agentOnShow()?.address ?? null) !== (this.termOn?.address ?? null)) cx.notify();
    }, isCurrentBuild);
    cx.spawn(async () => this.ensureRoom());
  }
  // What a composer does with the keys.
  bindBox(box) {
    // Enter: completes the highlighted @name while the popup is open, otherwise sends.
    box.on("submit", (_e, cx) => {
      if (box !== this.input) return; // another box took its place meanwhile: its words are not this one's
      if (this.atOpen()) { this.completeAt(this.atMatches()[this.atIdx]?.name, cx); return; }
      if (Date.now() - (this.atDoneAt ?? 0) < 200) return; // the same Enter already completed a name
      this.send(cx);
    });
    // Draft text drives the @ autocomplete and the "who answers" hint under the composer.
    box.on("change", (_e, cx) => { if (box !== this.input) return; const v = box.value(); if (v !== this.draft) this.atIdx = 0; this.draft = v; cx.notify(); });
    // Ctrl+V / Cmd+V with a picture and no text on the clipboard: the picture is attached (task P4.SS1.SH1.T21).
    box.on("paste_other", (_e, cx) => this.pasteImage(cx));
  }

  // ------------------------------------------------------------ the agent whose terminal is on show (task P30.SS2.SH4.T12)
  // On 27 Dec the owner had an agent's terminal open and typed a yes for it; the box knew only the First Mate and the
  // Orchestrator, and the Orchestrator got it. `termOn` is the agent on show, which the box offers; `termTo` the same agent while
  // the box writes to it. Opening a terminal picks it, one click over the box picks another, and leaving the terminal goes back
  // to who had the lines before. Each terminal has a box of its own, so words begun for one never go to the next.
  followTerminal(cx) {
    const on = agentOnShow(), was = this.termOn;
    this.termOn = on;
    if ((on?.address ?? null) === (was?.address ?? null)) {
      if (this.termTo && on && on.name === this.termTo.name) this.termTo = on;
      return;
    }
    if (this.termTo) this.leaveTerminal();
    // The First Mate's or the Orchestrator's own terminal: its conversation, whose lines are kept and wait for it.
    const mate = on?.role ? (on.role === ORCHESTRATOR ? orchestratorTalk() : { address: on.address, name: on.name, machine: on.machine, label: on.machine ? `First Mate · ${on.machine}` : "First Mate", context: screenContext() }) : null;
    const same = (f, g) => Boolean(f) === Boolean(g) && (!f || ((f.role ?? null) === (g.role ?? null) && (f.machine ?? null) === (g.machine ?? null)));
    const back = this.mateWas;
    // Back to who had the lines before, unless another was picked meanwhile.
    if (back && !mate) { this.mateWas = null; if (same(this.fmTo, back.now)) this.talkTo(back.fmTo, back.fmLeft, cx); }
    if (mate && !same(this.fmTo, mate)) {
      this.mateWas = { ...(back ?? { fmTo: this.fmTo, fmLeft: this.fmLeft }), now: mate };
      this.talkTo(mate, false, cx);
    }
    if (on && !on.role) cx.timer.after(1, (cx) => this.takeTerminal(on, cx)); // a box cannot be made while drawing
  }
  talkTo(f, left, cx) {
    const at = Date.now(), home = this.firstMateHome();
    this.fmTo = f ? { ...f, at } : null;
    this.fmLeft = Boolean(left);
    this.mateBox = false;
    this.pickInput();
    try { this.draft = this.input.value(); } catch {}
    this.ftAt = f ? at : this.ftAt;
    const kept = this.fmTo;
    cx.timer.after(1, (cx) => { if (this.fmTo === kept && (kept || shared("mp.fmTalk"))) setShared("mp.fmTalk", kept); if (home !== this.firstMateHome()) this.reload(cx); cx.notify(); });
  }
  terminalBox(to) {
    const box = InputState.new({ placeholder: "Message this agent…" });
    this.bindBox(box);
    bindDraft(box, terminalDraft(to), (d) => { if (this.input === box) this.draft = d; });
    return box;
  }
  // The box writes to that agent from here; only while its terminal is still the one on show.
  takeTerminal(on, cx) {
    if (this.termOn?.address !== on.address) return;
    const boxes = (this.termBoxes ??= new Map());
    let box = liveHandle(boxes.get(on.address));
    if (!box) {
      try { box = this.terminalBox(on); } catch { return; } // the box says who has the lines still
      boxes.set(on.address, box);
      if (boxes.size > 12) boxes.delete(boxes.keys().next().value);
    }
    this.termTo = this.termOn;
    this.replyTo = null;
    this.pickInput();
    try { this.draft = this.input.value(); } catch {}
    toEnd(this);
    cx.notify();
  }
  // Another one gets the lines; the agent on show stays on offer.
  leaveTerminal() {
    if (!this.termTo) return;
    this.termTo = null;
    this.pickInput();
    try { this.draft = this.input.value(); } catch {}
  }
  /**
   * One line of the owner into that agent's own terminal, on its machine, as he wrote it: no screen line before it, nothing
   * after it. Kept as an owner input first. It has no `act`: it is typed once, at his press, and never again by itself (a yes
   * for one question must not answer a later one), and no record another program writes can have the window type there. One
   * that did not arrive is back in its box. `typed`: his own words when files went along.
   */
  sendTerminal(cx, to, text, typed = text) {
    const box = this.termBoxes.get(to.address);
    const set = (v) => { box?.set_value(v); if (this.input === box) this.draft = v; };
    const line = { type: "message", from: "ty", to: to.name, text, ts: new Date().toISOString(), terminal: to.address, once: true, saving: true };
    this.termSent = [...(this.termSent ?? []), line].slice(-20);
    set("");
    toEnd(this);
    cx.notify();
    const drop = () => { this.termSent = this.termSent.filter((l) => l !== line); };
    const free = () => { try { return !String(box?.value() ?? "x").trim(); } catch { return false; } };
    // One line at a time: two programs that type at once come out in any order.
    const before = this.termTurn;
    let over = () => {};
    this.termTurn = new Promise((r) => { over = r; });
    cx.spawn(async (cx) => {
      await before;
      try { await this.typeTerminal(cx, { to, text, typed, line, set, drop, free }); } finally { over(); }
    });
  }
  async typeTerminal(cx, { to, text, typed, line, set, drop, free }) {
    let input = null;
    try {
      input = await keepInput({ kind: "terminal", where: to.slug, to: to.name, machine: to.machine, terminal: to.address, text });
    } catch (e) {
      const again = free();
      if (again) { drop(); set(typed); } else Object.assign(line, { saving: false, failed: "not saved on this computer, so not sent" });
      toast("Not kept, so not sent", `Your message could not be saved on this computer (${String(e?.message ?? e)})${again ? "; it is back in the box" : ""}.`, "error");
      cx.notify();
      return;
    }
    Object.assign(line, { input, saving: false, wait: "sending" });
    clearDraft(terminalDraft(to), typed);
    cx.notify();
    const { err, queued } = await sendToFirstMate({ address: to.address, name: to.name, machine: to.machine }, text);
    line.wait = null;
    if (!err) { sentOk(input); Object.assign(line, { delivered: new Date().toISOString(), queued }); }
    else if (free()) { drop(); set(typed); sentSuperseded(input, `not delivered (${err}); the words went back into the box`); }
    else { line.failed = err; sentFailed(input, err); }
    if (err) toast(`Not delivered to ${to.name}`, `${err}. ${line.failed ? "It is marked in the chat" : "Your words are back in the box"}; it is not sent again by itself.`, "error");
    if (atListEnd(this)) toEnd(this);
    cx.notify();
  }

  // ------------------------------------------------------------ message list keys
  // A / R / W answer the hovered (or keyboard-selected) question to you; ↑ ↓ move between questions,
  // Enter replies to it in the composer, Esc goes back to the composer.
  listKey(e, cx) {
    const k = e.key, m = e.modifiers ?? {};
    if (m.control || m.alt || m.platform || !KC(this).fh?.is_focused?.()) return;
    const list = this.visible();
    const allEv = this.sentEvents();
    const asks = list.map((x, i) => ((x.type === "message" || x.type === "approval") && x.from !== "ty" && !x.fm && x.to === "ty" && asksSomething(x) && ((st) => !st.answered && !st.page)(this.questionState(x, allEv)) ? i : -1)).filter((i) => i >= 0);
    const cur = this.hoverMsg != null && asks.includes(this.hoverMsg) ? this.hoverMsg : asks.includes(this.selMsg) ? this.selMsg : null;
    const q = QUICK.find(([key]) => key === k);
    if (q && cur != null) this.answerAsk(cx, list[cur], q[0], q[3]);
    else if ((k === "up" || k === "down") && asks.length) {
      const at = cur == null ? (k === "up" ? asks.length : -1) : asks.indexOf(cur);
      this.selMsg = asks[Math.max(0, Math.min(asks.length - 1, at + (k === "up" ? -1 : 1)))];
      this.hoverMsg = null;
      try { this.scroll.scroll_to_item(this.selMsg); } catch {}
    }
    else if (k === "enter" && cur != null) { this.leaveTerminal(); this.replyTo = list[cur]; this.input.focus(); }
    else if (k === "escape") this.input.focus();
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  // ------------------------------------------------------------ full width
  // Column width that reaches the sidebar: window - sidebar - 1 px divider - 10 px gap.
  fullPx() {
    // Window width (logical px) minus the sidebar as it really is (measured) minus divider + gap.
    const z = tourSizes();
    const vw = globalThis.window?.viewport_size?.()?.width ?? 0;
    const side = z.side?.w ?? (shared(LEFT.key) ? LEFT.rail : LEFT.open);
    // Layout sizes are in unzoomed px; the window is measured zoomed (Ctrl +/- zoom) — convert.
    let zoom = 1;
    try { zoom = Number(settings()?.zoom) || 1; } catch {}
    // The status bar spans the sidebar, the page and the chat. The LCARS frame stands beside them, and is not theirs (task
    // P30.SS2.SH4.T7: the full chat ran out of the window on the right, "Earlier" with it).
    const bar = windowWidth(), room = bar > 0 && bar < vw ? bar : vw;
    if (vw > 0) return Math.max(RIGHT.open, Math.floor((room - side - 1) / zoom - 10));
    const center = z.center?.w ?? 0;
    return Math.round(this.curPx() + Math.max(0, center) + 10);
  }
  // Older running layouts cap the chat at 760 px: lift the cap (and the main column's min) once.
  ensureRoom() {
    if (this.roomOk) return null;
    this.roomOk = true;
    const tree = JSON.parse(JSON.stringify(layout() ?? null));
    let changed = false;
    const walk = function walk(n) {
      if (!n || typeof n !== "object") return;
      if (n.id === RIGHT.id && (n.max ?? 0) < MAX_PX) { n.max = MAX_PX; changed = true; }
      if (n.id === RIGHT.id && (n.min ?? 0) > 0) { n.min = 0; changed = true; } // hidden modes slide it to 0
      if (n.id === "mp-main-col" && n.min !== 0) { n.min = 0; changed = true; }
      for (const c of n.children ?? []) walk(c);
    };
    walk(tree);
    if (!changed) return null;
    keepCenter(tree);
    return exec("herdr-app", ["do", "layout.set", "--layout", JSON.stringify(tree)], { timeout: 20000 }).catch(() => run("layout.set", { layout: tree }));
  }
  slide(cx, from, to) {
    const steps = 10;
    this.sliding = true;
    this.px = to;
    for (let i = 1; i <= steps; i++) {
      cx.timer.after(i * 18, () => {
        run("layout.resize", { id: RIGHT.id, px: Math.round(from + (to - from) * ease(i / steps)) });
        if (i === steps) this.sliding = false;
      });
    }
  }
  curPx() { return Math.round((this.w ?? RIGHT.open - 20) + 20); }
  toggleFull(cx) {
    const on = !this.fullOn;
    this.fullOn = on;
    if (on) rememberLayout("right", "open"); // so that a restart shows it again
    setShared(FULL, on);
    this.slide(cx, this.curPx(), on ? this.fullPx() : RIGHT.open);
    this.newestAfterWidth(cx);
  }
  // Task P30.SS2.SH4.T7: another width wraps the lines anew, and the list then stood hours back. The newest line is shown again,
  // unless earlier lines were asked for.
  newestAfterWidth(cx) {
    if (this.back) return;
    for (const ms of [50, 400]) cx.timer.after(ms, (cx) => {
      if (this.back || isCollapsed(RIGHT)) return;
      try { toEnd(this); } catch {}
      cx.notify();
    });
  }
  collapse(cx) {
    rememberLayout("right", "rail");
    const start = this.fullOn ? this.curPx() : undefined;
    if (this.fullOn) { this.fullOn = false; setShared(FULL, false); }
    togglePanel(RIGHT, cx, start);
  }
  // Keeps the column in step with shared("mp.chatFull") set elsewhere, the window and the sidebar.
  syncFull(cx) {
    if (this.sliding || isCollapsed(RIGHT)) return;
    const want = Boolean(shared(FULL));
    let to = null;
    if (want !== Boolean(this.fullOn)) { this.newestAfterWidth(cx); this.fullOn = want; to = want ? this.fullPx() : RIGHT.open; }
    // `__fvChatRefull`: the panels were set outright (toolbar.js forceMode), so the column is not as wide as asked last.
    else if (want) { const px = this.fullPx(); if (globalThis.__fvChatRefull || Math.abs(px - (this.px ?? 0)) > 4) to = px; }
    if (to == null) return;
    this.px = to;
    globalThis.__fvChatRefull = false;
    cx.spawn(async () => { await this.ensureRoom(); run("layout.resize", { id: RIGHT.id, px: to }); });
  }

  // Conversation filter: click an agent's name/avatar in a message (or a rail avatar); a removable
  // pill in the header shows it. Messages go to the team unless @one-agent or a reply.
  // The tutorial can pick a chat filter (shared "mp.chatPick" = { name, at }).
  pickFromTour() {
    const cp = shared("mp.chatPick");
    if (cp && cp.at !== this.pickAt) { this.pickAt = cp.at; this.pick(cp.name ?? null); }
  }
  pick(name) {
    this.filter = name ?? null;
    this.pair = null;
  }
  // What was sent to the inbox of the agent `name`, kept in `boxInbox[name]` (task P10.SS1.SH1.T136). Task P30.SS1.SH1.T26: with
  // the local copy, what other machines' inboxes hold comes from its log and no program asks them; this machine's own inbox
  // is read here (`fleetctl inbox list`, at most every 20 s). Without a copy it is read where the plan lives, as before.
  // A read that fails keeps the lines there were and sets `failed`.
  loadBoxInbox(cx, name, { force = false } = {}) {
    const p = this.project;
    if (!p || p.loose || !name || mainVoices(p).has(name)) return;
    const task = boxTask(p, this.events, name);
    if (!task) return;
    this.boxInbox ??= {};
    const live = liveInboxNow(p.name, task);
    const mine = live ? (this.convCopies ?? [p.slug]).map((s) => cachedSpacedock(s)).find((x) => x?.path && isLocalFleet(x.fleet)) : null;
    // `own`: the rows of the last inbox read that worked; until one did, this machine's come from the copy too.
    // A message carried here from another machine is in both under one request, and is this machine's line (P30.SS1.SH1.T85).
    const linesOf = (own) => {
      const held = new Set((own ?? []).map((r) => r?.request).filter(Boolean));
      return inboxLines([...(live ?? []).filter((r) => !own || (!r.here && !held.has(r.request))), ...(own ?? [])], task, name)
        .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    };
    const kept = this.boxInbox[name];
    if (live) this.boxInbox[name] = { at: 0, busy: false, own: null, failed: false, ...kept, lines: linesOf(kept?.own ?? null) };
    if (live && !mine) { this.boxInbox[name].failed = false; return; }
    if (kept && (kept.busy || (!force && Date.now() - kept.at < 20000))) return;
    this.boxInbox[name] = { own: null, failed: false, lines: [], ...this.boxInbox[name], busy: true, at: Date.now() };
    const sd = mine ?? cachedSpacedock(this.sendSlug ?? p.slug) ?? cachedSpacedock(p.slug);
    const root = sd?.path;
    cx?.spawn?.(async (cx) => {
      const r = await fleetctlFor(sd?.fleet ?? p.fleet, ["inbox", "list", task], { all: true, json: true, ...(root ? { root } : {}) }, 20000).catch(() => null);
      let rows = null;
      try { rows = r?.ok ? (r.json ?? JSON.parse(r.out)) : null; } catch { rows = null; }
      const read = Array.isArray(rows), was = this.boxInbox[name];
      this.boxInbox[name] = { at: Date.now(), busy: false, own: read ? rows : was?.own ?? null, failed: !read, lines: read ? linesOf(rows) : was?.lines ?? [] };
      if (this.filter === name) { if (atListEnd(this)) toEnd(this); cx.notify(); }
    });
  }
  // What the chat says when the lines on screen are not the newest (task P30.SS1.SH1.T26), or null: of the machines whose lines
  // are listed (a laptop asleep that wrote nothing here is no news), and in another machine's agent's box of that machine.
  note(list) {
    const p = this.project;
    if (this.firstMateHome()) return this.homeNote(list);
    if (!p || this.fmTo || isHerdrSlug(p.slug)) return null;
    const all = this.convCopies?.length ? this.convCopies : [p.slug];
    const f = this.pair ? null : this.filter;
    const at = f ? /@([^@]+)$/.exec(f)?.[1] : null;
    const theirs = at ? all.filter((s) => parseSpacedockSlug(s)?.fleet === at) : [];
    // A line of an inbox names the machine it was sent on, not the copy.
    const copyOn = (m) => (m ? all.find((s) => parseSpacedockSlug(s)?.fleet === m) : null);
    const from = new Set(list.map((e) => e.src ?? copyOn(e.machine)).filter(Boolean));
    const said = chatNote(theirs.length ? theirs : list.length ? all.filter((s) => from.has(s)) : all, list.length > 0);
    // While an agent's box is read for the first time, its empty list is not "nobody has written" (the rule of mailbox.js).
    const box = f ? this.boxInbox?.[f] : null;
    const inbox = box?.failed ? `What was sent to ${f} could not be read. FleetView tries again by itself.` : box?.busy && !box.own && !list.length ? `Reading what was sent to ${f}…` : null;
    return [said ?? (list.length ? null : chatUnread(p.slug)), inbox].filter(Boolean).join(" ") || null;
  }

  // How old the lines are: a saved list's time, or that of the local copy until the store or this machine's own records were
  // read (task P30.SS1.SH1.T64); "" when they are current, or while the copy's own time is not known yet.
  oldAs() { return this.asOf ? asOfText(this.asOf) : liveValues().asOf != null ? oldText() : ""; }
  // Task P30.SS1.SH1.T91: whether the chat is the one conversation with the First Mate: its own space is open (its
  // terminal or its agent page: both are that space), or no project is. Not after the pill's × (`fmLeft`), which goes
  // back to the space's own list (or the list of projects) until another project opens or the window starts again.
  // Task P30.SS2.SH4.T17: while the pill is the First Mate or the Orchestrator the lines are that conversation's, whatever
  // project is open (the owner's window on mempalace listed mempalace's empty chat under the First Mate's pill).
  firstMateHome() {
    if (demo()) return false;
    if (this.fmTo) return true;
    if (this.fmLeft) return false;
    const s = currentSlug(), p = this.project;
    return p ? p.slug === s && isFirstMateSpace(p) : !s || isFirstMateSpace(s);
  }
  // Whether the lines held are that conversation's (a reload has read them, or the saved list is drawn).
  homeLines() { return this.eventsSlug === FM_CHAT && this.firstMateHome(); }
  // What stands over the First Mate conversation when its lines are not the newest, or nothing can be sent; null when all is well.
  homeNote(list) {
    const h = this.homeChat, out = [];
    const copies = this.convCopies?.length ? chatNote(this.convCopies, list.length > 0) : null;
    if (copies) out.push(copies);
    else if (h?.why === "unread" && list.length) out.push(`The First Mate's messages in ${h.name} could not be read just now. These are the last lines read.`);
    return out.join(" ") || null;
  }
  // Task P30.SS1.SH1.T91: a chat with no line says which conversation it is and why it is empty, in words; never a bare
  // empty panel. `note`: what note() gave (a read that failed, a machine out of reach).
  emptyText(note = null) {
    const p = this.project;
    // Task P30.SS2.SH4.T12: while the box writes to the agent whose terminal is open, no other is named as who gets the line.
    if (this.termTo) return `No lines from you to ${this.termTo.name} yet. Write below: it is typed into its terminal, just as you write it, and kept here.`;
    if (this.firstMateHome()) {
      const h = this.homeChat, what = this.mateBox ? "These are the Orchestrator's own lines" : "This is your conversation with the First Mate";
      const send = Chat.prototype.mateAway.call(this) ? "" : this.fmTo ? ` Write below: it is typed into ${this.fmTo.role === ORCHESTRATOR ? "the Orchestrator" : "the First Mate"}'s terminal with the screen you are on, and kept here.`
        : " No First Mate runs on this machine now: start it with the First Mate button.";
      if (this.eventsSlug !== FM_CHAT || !h) return `${what}. Reading its messages…`;
      if (h.why === "none") return `${what}, which the FleetCommand project keeps. It is empty because FleetCommand is not a project on this computer, so there is no kept line to read.${send}`;
      const where = `${h.name}${h.path ? ` (${h.path})` : ""}`;
      if (h.why === "unread") return `${what}, kept in ${where}. It is empty because its messages could not be read just now; FleetView tries again by itself.`;
      if (note) return `${what}, kept in ${where}. It is empty because: ${note}`;
      return `${what}, kept in ${where}. It is empty because neither of you has written in it yet.${send}`;
    }
    if (this.fmTo) {
      const label = this.fmTo.label ?? "the First Mate";
      const kept = p && isEngineProject(p) ? `as the project ${p.name} keeps it` : "as this window holds it";
      return `This is your conversation with ${label}, ${kept}. It is empty because neither of you has written in it there yet. Write below: it is typed into its terminal with the screen you are on. Press × on the pill to go back to the team chat.`;
    }
    if (!p) return null;
    if (note) return note;
    if (isEngineProject(p)) return p.loose
      ? "No messages yet. Write below to brief the team, or @name to ask one agent."
      : `No messages yet in the team chat of ${p.name}: nobody has written in it. Write below to brief the team, or @name to ask one agent.`;
    const kind = p.fm ? "a project run by firstmate" : "a plain Herdr space";
    return `This is ${p.name}, ${kind}: it has no team chat, so only the lines you type here into its agents' terminals are listed. It is empty because you have typed none. Write @name and a message: it is typed into that agent's terminal.${p.fm ? " firstmate itself listens in its own space; its questions are under Decisions." : ""}`;
  }

  // Lines on screen for the open spacedock while its project is not loaded yet (the window just started).
  openingList() { return !this.project && Boolean(this.eventsSlug) && savedKey(this.eventsSlug) === savedKey(currentSlug()) && this.events.length > 0; }
  // The saved list on screen at once, marked "as of" (task P10.SS1.SH1.T176, the live store's D10).
  showSaved(saved, slug) {
    this.events = saved.events;
    this.eventsSlug = slug;
    this.asOf = saved.at;
    this.savedFrom = saved;
    this.savedVoices = new Set(saved.voices.length ? [...saved.voices, ORCHESTRATOR] : []); // saved before it was a voice
    toEnd(this);
  }
  // A list to draw before the project is known (task P10.SS1.SH1.T176): what this window saved last, marked "as of"
  // (the shared store's copy is drawn in init, the first frame; else the saved file), then this machine's chat file
  // read straight from the saved folder. None of it needs fleetctl.
  // Task P30.SS1.SH1.T91: `home`: the First Mate conversation (its own space open, or no project): its saved list, then
  // FleetCommand's chat file on this machine, found in the fleet home's list.
  async opening(slug, cx, home = false) {
    const key = home ? FM_CHAT : slug;
    const still = () => (home ? this.firstMateHome() : currentSlug() === slug);
    if (!key || this.project || this.openedFor === key) return;
    if (this.events.length && !(this.asOf && savedKey(this.eventsSlug) === savedKey(key))) return;
    this.openedFor = key;
    let saved = this.events.length ? this.savedFrom : null;
    if (!saved) {
      saved = await readSavedChat(key);
      if (!still() || this.events.length) return;
      if (saved?.events.length) {
        await readyAsks(saved.events, pause, 20, asksForYes); // the lines a window that opens draws first (task P30.SS1.SH1.T101)
        if (!still() || this.events.length) return;
        this.showSaved(saved, key);
        cx.notify();
      }
    }
    // Nothing saved yet (the first start): the folder from the fleet home's list of spacedocks, read as a file.
    const copy = home && !saved?.path ? await firstMateHomeCopy().catch(() => null) : null;
    const path = saved?.path ? (saved.fleet && saved.fleet !== "local" ? null : saved.path) : home ? copy?.path ?? null : saved ? null : await localSpacedockPath(slug);
    const fresh = path ? await readChatFile(path) : null;
    if (!fresh?.length || !still() || this.project) return;
    // Task P30.SS1.SH1.T96: beside the saved lines, never in their place: this machine's file holds no line of the others, and
    // after a restart their lines were gone from the screen, then from the saved list too.
    const joined = joinEvents(saved?.events, fresh);
    await readyAsks(joined, pause, 20, asksForYes);
    if (!still() || this.project) return;
    this.events = joined;
    this.eventsSlug = key;
    if (home) this.homeChat ??= { home: null, name: copy?.name ?? "FleetCommand", path, why: null };
    this.savedVoices ??= mainVoices(null);
    this.asOf = joined.length > fresh.length ? saved.at : null;
    toEnd(this);
    cx.notify();
  }

  // `quiet`: the view's own loop asked, so it draws only when it shows something else than before (drawpace.js drawNews).
  reload(cx, quiet = false) {
    return cx.spawn(async (cx) => {
      const slug = currentSlug();
      const homeAtStart = !this.project && this.firstMateHome();
      await this.opening(slug, cx, homeAtStart);
      // Read before the projects are built from the local copy, there was no project ("Open a project to chat with its team"
      // stood over the opened one) until a later reload (task P30.SS1.SH1.T26).
      if (slug && !this.project && !homeAtStart) await everyPageReady(cx);
      if (!slug) this.pickList = (await listProjects().catch(() => [])).filter((x) => !x.loose);
      const project = slug ? await loadProject(slug) : null;
      const switched = project?.slug !== this.project?.slug;
      if (switched && project) this.fmLeft = false;
      // Task P30.SS1.SH1.T91: the First Mate's own space, or no project: the one conversation with the First Mate, read
      // where FleetCommand keeps it. A Herdr space has no log of its own, so its chat stood empty over 341 messages.
      const home = !demo() && (Boolean(this.fmTo) || (!this.fmLeft && (project ? isFirstMateSpace(project) : !slug || isFirstMateSpace(slug))));
      const key = home ? FM_CHAT : slug;
      // One conversation on every machine (task P10.SS1.SH1.T91): every real machine's copy of the project, merged;
      // `sendSlug` is where a new line goes (the plan home's copy).
      const conv = home ? await loadFirstMateConversation({ fresh: !isCollapsed(RIGHT) }) : await loadConversation(slug, { fresh: !isCollapsed(RIGHT) });
      if (conv.kept) saveKept(conv.kept).catch(() => {});
      const marks = await readMarksNow().catch(() => null);
      if (marks && Array.isArray(marks.done)) this.doneIds = new Set(marks.done);
      // A read that came back empty never draws over the lines on screen for the same project (task T176: at the
      // window's start the project list may not be in yet, and the conversation then reads nothing).
      const keep = key && conv.events.length === 0 && this.events.length > 0 && savedKey(this.eventsSlug) === savedKey(key);
      const events = keep || sameLines(this.events, conv.events) ? this.events : conv.events;
      // Gone through here once, in a step of its own, so that the draw finds it done (task P30.SS1.SH1.T98).
      if (events !== this.events) { await pause(1); readyLines(events); await pause(1); await readyAsks(events, pause, 80, asksForYes); }
      // Which agents have an icon: hundreds are gone through once for each list of lines and each build of the project (T101).
      if (project) { await pause(1); stripAgents(project, events, this.filter); await pause(1); }
      const wasSaved = Boolean(this.asOf);
      if (!keep) { this.asOf = null; this.eventsSlug = key; }
      this.sendSlug = conv.send;
      this.convMany = conv.many;
      this.convCopies = conv.copies ?? [];
      if (home) {
        // The lines on screen stand while a read gives none: why it gave none is not why the list is empty.
        this.homeChat = keep && this.homeChat ? this.homeChat : { home: conv.home, name: conv.name, path: conv.path, why: conv.why };
        if (conv.send) this.fmSlugSeen = conv.send;
        const fc = conv.home ? await loadProject(conv.home).catch(() => null) : null;
        this.homeVoices = fc ? mainVoices(fc) : this.homeVoices ?? null;
      } else this.homeChat = null;
      this.project = project;
      if (slug && !project && !isHerdrSlug(slug)) this.awaitProject(cx, slug);
      if (switched) { this.pick(project?.loose ? null : agentCtxOf()); this.unread = 0; }
      if (!keep && home && events.length) {
        saveChat(FM_CHAT, { path: conv.path ?? null, fleet: conv.fleet ?? null, voices: this.homeVoices ?? mainVoices(null), events }).catch(() => {});
      } else if (!keep && slug && project && !project.loose) {
        const sd = cachedSpacedock(project.slug);
        saveChat(slug, { path: sd?.path ?? null, fleet: sd?.fleet ?? null, voices: mainVoices(project), events }).catch(() => {});
      }
      // Lines that replace a saved list are not new to the owner (no unread count), but the list still scrolls down.
      const grew = wasSaved ? 0 : events.length - this.events.length;
      const atEnd = atListEnd(this); // one who scrolled up to read stays there (task P30.SS2.SH4.T10)
      if (wasSaved && !this.asOf && atEnd) toEnd(this);
      if (!atEnd && !switched) this.held ??= this.page?.lines[0] ?? null;
      if (grew > 0 && !switched) { this.lastAt = Date.now(); if (isCollapsed(RIGHT)) this.unread += grew; }
      this.events = events;
      this.sent = withSent(events, this.sent).left;
      if ((grew && atEnd && !this.back) || switched) toEnd(this);
      const tp = shared("mp.taskPanel");
      if (tp?.slug) {
        this.tpProject = tp.slug === project?.slug ? project : await loadProject(tp.slug);
        this.tpEvents = tp.slug === project?.slug ? events : (await loadConversation(tp.slug)).events;
      }
      if (!quiet) { cx.notify(); return; }
      const lines = (l) => [l?.length ?? 0, l?.[0]?.id ?? l?.[0]?.ts, l?.at(-1)?.id ?? l?.at(-1)?.ts];
      drawNews(this, cx, liveNews(key, numberOf(this.events), numberOf(project), this.sent.length, this.asOf, this.unread, this.sendSlug, this.convMany, this.convCopies, this.homeChat, [...(this.homeVoices ?? [])],
        (this.pickList ?? []).map((p) => p.slug), [...(this.doneIds ?? [])], numberOf(this.held), tp?.slug ? [tp, numberOf(this.tpProject), lines(this.tpEvents)] : 0), { now: switched });
    });
  }

  // Task P30.SS1.SH1.T62: the open project was not there yet when the chat read (a window just started). It is read again as
  // soon as the local copy has it, live store or not: the next read came minutes later, over "Open a project to chat".
  awaitProject(cx, slug) {
    if (this.awaited === slug) return;
    this.awaited = slug;
    // There and still not read, or never there: asked again after 2 s, 4 s and so on, to 30 s.
    if (this.awaitOf !== slug) { this.awaitOf = slug; this.awaitTries = 0; }
    const n = this.awaitTries++, due = Date.now() + Math.min(30000, 2000 * 2 ** n);
    const self = this;
    const look = function look(cx) {
      if (self.awaited !== slug) return;
      if (currentSlug() !== slug || self.project?.slug === slug) { self.awaited = self.awaitOf = null; return; }
      if (Date.now() >= due || (n === 0 && projectInCopy(slug))) { self.awaited = null; self.reload(cx); return; }
      cx.timer.after(AWAIT_EVERY_MS, look);
    };
    cx.timer.after(AWAIT_EVERY_MS, look);
  }

  // The human's last team message that the lead has not answered yet (last 30 min), or null.
  pendingTeam() {
    const p = this.project, lead = leadOf(p);
    if (!p || p.loose || !lead) return null;
    for (let i = this.events.length - 1; i >= 0; i--) {
      const e = this.events[i];
      if (e.type !== "message") continue;
      if (e.from === lead) return null;
      if (e.from === "ty" && (!e.to || e.to === "all")) {
        if (mentionsOf(p, e.text).length || Date.now() - new Date(e.ts) > 30 * 60 * 1000) return null;
        return e;
      }
    }
    return null;
  }

  // Who the draft goes to.
  target() {
    const p = this.project;
    if (!p) return "all";
    if (p.loose) return p.agents[0]?.name ?? "all";
    if (this.replyTo && this.replyTo.from !== "ty") return this.replyTo.from;
    const ms = mentionsOf(p, this.draft);
    if (ms.length === 1) return ms[0];
    // Agent page: its chat (while the conversation is filtered to it).
    const ctx = agentCtxOf();
    if (!ms.length && ctx && this.filter === ctx && !this.pair && p.agents.some((a) => a.name === ctx)) return ctx;
    // An agent's own box (its side-strip icon, task P10.SS1.SH1.T133): a line written there goes to that agent.
    if (!ms.length && this.filter && !this.pair && !mainVoices(p).has(this.filter) && p.agents.some((a) => a.name === this.filter)) return this.filter;
    return "all"; // several @: a team message they answer
  }
  // One quiet line under the composer: where the draft goes and who answers.
  teamHint(t) {
    if (this.termTo) {
      const to = this.termTo;
      return div().id("mp-chat-hint").w_full().min_w(0).px(4).text_size(T.text.xs).text_color(t.dim).opacity(0.8).whitespace_normal()
        .child(`→ ${to.name} ${to.machine ? `on ${to.machine}` : "on this machine"} · typed into its terminal, just as you write it`);
    }
    // Talking to a First Mate: the line says which one gets it (task P8.SS1.SH1.T41: it said "→ team").
    if (this.fmTo) {
      // As a line sent now would go (task P31.SS1.SH1.T17): to the machine that has one, kept here, or to nobody.
      const { mate: now, why } = reachMate(this.fmTo), at = now?.machine ?? this.fmTo.machine;
      const where = at ? `on ${at}` : "on this machine", who = this.fmTo.role === ORCHESTRATOR ? "Orchestrator" : "First Mate";
      // Wrapped, not cut off: the screen line is the point of it (P1.SS2.SH1.T6: at chat width it ended "(prin…").
      seen("chatScreen", now ? screenContext() : "");
      return div().w_full().min_w(0).px(4).text_size(T.text.xs).text_color(t.dim).opacity(0.8).whitespace_normal()
        .child(now ? `→ ${who} ${where} · typed into its terminal with ${screenContext()}` : !this.mateAway() ? `→ ${who} ${where}` : !at && mateComesBack(this.fmTo.role) ? `No ${who} runs ${where} now · your line is kept and given to it when it is back` : `Not delivered if you send it now · ${why}`);
    }
    const p = this.project, lead = leadOf(p);
    if (!p || p.loose) return null;
    const ms = mentionsOf(p, this.draft), to = this.target();
    let text;
    if (to !== "all") text = `→ ${to}`;
    else if (ms.length > 1) text = `→ team · ${ms.join(", ")} answer`;
    else if (!lead) text = `→ team · ${FIRST_MATE} answers`; // no roster lead: the watcher hands it to the First Mate
    else {
      text = `→ team · ${lead} answers`;
      if (this.pendingTeam()) {
        const st = liveAgent(p, lead)?.status ?? "stopped";
        const a = p.agents.find((x) => x.name === lead);
        text = st === "working" ? `${lead} is working on it…`
          : st === "stopped" ? (a?.autorestart === false || p.status === "paused" ? `${lead} has ended · start it to get an answer` : `starting ${lead}…`)
          : `waiting for ${lead}…`;
      }
    }
    return div().px(4).text_size(T.text.xs).text_color(t.dim).opacity(0.8).truncate().child(text);
  }

  // "@par" at the end of the draft (the caret after typing): matching agents, prefix matches first.
  atMatches() {
    const m = /(?:^|\s)@([\w-]*)$/.exec(this.draft ?? "");
    if (!m || this.termTo || !this.project || this.project.loose) return [];
    const q = m[1].toLowerCase();
    const all = this.project.agents;
    const pre = all.filter((a) => a.name.toLowerCase().startsWith(q));
    const mid = all.filter((a) => !pre.includes(a) && a.name.toLowerCase().includes(q));
    return [...pre, ...mid].slice(0, 6);
  }
  atOpen() { return this.atShut !== this.draft && this.atMatches().length > 0; }
  atMove(d, cx) {
    const n = this.atMatches().length;
    if (!n) return;
    this.atIdx = ((this.atIdx ?? 0) + d + n) % n;
    cx?.notify();
  }
  // Replaces the "@par" being typed with "@name " and leaves the caret after it.
  completeAt(name, cx) {
    if (!name) return;
    const v = this.input.value();
    const m = /@[\w-]*$/.exec(v);
    const start = m ? m.index : v.length;
    try {
      this.input.set_selected_range({ start, end: v.length });
      this.input.replace(`@${name} `);
    } catch { this.input.set_value(`${v.slice(0, start)}@${name} `); }
    const next = this.input.value();
    if (next !== `${v.slice(0, start)}@${name} `) this.input.set_value(`${v.slice(0, start)}@${name} `);
    const end = this.input.value().length;
    try { this.input.set_selected_range({ start: end, end }); } catch {}
    this.draft = this.input.value();
    this.atIdx = 0;
    this.atDoneAt = Date.now();
    this.input.focus();
    cx?.notify();
  }
  atKey(e, cx) {
    if (!this.atOpen()) return;
    const k = e.key;
    if (k === "up") this.atMove(-1, cx);
    else if (k === "down") this.atMove(1, cx);
    else if (k === "tab" || k === "enter") this.completeAt(this.atMatches()[this.atIdx]?.name, cx);
    else if (k === "escape") { this.atShut = this.draft; cx.notify(); }
    else return;
    cx.stop_propagation();
  }
  // Popup above the composer: avatar dot, name, role; the lead is marked.
  atPopup(t) {
    const p = this.project, lead = leadOf(p), list = this.atMatches();
    const idx = Math.min(this.atIdx ?? 0, list.length - 1);
    return v_flex().id("mp-chat-at").absolute().left(0).right(0).bottom(52).p(4).gap(1).rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).shadow_lg()
      .children(list.map((a, i) => h_flex().id(`mp-at-${a.name}`).h(28).px(8).gap(8).items_center().rounded(T.r.ctrl).cursor_pointer()
        .bg(i === idx ? `${t.accent}26` : clear).hover((s) => s.bg(i === idx ? `${t.accent}26` : t.raised))
        .on_hover((h, cx) => { if (h && this.atIdx !== i) { this.atIdx = i; cx.notify(); } })
        .on_click((_e, cx) => this.completeAt(a.name, cx))
        .child(div().flex_none().size(10).rounded_full().bg(colorFor(`agent:${a.name}`)))
        .child(div().flex_none().text_size(T.text.sm).font_medium().text_color(i === idx ? t.foreground : t.muted).child(a.name))
        .when(a.name === lead, (el) => el.child(div().flex_none().px(4).rounded(T.r.chip).bg(`${t.accent}26`).text_size(T.text.xs).text_color(t.accent).child("lead")))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(a.role ?? ""))))
      .child(div().px(8).pt(4).pb(1).text_size(T.text.xs).text_color(t.dim).child("↑↓ choose · Tab/Enter complete · Esc close"));
  }

  visible() {
    // Another conversation, or a line just sent, goes back to the newest lines.
    const k = [this.project?.slug, this.filter, this.pair?.join(">"), this.fmTo?.name, this.mateBox, this.tab, this.termTo?.address, this.termSent?.at(-1)?.ts].join("|");
    // A sent line that a read has taken into the ledger's own makes the count smaller: that is no line just sent.
    const sent = this.sent?.length ?? 0, more = sent > (this.sentSeen ?? sent);
    this.sentSeen = sent;
    if (k !== this.pageKey || more) { this.pageKey = k; this.back = 0; this.held = null; this.first = null; }
    const list = Chat.prototype.lines.call(this);
    // An earlier page keeps its first line (`first`) and its size (`span`), however many lines come in after it.
    if (this.first) {
      const i = list.findIndex((e) => sameLine(this.first, e));
      if (i < 0) this.first = null;
      else this.back = Math.max(0, list.length - i - this.span);
    }
    // New lines take the oldest off the page, and what a reader who scrolled up reads would move: the page keeps its first
    // line (`held`) for them, up to HELD_MORE lines more (task P30.SS2.SH4.T10).
    const from = this.held && !this.back ? list.findIndex((e) => (this.held.id ? e.id === this.held.id : e === this.held)) : -1;
    const size = this.first ? this.span : this.shortDraw && !this.back ? PAGE_LIGHT : from < 0 ? PAGE : Math.min(PAGE + HELD_MORE, Math.max(PAGE, list.length - from));
    const page = chatPage(list, this.back, size);
    if (this.back && !this.first) { this.first = page.lines[0]; this.span = page.lines.length; }
    this.page = page;
    return page.lines;
  }
  // The place in the page of the line at the top of the part on screen.
  topLine() {
    const at = scrollPlace(this.scroll), n = this.page.lines.length;
    if (!at) return 0;
    let y = 0;
    for (let i = 0; i < n; i++) if ((y += this.linePlaceH?.[i] || LINE_GUESS) > at.y + 1) return i;
    return Math.max(0, n - 1);
  }
  // Task P39.SS2.SH2.T11: the chat starts with CHAT_LINES (100) from the store; when "Earlier" nears the start of what is held,
  // ask the store for CHAT_MORE more lines.
  readMoreLines() {
    const name = this.firstMateHome() ? this.homeChat?.name ?? "FleetCommand" : this.project?.name;
    if (!name) return false;
    liveReadMoreChat(name, liveChatLimit(name) + CHAT_MORE);
    return true;
  }
  // Older lines, with the reader's place kept: the line on top stays on screen, a few older ones above it.
  earlier(cx) {
    const all = Chat.prototype.lines.call(this);
    const from = this.page.earlier, top = from + Chat.prototype.topLine.call(this);
    const start = Math.max(0, from - EARLIER_STEP);
    if (start < EARLIER_STEP) Chat.prototype.readMoreLines.call(this);
    // Room under the line on top for a screenful, so what was on screen stays in the page.
    const size = Math.min(PAGE * 2, Math.max(PAGE, top + 30 - start));
    this.first = all[start];
    this.span = Math.min(size, all.length - start);
    this.back = Math.max(0, all.length - start - size);
    this.held = null; this.jumped = null; this.selMsg = null; this.hoverMsg = null;
    this.endWas = { y: 0, end: false };
    this.linesAsked = null;
    this.placing = { line: Math.max(0, top - start - EARLIER_LEAD), all: scrollPlace(this.scroll)?.all ?? 0, asked: false, tries: 0 };
    Chat.prototype.placeLine.call(this, cx);
    cx.notify();
  }
  // The list only scrolls as far as it must to show a line: from its end, the one asked for comes to the top. So it is taken
  // to the end first, and each request is waited for, since a second one in the same frame takes the first one's place.
  // While `placing` is set the list is not held at its end (lineEls, stayAtEnd), though it still reaches the newest line.
  placeLine(cx) {
    cx.timer.after(60, (cx) => {
      const move = this.placing, now = scrollPlace(this.scroll);
      if (!move) return;
      const late = ++move.tries > PLACE_TRIES; // a busy or unseen window draws late
      try {
        if (!move.asked) {
          if (!now || late || (now.all > move.all && nearEnd(now, 16))) { this.scroll.scroll_to_item(move.line); move.asked = true; move.tries = 0; }
          else this.scroll.scroll_to_item(this.page.lines.length);
        } else if (!now || late || !nearEnd(now, 16)) this.placing = null;
      } catch { this.placing = null; }
      cx.notify();
      if (this.placing) Chat.prototype.placeLine.call(this, cx);
    });
  }
  // The lines of `list` as the list's children: those near the part on screen drawn, a room for each other one (lineRooms).
  lineEls(t, cx, list, read) {
    const draw = (e, i) => read(this.item(t, e, i, list[i - 1], list)), at = this.linesFollowed && !this.placing ? scrollPlace(this.scroll) : null;
    if (!at) return list.map(draw);
    const now = Date.now(), zoom = settings().zoom || 1, sign = `${this.w}|${Boolean(this.fullOn)}|${zoom}|${t.background}`;
    if (sign !== this.linesSign) { this.linesSign = sign; this.lineH = new Map(); this.linesWas = null; }
    // The heights the last draw's lines came to. A place whose height did not change says nothing, so it is read from the place.
    const was = this.linesWas, placeH = (this.linePlaceH ??= []);
    if (was && now - was.at > 30) was.keys.forEach((k, i) => { if (was.rooms[i] == null && placeH[i] > 0) this.lineH.set(k, placeH[i]); });
    const picked = globalThis.__fvSelect, end = !this.back && !this.placing && atListEnd(this);
    const keep = (e, i) => { const id = `mp-c-md-${e.id ?? e.ts}`; return this.hoverMsg === i || this.selMsg === i || picked?.sel?.has(id) || picked?.menu?.id === id; };
    const { rooms, keys, hs, top, more, fresh } = lineRooms(list, this.lineH, at, end, keep);
    const since = new Map(keys.flatMap((k, i) => (rooms[i] == null ? [[k, was?.since.get(k) ?? now]] : [])));
    this.linesWas = { at: now, keys, rooms, since };
    this.linesTop = top;
    // Lines learned above the newest ones push them down: the end is asked for in the same draw, so it does not move.
    if (end && (fresh || more)) this.scroll.scroll_to_item(list.length);
    if (more && !this.linesMore) { this.linesMore = true; cx.timer?.after?.(60, (cx) => { this.linesMore = false; cx.notify(); }); }
    const sized = (el, i) => el.on_size_change((size) => { placeH[i] = size.height / (settings().zoom || 1); });
    return list.map((e, i) => {
      if (rooms[i] != null) return sized(div().id(`mp-c-room-${i}`).flex_none().w_full().h(rooms[i]), i);
      // An answer drawn again gets its text's height a moment later: until then it keeps the one it had.
      return sized(draw(e, i).when(this.lineH.has(keys[i]) && now - since.get(keys[i]) < 1000, (el) => el.min_h(hs[i])), i);
    });
  }
  // A short draw (drawpace.js) that ends brings earlier lines in above, which pushed the newest out of view.
  stayNewest(list) {
    if (this.wasShort && !this.shortDraw && !this.back && atListEnd(this)) toEnd(this, list.length);
    this.wasShort = Boolean(this.shortDraw);
  }
  // Task P30.SS2.SH4.T7: a line that grows after the list went to its end ("Delivered" under one, a mark that comes later) pushed
  // the newest answer half under the box. A list that stood at its end goes back there; one the owner scrolled up stays.
  // The text of a long answer, its table or its code box can get its height after the chat was drawn, and that draws no chat
  // again: so it looks three times after a draw (task P30.SS2.SH4.T10).
  stayAtEnd(cx) {
    this.endLooks = 0;
    if (this.endLook || typeof this.scroll?.offset !== "function") return;
    this.lookAtEnd(cx);
  }
  // One look; the draw's own cx is no good after the draw, so each look is given its own. A method, not an inner function that
  // calls itself: that one holds itself, and so the chat, after every draw, and fills the window's memory (P30.SS1.SH1.T94).
  lookAtEnd(cx) {
    this.endLook = true;
    cx.timer?.after?.(END_LOOKS_MS[this.endLooks++], (cx) => {
      this.endLook = false;
      const now = scrollPlace(this.scroll);
      if (!now || this.placing) return;
      const end = atListEnd(this), key = `${now.y}|${now.all}|${now.seen}`;
      this.endWas = { ...now, end };
      if (end) this.held = null;
      // Once for each place it stands at: a jump that changed nothing is not made again.
      if (end && !this.back && !nearEnd(now, 1) && this.jumped !== key) { toEnd(this); this.jumped = key; cx.notify(); }
      if (this.endLooks < END_LOOKS_MS.length && !this.endLook) this.lookAtEnd(cx);
    });
  }
  // The conversation, with the lines to the agent on show while the box writes to it (task P30.SS2.SH4.T12).
  lines() {
    const list = Chat.prototype.talkLines.call(this), to = this.termTo;
    if (!to) return list;
    const mine = (this.termSent ?? []).filter((l) => l.terminal === to.address);
    const kept = terminalLines(to);
    return mine.length || kept.length ? withTyped(list, withTyped(mine, kept)) : list;
  }
  talkLines() {
    // Talking to a First Mate (header button): what you said to it this session, and its answers and the
    // messages to it in the open spacedock's chat (task P8.SS1.SH1.T34: with no project open the panel showed the
    // project picker instead).
    // A line the owner has just sent shows at once, before the ledger read has it (task P4.SS1.SH1.T2).
    syncOwnerLines(this);
    const home = Chat.prototype.firstMateHome.call(this);
    // Task P30.SS1.SH1.T91: the First Mate conversation's lines belong to no other list: after the pill's ×, until the
    // next read, the space's own list is not drawn from them; nor, before that read, a project's lines in it (T17).
    // FleetCommand's own project lines are that conversation's too.
    const theirs = this.eventsSlug === FM_CHAT ? !home : home && Boolean(this.eventsSlug) && String(parseSpacedockSlug(this.eventsSlug)?.name).toLowerCase() !== "fleetcommand";
    const events = theirs ? NONE : Chat.prototype.sentEvents.call(this);
    // Task P30.SS1.SH1.T98: the list is made when something it is made of changed, not at every draw (and more than once in
    // one). The window's own lines change in place, so what counts of them is written out.
    const p = this.project, mine = this.fmTo ? localChat(`fm:${this.fmTo.name}`) : NONE;
    const typed = typedLines(home && this.eventsSlug === FM_CHAT ? ["*", FIRST_MATE_SPACE_SLUG, isFirstMateSpace(p) || isFirstMateHomeProject(p) ? p.slug : null]
      : isFirstMateHomeProject(p) ? [FIRST_MATE_SPACE_SLUG, this.fmTo ? null : p.slug] : !this.fmTo && p ? [p.slug] : []);
    return keptWhile(this, "keptLines", [events, events.length, home, this.eventsSlug, this.homeVoices, this.savedVoices, p, p?.agents?.length, this.fmTo?.name, this.fmTo?.machine, this.mateBox,
      mine.map((l) => l.ids?.join() ?? "").join("|"), typed, this.tab, this.pair?.join("|"), this.filter, this.boxInbox?.[this.filter]?.lines],
    () => answersOnce(Chat.prototype.listNow.call(this, home, events, mine, typed)));
  }
  // The conversation with the lines sent from here that the ledger does not show yet: one list for as long as neither changes.
  sentEvents() {
    const sent = this.sent ?? NONE, p = this.project, home = Chat.prototype.firstMateHome.call(this);
    // Task P30.SS2.SH4.T17: `of`, the project a line was written in. FleetCommand's are lines of the First Mate's conversation.
    const here = (l) => !l.of || (l.of === p?.slug && !home) || (l.ofHome && (home || isFirstMateHomeProject(p)));
    return keptWhile(this, "keptSent", [this.events, this.events?.length, sent, p, home, sent.map((l) => `${l.failed ? 1 : 0}${l.before}${l.ts}`).join("|")], () => withSent(this.events, sent.filter(here)).events);
  }
  listNow(home, events, local, typed) {
    // The First Mate he is talking to is a main voice of that conversation, whatever its name: its answers are in it.
    const withIt = (voices) => (this.fmTo?.name ? new Set([...voices, this.fmTo.name]) : voices);
    if (home && this.eventsSlug === FM_CHAT) {
      // What FleetCommand's main chat lists (the owner's lines and the main voices'), whatever agent's page is open; with
      // the lines typed in the First Mate's space, which only the owner-input backup holds; and this window's own lines
      // to the First Mate until the ledger read has them.
      const voices = withIt(this.homeVoices ?? (this.savedVoices?.size ? this.savedVoices : mainVoices(null)));
      // The Orchestrator's own box: every line from it and to it, the First Mate's too.
      const led = events.filter((e) => CHAT_KINDS.has(e.type) && (this.mateBox ? boxLine(e, ORCHESTRATOR) : mainLine(e, voices)));
      if (this.mateBox) return withTyped(newestOf(unrecordedLocal(local, events), led), typed.filter((e) => sameName(e.to, ORCHESTRATOR))).slice(-SHOW);
      return withTyped(newestOf(unrecordedLocal(local, events), led), typed).slice(-SHOW);
    }
    if (this.fmTo) {
      const n = this.fmTo.name;
      // Lines kept in the ledger (task P10.SS1.SH1.T132) show from there; the window's copy only until then.
      const mine = unrecordedLocal(local, events);
      // Task P30.SS1.SH1.T91: in FleetCommand itself, talking to this machine's First Mate is the same conversation as in
      // its space: the main chat's voices only, with the lines typed there (the window's picture of 25 Dec: coming from the
      // space, the pill still on, this list had a Commander's line the space had not, and lacked the line typed there).
      const same = isFirstMateHomeProject(this.project) && !this.fmTo.machine;
      // The owner's lines to the team are lines to the First Mate when it is who answers the team (no lead on the
      // roster, src/supervisor.ts teamAnswerer), so they are in this conversation, in order with its answers (task
      // P4.SS1.SH1.T2: on the PC the Fleet Admiral's team lines never showed here while its answers to them did).
      const answerer = leadFor(this.project) ?? FIRST_MATE;
      const toIt = answerer === FIRST_MATE || answerer === n;
      const led = events.filter((e) => e.type === "message" && !betweenMates(e) && ((same && (sameName(e.from, ORCHESTRATOR) || sameName(e.to, ORCHESTRATOR))) || e.from === n || e.to === n || e.from === FIRST_MATE || e.to === FIRST_MATE || (toIt && adminTeamLine(e))));
      if (same) {
        const voices = withIt(mainVoices(this.project));
        return withTyped(newestOf(mine, led.filter((e) => mainLine(e, voices))), typed).slice(-SHOW);
      }
      return newestOf(mine, led);
    }
    let list = events;
    // Task P30.SS1.SH1.T91: a Herdr space has no log; the lines typed to its agents are in the owner-input backup, and
    // are listed from there (after a restart the list was empty over them). FleetCommand's own chat lists the lines
    // typed in the First Mate's space: it is the same conversation.
    list = withTyped(list, typed);
    // A fleetctl approval request (ledger approval.ask) is a question to you like any message (task P8.SS1.SH1.T10:
    // the chat showed "No messages yet" over two asks, so its Approve / Reject never appeared).
    if (this.tab === "chat") list = list.filter((e) => e.type === "message" || e.type === "task" || e.type === "approval");
    else if (this.tab === "commands") list = list.filter((e) => e.type === "tool");
    if (this.pair) { const [a, b] = this.pair; list = list.filter((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a)); }
    // A line the Fleet Admiral wrote to the whole team was written to this agent too, and its answers are listed:
    // it stays (task P4.SS1.SH1.T15: filtered to first-mate, the owner saw its replies and never his own lines).
    // In another agent's own box only the answerer of the team keeps them (task P10.SS1.SH1.T133). The box lists the
    // agent's reports, its say lines and the lines to it, and what was sent to its steering inbox, newest last (task
    // P10.SS1.SH1.T136; names compare without case).
    else if (this.filter) {
      const f = this.filter, answers = f === (leadOf(this.project) ?? FIRST_MATE) || mainVoices(this.project).has(f);
      list = list.filter((e) => boxLine(e, f) || (answers && adminTeamLine(e)));
      const inbox = this.tab === "commands" ? [] : (this.boxInbox?.[f]?.lines ?? []);
      if (inbox.length) list = [...list, ...inbox].sort(byTime);
    }
    // The main chat: the First Mate and the Director only (task P10.SS1.SH1.T133); a loose agent's chat is its own.
    else if (this.project && !this.project.loose) { const voices = mainVoices(this.project); list = list.filter((e) => mainLine(e, voices)); }
    // Before the project is known again after a restart: the names saved with the list (task P10.SS1.SH1.T176).
    else if (!this.project && this.savedVoices?.size) { const voices = this.savedVoices; list = list.filter((e) => mainLine(e, voices)); }
    return list.slice(-SHOW);
  }

  // The pill's terminal button: that First Mate's terminal as it runs now (another machine's opens look-only over the
  // page, as the header button's right-click does); with none running, showFirstMate says so.
  showFirstMateTerminal() {
    const f = this.fmTo;
    if (!f) return "none";
    const now = liveFirstMate(f);
    if (now) return showFirstMate({ ...now, remote: Boolean(f.machine), label: f.label });
    if (f.role === ORCHESTRATOR) { toast("The Orchestrator is not running", "Start it with fleetctl orchestrator start.", "info"); return "none"; }
    return f.machine ? showFirstMate({ ...f, none: true, remote: true }) : noFirstMate();
  }

  // The First Mate pill's ×: back to the team chat, at its newest line (P8.SS1.SH1.T38: it was left at the oldest).
  leaveFirstMate() {
    this.termTo = null;
    // No project open: the list of projects stays until one opens (task P30.SS1.SH1.T13). The First Mate's own space
    // (task P30.SS1.SH1.T91): the space's own list of typed lines, until another project opens.
    this.fmLeft = !this.project || isFirstMateSpace(this.project);
    this.fmTo = null;
    if (shared("mp.fmTalk")) setShared("mp.fmTalk", null); // nor does the next start of the window go back to it
    this.mateBox = false;
    this.pickInput?.();
    try { this.draft = this.input.value(); } catch {}
    toEnd(this);
  }

  /**
   * Task P30.SS2.SH4.T7: who gets what is written, picked with one click over the box: "first-mate", "orchestrator" or "team"
   * (the open project's). The unsent words go along. Kept for the next start in "mp.fmTalk", as the header's button does.
   */
  writeTo(who, cx) {
    // Words begun for the agent on show are his to that agent: they stay in its box.
    this.leaveTerminal();
    const words = this.input?.value?.() ?? "", from = this.draftKey();
    const homeWas = this.firstMateHome();
    if (who === "team") { this.leaveFirstMate(); this.fmLeft = Boolean(this.project && isFirstMateSpace(this.project)); }
    else {
      const at = Date.now();
      this.fmTo = { ...(who === ORCHESTRATOR ? orchestratorTalk() : firstMateTalk() ?? awayFirstMate()), at };
      this.fmLeft = false;
      this.mateBox = false;
      this.ftAt = at; // taken: nothing opens or moves for it
      setShared("mp.fmTalk", this.fmTo);
    }
    this.pickInput();
    if (this.draftKey() !== from && words.trim() && !this.input.value().trim()) {
      this.input.set_value(words);
      draftsStore().set(this.draftKey(), words);
      const old = from === "chat:team" ? this.teamInput : from === "chat:orchestrator" ? this.orchInput : this.fmInput;
      old?.set_value("");
      clearDraft(from, words);
    }
    this.draft = this.input.value();
    toEnd(this);
    try { this.input.focus(); } catch {}
    if (homeWas !== this.firstMateHome()) this.reload(cx);
    cx.notify();
  }
  // The row over the box: "To" and one button for each who can get the line; the lit one does.
  recipients(t) {
    if (demo()) return null;
    const p = this.project;
    const team = Boolean(p) && isEngineProject(p) && !p.loose;
    const show = this.termOn && !this.termOn.role ? this.termOn : null;
    const to = this.termTo || this.fmTo ? null : this.target();
    const on = this.termTo ? "terminal" : this.fmTo ? (this.fmTo.role === ORCHESTRATOR ? ORCHESTRATOR : FIRST_MATE) : "team";
    const chip = (id, label, lit, tip, go) => h_flex().id(`mp-chat-to-${id}`).flex_none().h(24).px(10).rounded(T.r.ctrl).items_center().cursor_pointer().border_1()
      .border_color(lit ? t.accent : t.border).when(lit, (el) => el.bg(`${t.accent}26`)).text_size(T.text.xs).font_medium().text_color(lit ? t.accent : t.muted)
      .hover((s) => s.border_color(t.accent)).tooltip(tip).on_click((_e, cx) => go(cx)).max_w(240).child(div().min_w(0).truncate().child(label));
    return h_flex().id("mp-chat-to").w_full().flex_wrap().gap(6).items_center()
      .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child("To"))
      .when(Boolean(show), (el) => el.child(chip("terminal", `${shortAgentName(show.name)}${show.machine ? ` · ${show.machine}` : ""}`, on === "terminal", `The agent whose terminal is open: what you write goes into the terminal of ${show.name}`, (cx) => { this.takeTerminal(show, cx); try { this.input.focus(); } catch {} })))
      .child(chip(FIRST_MATE, this.fmTo?.machine ? this.fmTo.label : "First Mate", on === FIRST_MATE, "What you write goes to the First Mate", (cx) => this.writeTo(FIRST_MATE, cx)))
      .child(chip(ORCHESTRATOR, "Orchestrator", on === ORCHESTRATOR, "What you write goes to the Orchestrator", (cx) => this.writeTo(ORCHESTRATOR, cx)))
      .when(team, (el) => el.child(chip("team", `${p.name} team`, on === "team" && to === "all", `What you write goes to the team of ${p.name}`, (cx) => { this.pick(null); this.replyTo = null; this.writeTo("team", cx); })))
      .when(!this.termTo && !this.fmTo && Boolean(to) && to !== "all", (el) => el.child(chip("agent", String(to), true, `What you write goes to ${to}`, () => {})));
  }

  // The header's First Mate button (shared "mp.fmTalk"): what you type goes to that First Mate, with the screen you
  // are on as you send it in front of it (P1.SS2.SH1.T6: it was the screen of the press, so a message written after
  // opening another page named the old one). The conversation stays on that First Mate until the pill's × is pressed.
  // It goes to that First Mate as it runs now (task P8.SS1.SH1.T41: the address kept from the press, saved across
  // restarts, still went to the old terminal after the First Mate was started again).
  // `scripted` (the palette's first-mate-say command): the owner's draft in the composer is left as it is.
  // `typed`: the composer's own words when they went with files (send(), sendWithFiles): the line sent then carries the
  // files' names too, and the saved draft is those words, not the line (task P30.SS2.SH4.T5).
  // `answers`: the message it answers, { id, from, ts, text }; it goes along (task P31.SS1.SH1.T17).
  sendFirstMate(cx, text, scripted = false, typed = null, answers = null) {
    const draftWords = scripted ? typed : text;
    // Task P31.SS1.SH1.T17: it goes to the machine that has a First Mate. With none in reach it is not delivered, and says so;
    // only where the First Mate comes back to this machine is it kept for it (task P30.SS1.SH1.T96).
    const now = reachMate(this.fmTo).mate;
    const orch = this.fmTo.role === ORCHESTRATOR, mateKey = orch ? "chat:orchestrator" : "chat:first-mate";
    const f = { ...this.fmTo, ...(now ? { address: now.address, name: now.name, ...(now.machine ? { machine: now.machine, label: now.label } : {}) } : {}), context: screenContext() };
    const here = !f.machine && (Boolean(now) || mateComesBack(this.fmTo.role));
    this.fmTo = { ...this.fmTo, context: f.context };
    if (f.address !== this.fmTo.address) { this.fmTo = f; if (shared("mp.fmTalk")) setShared("mp.fmTalk", { ...shared("mp.fmTalk"), address: f.address, name: f.name, machine: f.machine ?? null, label: f.label }); }
    const box = this.input;
    if (!scripted) { this.input.set_value(""); this.draft = ""; }
    const key = `fm:${f.name}`;
    // A scripted line is sent from render (the chat's own frame shows it): cx.notify() is not allowed there.
    const notify = () => { if (!scripted) cx.notify(); };
    // Shown at once, marked waiting; the composer is free while hc send waits for the First Mate's turn, and a resend
    // of the line still waiting is not sent twice (P1.SS2.SH1.T19).
    const busy = Boolean(now) && firstMateBusy(f.address);
    if (waitingLine(key, text, busy)) {
      // The line is kept already (it waits for the First Mate's turn): its saved draft goes too.
      if (draftWords != null) clearDraft(mateKey, draftWords);
      const whose = orch ? "the Orchestrator" : "the First Mate";
      cx.spawn(async (cx) => { toast(`Already waiting for ${f.label}`, now ? `That line is queued for ${whose}'s turn; it was not sent again.` : `That line is kept and goes to ${whose} when it is back.`, "info"); cx.notify(); });
      return;
    }
    const line = logLocalChat(key, { to: f.name, text, wait: !now && here ? "away" : busy ? "queued" : "sending" });
    toEnd(this);
    notify();
    cx.spawn(async (cx) => {
      // Where the conversation is kept, named in the screen line, so the First Mate's Stop hook writes its answer
      // there itself (task P10.SS1.SH1.T164); the answer read back from the terminal is only the fallback. Finding
      // where never stops the line going out: without it the line goes as before. With a project open it is known at
      // once (P1.SS2.SH1.T19: the line is typed at once); with none, the copy found last time, or at the first send
      // a lookup of at most 1.5 s.
      let slug = typeof this.firstMateSlugNow === "function" ? this.firstMateSlugNow() : null;
      if (!slug && typeof this.firstMateSlug === "function")
        // Task P30.SS2.SH4.T5: the wait is lib's `pause`. It was setTimeout, which the window does not have (it throws
        // there): with no copy found yet the send stopped here, before the line was kept, so it stood on "Waiting"
        // for good, was never typed, and its saved draft came back at the next start.
        slug = await Promise.race([this.firstMateSlug().catch(() => null), pause(1500).then(() => null)]);
      // Task P10.SS1.SH1.T234: kept in the owner-input backup before it is typed; a line that cannot be kept is not
      // sent. Task P30.SS1.SH1.T96: one that the First Mate does not have yet stays there and is typed again, in order,
      // until it has it (mateline.js); it went through the ledger before, which counted as delivered with nobody there.
      let input = null;
      try {
        input = await keepMateLine({ where: slug ?? null, to: f.name, machine: f.machine ?? null, text, context: f.context, here, answers });
        line.input = input;
        if (draftWords != null) clearDraft(mateKey, draftWords);
      } catch (e) {
        line.wait = null;
        line.failed = `not saved on this computer, so not sent (${String(e?.message ?? e)})`;
        toast(`Not sent to ${f.label}`, line.failed, "error");
        if (!scripted && !this.input.value().trim()) { this.input.set_value(text); this.draft = text; }
        cx.notify();
        return;
      }
      await Chat.prototype.giveKeptLines.call(this, cx, laneOf(f.name, f.machine));
      if (line.wait === "away" && !line.waitWhy)
        toast(`${f.label} is not running`, `Your line is kept. It gets every kept line, in order, when it is back.${f.machine || orch ? "" : " You can start it from the chat."}`, "info");
      else if (line.failed && line.once) {
        // Refused: the words stand in the chat, marked, and what was written goes back into its box when that is free.
        if (draftWords != null) try { if (!box.value().trim()) { box.set_value(draftWords); if (this.input === box) this.draft = draftWords; } } catch {}
        toast(`Not delivered to ${f.label}`, `${line.failed}. Your words stay in the chat; they are not sent again by themselves.`, "error");
      } else if (line.failed) toast(`Not delivered to ${f.label} yet`, `${line.failed}. It is kept and sent again until it lands.`, "error");
      cx.notify();
    });
  }

  // Task P30.SS1.SH1.T96: gives the First Mate on `machine` (null: this one) every line kept for it, oldest first.
  giveKeptLines(cx, machine) {
    return giveMateLines(machine, (s) => Chat.prototype.typeKeptLine.call(this, cx, s));
  }
  // One kept line into the First Mate's terminal as it runs now: { ok }, true only when it has the line.
  async typeKeptLine(cx, s) {
    const { id, text, where: slug, act } = s.input;
    const lane = laneOf(s.input.to, s.input.machine), mate = laneMate(lane), role = mate.role ?? null, who = role ?? FIRST_MATE;
    const line = keptLine(s), key = `fm:${line.to}`;
    // Also a terminal where the last look found nobody: this looks again.
    // One kept for this machine's First Mate goes to no other: only a line just written looks for where one runs.
    const found = line.wait === "away" ? { mate: liveFirstMate(mate, { empty: true }) } : reachMate(mate, { empty: true });
    const now = found.mate, machine = now?.machine ?? mate.machine ?? null;
    // Task P31.SS1.SH1.T17: said at once, and nothing waits. The ones behind it are looked at next, each on its own.
    const refuse = (why) => { refuseMateLine(s, why); cx.notify(); return { ok: true }; };
    // The ones behind it wait for the same reason.
    const away = (why = null) => { for (const x of mateLines(lane)) Object.assign(keptLine(x), { wait: "away", waitWhy: why, failed: null }); cx.notify(); return { ok: false }; };
    const keeps = !machine && (act.here || mateComesBack(role ?? undefined));
    if (!now) {
      if (terminalsKnown() && keeps) return away();
      // The lists that tell where one runs come a moment after the window's start; without them it is not held back for long.
      if (!found.unread || (!keeps && Date.now() - Date.parse(s.input.at) > SEND_LIMIT_MS)) return refuse(found.why ?? "no First Mate runs");
      line.wait = "sending"; line.failed = null; cx.notify(); return { ok: false };
    }
    const f = { address: now.address, name: now.name, machine, label: role ? "Orchestrator" : now.label ?? "First Mate" };
    // One already shown as kept stays so until an agent is found there: each look would say "Sending" for a moment.
    const typing = () => { line.wait = firstMateBusy(f.address) ? "queued" : "sending"; cx.notify(); };
    if (line.wait !== "away") typing();
    line.failed = null;
    const shown = act.context ?? screenContext();
    const context = withChatKept(withAnswered(shown, act.answers), chatKeptTag(slug, machine));
    const r = await sendToFirstMate(f, firstMateMessage(context, text), typing), { err, queued } = r;
    line.wait = null;
    if (err) {
      if (!keeps) return refuse(r.away ? `the ${role ? "Orchestrator" : "First Mate"}${machine ? ` on ${machine}` : ""} did not take it: ${plainError(err)}` : plainError(err));
      if (r.away) return away(r.gone ? null : err);
      line.failed = err;
      sentFailed(id, err);
      cx.notify();
      return { ok: false };
    }
    sentOk(id);
    line.delivered = new Date().toISOString();
    line.queued = queued;
    toast(`Sent to ${f.label}`, shown, "success");
    const kept = this.keepFirstMateLine(cx, line, "ty", who, text, { slug, input: id });
    // Its answer comes back here too, read from its terminal when its turn is over (P1.SS2.SH1.T6). It goes in
    // the thread of the line, written only when the First Mate's Stop hook has not written it already (T164).
    watchFirstMateReply(cx, f, context, (answer, cx) => {
      line.queued = false; // it answered, so the line has been read
      const said = logLocalChat(key, { from: f.name, to: "ty", text: answer, fm: true });
      // The hook has the words as they were written, and the screen wrapped (task P30.SS2.SH4.T10): it goes first.
      this.keepFirstMateLine(cx, said, who, "admiral", answer, { slug, after: kept, once: true, wait: / · chat kept in /.test(context) ? this.hookFirstMs ?? HOOK_FIRST_MS : 0 });
      if (this.fmTo?.name === f.name && atListEnd(this)) toEnd(this);
      cx.notify();
    });
    if (atListEnd(this)) toEnd(this);
    cx.notify();
    return { ok: true };
  }
  // Every 3 s, also while the chat is hidden: lines still kept go to their First Mate as soon as it runs again. One whose
  // terminal held nobody at the last look is looked at again every MATE_LOOK_MS (the look may start a program).
  mateTick(cx, at = Date.now()) {
    for (const role of [undefined, ORCHESTRATOR]) noteMateHere(role);
    const lanes = new Set(mateLines().filter((s) => !s.busy).map((s) => laneOf(s.input.to, s.input.machine)));
    const f = this.fmTo;
    if (f && foundEmpty(liveFirstMate(f, { empty: true })?.address)) lanes.add(laneOf(f.name, f.machine));
    for (const m of lanes) {
      // One just written, whose First Mate was not found yet: it is looked for on every machine, and the line sent or refused.
      const open = mateLines(m).some((s) => !s.busy && keptLine(s).wait !== "away");
      const now = open ? reachMate(laneMate(m), { empty: true }).mate : liveFirstMate(laneMate(m), { empty: true });
      if (!now && !open) continue;
      const looks = (this.mateLooks ??= {}), k = m ?? "";
      if (now && foundEmpty(now.address) && at - (looks[k] ?? 0) < MATE_LOOK_MS) continue;
      looks[k] = at;
      cx.spawn(async (cx) => {
        if (mateLines(m).length) await Chat.prototype.giveKeptLines.call(this, cx, m);
        else if (now) await agentInTerminal(now.address);
        cx.notify();
      });
    }
  }
  // Whether the First Mate this conversation is with does not run now, and what is said of it over the lines.
  // At the window's start its terminals are not listed yet, which is no answer.
  mateAway() { if (!this.fmTo || demo() || !terminalsKnown()) return false; const r = reachMate(this.fmTo); return !r.mate && (!r.unread || mateComesBack(this.fmTo.role)); }
  awayNote() {
    const f = this.fmTo, n = mateLines(laneOf(f.name, f.machine)).length;
    // Task P31.SS1.SH1.T17: nothing is kept for a First Mate that does not come back to this machine.
    if (f.machine || !mateComesBack(f.role)) {
      const why = reachMate(f).why ?? "it does not run now";
      return `Nobody gets what you write now: ${why}. A line you send is marked as not delivered, and is not sent later by itself.`;
    }
    if (f.role === ORCHESTRATOR) return `The Orchestrator is not running on this machine. What you write is kept here, and it gets every line in order when it is back. Start it with fleetctl orchestrator start.${n ? ` ${n} ${n === 1 ? "line waits" : "lines wait"} for it.` : ""}`;
    return `The First Mate is not running. What you write is kept here, and it gets every line in order when it is back.${n ? ` ${n} ${n === 1 ? "line waits" : "lines wait"} for it.` : ""}`;
  }
  startMate(cx) {
    if (this.mateStarting) return;
    this.mateStarting = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try { await startFirstMate(); } finally { this.mateStarting = false; }
      this.mateLooks = {};
      Chat.prototype.mateTick.call(this, cx);
      cx.notify();
    });
  }
  startMateButton(t) {
    const busy = Boolean(this.mateStarting);
    return h_flex().id("mp-chat-start-mate").flex_none().h(24).px(10).rounded(T.r.ctrl).items_center().cursor_pointer().bg(t.accent)
      .text_size(T.text.xs).font_medium().text_color(t.accent_foreground).opacity(busy ? 0.6 : 1).hover((s) => s.opacity(0.9))
      .on_click((_e, cx) => this.startMate(cx)).child(busy ? "Starting…" : "Start the First Mate");
  }

  // Where the First Mate conversation is kept (task P10.SS1.SH1.T132): FleetCommand's plan-home copy, where the First Mate
  // and every machine's chat read it, whatever project is open (task P30.SS2.SH4.T17).
  async firstMateSlug() {
    const p = this.project;
    // A Herdr space keeps no ledger (task P30.SS1.SH1.T91: a line sent with one open was written in no project).
    if (isFirstMateHomeProject(p) && this.fmTo?.role !== ORCHESTRATOR) return this.destSlug(FIRST_MATE);
    const sds = (await listProjects().catch(() => [])).filter((sd) => !sd.loose && sd.path && String(sd.name).toLowerCase() === "fleetcommand");
    const fc = sds.find((sd) => isLocalFleet(sd.fleet)) ?? sds[0];
    if (!fc) return null;
    this.fmSlugSeen = (await conversationOf(fc.slug).catch(() => null))?.send?.slug ?? fc.slug;
    return this.fmSlugSeen;
  }
  // The same without waiting (task P10.SS1.SH1.T164): the open FleetCommand's copy, else as found last time.
  firstMateSlugNow() {
    const p = this.project;
    // A Herdr space keeps no ledger (task P30.SS1.SH1.T91: a line sent with one open was written in no project).
    if (isFirstMateHomeProject(p) && this.fmTo?.role !== ORCHESTRATOR) return this.destSlug(FIRST_MATE);
    return this.fmSlugSeen ?? null;
  }
  // Writes a First Mate conversation line to the ledger, so a restart or another machine still shows it. The line
  // stays on screen from the window's copy until the ledger read holds its ids; a line that could not be written
  // says so under it and stays in the window's copy.
  // `o.slug`: the copy chosen at the send; `o.after`: what keeping the line it answers gave (its thread);
  // `o.once`: written only when that thread holds no answer yet (the First Mate's Stop hook writes it, task T164);
  // `o.wait`: how long that hook is given first (ms). The line is on screen meanwhile.
  // Returns a promise of what recordChatLine gave (null when nothing was written).
  keepFirstMateLine(cx, line, from, to, text, o = {}) {
    let done;
    const result = new Promise((r) => { done = r; });
    cx.spawn(async (cx) => {
      const slug = o.slug || await this.firstMateSlug();
      if (!slug) { line.unkept = "Not kept in any project's history: no project is open and FleetCommand is not listed."; toast("First Mate line not kept", line.unkept, "error"); cx.notify(); done(null); return; }
      const first = o.after ? await o.after : null;
      const thread = first?.ok ? first.thread : null;
      if (o.once && thread) line.thread = thread;
      if (o.wait) await pause(o.wait);
      const r = await recordChatLine(slug, from, to, text, { thread, once: Boolean(o.once && thread), input: o.input });
      if (r.ok) line.ids = r.ids;
      else { line.unkept = `Not kept in the history: ${r.err}`; toast("First Mate line not kept", r.err, "error"); }
      forgetConversation();
      cx.notify();
      this.reload(cx);
      done(r);
    });
    return result;
  }

  // ------------------------------------------------------------ attachments (task P4.SS1.SH1.T21)
  // Files are staged on this machine at once (a copy under <fleet home>/chat-files), shown as chips above the composer,
  // and go with the next message. A refused file (too big, a folder) is said in a toast; the others are kept.
  addStaged(cx, got) {
    const room = MAX_FILES - this.files.length;
    if (got.files.length > room) toast("Too many files", `A message takes ${MAX_FILES} files; ${got.files.length - Math.max(0, room)} were left out.`, "info");
    this.files = [...this.files, ...got.files.slice(0, Math.max(0, room))];
    for (const f of got.files) { const rel = thumbRel(f); if (rel) this.thumbs.set(rel, true); }
    if (got.errors.length) toast(got.errors.length === 1 ? "File not attached" : `${got.errors.length} files not attached`, got.errors.join("\n"), "error");
    try { this.input.focus(); } catch {}
    cx.notify();
  }
  attachPaths(cx, paths) {
    const list = (paths ?? []).map(String).filter(Boolean);
    if (!list.length || (!this.project && !this.fmTo && !this.termTo)) return;
    this.staging = (this.staging ?? 0) + 1;
    cx.notify();
    cx.spawn(async (cx) => { const got = await stageFiles(list); this.staging--; this.addStaged(cx, got); });
  }
  pickToAttach(cx) {
    cx.spawn(async (cx) => {
      let paths = null;
      if (typeof herdrApp.pickFiles !== "function") { toast("This Herdr has no file picker", "Drop the files on the chat instead, or update Herdr.", "info"); return; }
      try { paths = await herdrApp.pickFiles({ prompt: "Attach", multiple: true }); } catch (e) { toast("Could not open the file picker", String(e?.message ?? e), "error"); }
      if (paths?.length) this.attachPaths(cx, paths);
    });
  }
  pasteImage(cx) {
    if (!this.project && !this.fmTo && !this.termTo) return;
    this.staging = (this.staging ?? 0) + 1;
    cx.notify();
    cx.spawn(async (cx) => { const got = await stagePaste(); this.staging--; this.addStaged(cx, got); });
  }
  // The machine that holds what this message goes to: the First Mate's, or the open spacedock's.
  fileFleet(to = null) {
    if (this.termTo) return this.termTo.machine || null;
    if (this.fmTo) return this.fmTo.machine || null;
    if (!this.project?.slug) return null;
    const slug = this.destSlug(to ?? "all");
    const fleet = cachedSpacedock(slug)?.fleet ?? parseSpacedockSlug(slug).fleet;
    return isLocalFleet(fleet) ? null : fleet;
  }
  // Takes the staged files, carries them to the machine the message goes to, and hands the message's text (the words
  // with one "[attached] name (size): path" line per file) to `go`. A file that does not arrive keeps all of them
  // staged and the words in the composer.
  sendWithFiles(cx, text, go, to = null) {
    const files = this.files, box = this.input; // the box it was written in, whoever has the lines by then
    const fleet = this.fileFleet(to);
    this.files = [];
    this.sendingFiles = files.length;
    this.input.set_value(""); this.draft = ""; this.atShut = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const got = await deliverFiles(files, fleet);
      this.sendingFiles = 0;
      if (got.error) {
        toast("Message not sent", got.error, "error");
        this.files = [...files, ...this.files];
        if (!box.value().trim() && text) { box.set_value(text); if (this.input === box) this.draft = text; }
        cx.notify();
        return;
      }
      go(withAttachments(text, got.files), cx);
      cx.notify();
    });
  }
  // The picture's thumbnail when this machine kept one (<app home>/chat-thumbs, made when it was staged here), checked
  // once per file; a picture attached elsewhere shows its name and size only.
  thumbOf(f) {
    const rel = thumbRel(f);
    if (!rel) return null;
    const ok = this.thumbs.get(rel);
    if (ok === undefined) {
      this.thumbs.set(rel, false);
      let abs = null;
      try { abs = `${String(appHome()).replace(/\\/g, "/")}/${rel}`; } catch {}
      if (abs) fs.exists(abs).then((y) => { if (y) { this.thumbs.set(rel, true); this.wantDraw = true; } }, () => {});
    }
    return ok ? rel : null;
  }
  // A file in a message or staged: the picture (when this machine has it) or a file icon, its name and size.
  fileThere(path) { return fs.exists(path); }
  // The machine the line came from, as `--from` takes it; null: this one, or not known (saved lines do not say).
  lineFleet(e) {
    const fleet = e?.src ? parseSpacedockSlug(e.src).fleet : null;
    return isLocalFleet(fleet) ? null : fleet;
  }
  // A click on a picture, a file or a full path in a message (tasks P31.SS1.SH1.T33 and T36): it opens in the computer's own
  // viewer. A file shown to be not on this machine is fetched first from the machine it lies on (`from`: the line's); the line
  // over the list says so, and why when it cannot be. A file that may run as a program is never started: its folder is shown.
  async openFile(f, cx, from = null) {
    const busy = (this.openBusy ??= new Set());
    if (busy.has(f.path)) return; // the second press of a double click
    busy.add(f.path);
    try { await this.openFileNow(f, cx, from); } finally { busy.delete(f.path); }
  }
  async openFileNow(f, cx, from) {
    const click = (this.fileClick = (this.fileClick ?? 0) + 1);
    const say = (words) => { if (this.fileClick === click) { this.picNote = words; cx.notify(); } };
    const os = hostOs();
    // Only asking for a network path would sign this computer in to the one it names.
    if (/^[\\/]{2}/.test(f.path)) return say(`${f.name} is on a network path, which is not opened from the chat.`);
    let path = /^~[\\/]/.test(f.path) ? `${home()}/${f.path.slice(2)}` : f.path, asked = "";
    say(null);
    let there = false;
    if (/^[A-Za-z]:[\\/]/.test(path) === (os === "windows")) {
      try { there = Boolean(await this.fileThere(path)); } catch { there = await systemSeesFile(path); }
    }
    if (there === false) {
      say(from ? `Fetching ${f.name} from ${from}…` : `Fetching ${f.name} from the machine it lies on…`);
      const got = await fetchFile(f.path, from);
      if (got.error) return say(got.error);
      path = got.path;
      if (got.from && got.from !== from) asked = `${f.name} was fetched from ${got.from}.`;
      say(asked || null);
    }
    const target = { action: onlyShows(path) ? "open" : "reveal", path: picturePath(path, os) };
    if (target.action === "reveal") say([asked, `${f.name} is no picture or document, so it was not started: its folder is shown.`].filter(Boolean).join(" "));
    try {
      if (target.action === "open") return void (await openPath(target.path));
      const r = await exec(openerFor(os), openArgs(target, os));
      // Windows Explorer exits 1 even when it showed the folder.
      if (r?.code && os !== "windows") throw new Error(String(r.stderr || `exit ${r.code}`));
    } catch (e) { say(`${f.name} could not be opened on this computer: ${String(e?.message ?? e)}`); }
  }
  // A full path in a message's words, as the text names it.
  openNamed(text, cx, from) {
    const path = fileOfRef(text);
    return this.openFile({ name: path.split(/[\\/]/).filter(Boolean).pop() ?? path, path }, cx, from);
  }
  // Task P31.SS1.SH1.T34: the ticket number in a line's head. A click opens the ticket and does nothing else to the line.
  ticketChip(t, id, e) {
    return div().id(id).flex_shrink_1().min_w(0).truncate().cursor_pointer().text_size(T.text.xs).text_color(t.dim)
      .hover((s) => s.text_color(t.accent)).tooltip("Open ticket")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); cx.spawn((cx) => this.openTicket(e, cx)); })
      .child(`#${e.task}`);
  }
  async ticketProjects() { return (await listProjects()).filter((p) => !p.loose); }
  // The items of a plan read whole, when the rows held are not all of it (finished Tasks of a project not opened yet);
  // null when there is nothing more to read, false when a plan that is here could not be read.
  async ticketPlan(p) {
    if (demo() || !p.path || (p.planItems && planHolds(p) === "all")) return null;
    const r = await fleetctlFor(p.fleet, ["plan", "ls"], { json: true, root: p.path }, 20000).catch(() => null);
    if (r?.ok && Array.isArray(r.json)) return r.json;
    return p.planItems?.length ? false : null;
  }
  // { p, level } of the Ship, Station or Task `id`: the plan of the line's own project first, then every other one.
  async findTicket(e) {
    const id = String(e.task).toLowerCase();
    const hit = (p, items) => {
      const x = (items || []).find((y) => String(y?.id).toLowerCase() === id);
      const level = x ? x.level ?? (x.kind === "epic" ? "epic" : "task") : null;
      return ["task", "sprint", "feature"].includes(level) ? { p, level, id: x.id } : null;
    };
    const all = await this.ticketProjects();
    const own = [this.homeLines() ? null : this.project, all.find((p) => p.slug === e.src)].filter(Boolean);
    const rest = all.filter((p) => !own.some((o) => o.slug === p.slug)).sort((a, b) => Number(isLocalFleet(b.fleet)) - Number(isLocalFleet(a.fleet)));
    let unread = false;
    const whole = async (p) => { const items = await this.ticketPlan(p); if (items === false) unread = true; return hit(p, items); };
    const held = (p) => hit(p, p.planItems) ?? hit(p, p.tasks);
    for (const p of own) { const found = held(p) ?? await whole(p); if (found) return found; }
    for (const p of rest) { const found = held(p); if (found) return found; }
    for (const p of rest) { const found = await whole(p); if (found) return found; }
    return { unread };
  }
  // A Task opens in its project's Tasks page with the panel on it. A Station or Ship has no such panel: it opens in the
  // project's Plan. The full-width chat covers the page, so it goes back to the column.
  async openTicket(e, cx) {
    this.picNote = null; // the one line over the list
    const found = await this.findTicket(e);
    if (!found.p) {
      this.picNote = `Ticket #${e.task} was not found in any plan here.${found.unread ? " One plan could not be read." : ""}`;
      cx.notify();
      return;
    }
    const { p, level, id } = found;
    setShared(FULL, false);
    if (level === "task") {
      selectProject(p.slug, "tasks");
      openTaskPanel(p.slug, id);
      showCenter("mp-view");
    } else {
      closeTaskPanel();
      (await modOf("planview", () => import("./planview.js"))).openInPlan(p.slug, id);
    }
    cx.notify();
  }
  fileChip(t, id, f, onRemove = null, from = null) {
    const pic = this.thumbOf(f);
    const size = typeof f.size === "number" ? fmtSize(f.size) : f.size;
    return v_flex().id(id).flex_none().max_w(200).gap(2).p(4).rounded(T.r.ctrl).border_1().border_color(t.border).bg(t.background)
      .tooltip(f.path)
      .cursor_pointer().on_click((_e, cx) => { this.openFile(f, cx, from); })
      .when(Boolean(pic), (el) => el.child(div().w(160).h(100).rounded(T.r.ctrl).overflow_hidden().bg(t.raised).child(image(pic).size_full())))
      .child(h_flex().gap(6).items_center().min_w(0)
        .child(iconEl(f.image ? "eye" : "file-text", t.dim, 12))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.foreground).child(f.name))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(size))
        .when(Boolean(onRemove), (el) => el.child(iconButton(t, `${id}-x`, "x", (e, cx) => { cx.stop_propagation(); onRemove(e, cx); }, `Remove ${f.name}`, { size: 18 }))));
  }

  // `scripted` (the palette's chat-say command): that text is sent as the composer sends it, and the owner's draft
  // in the composer is left as it is.
  send(cx, scripted = null) {
    const text = scripted != null ? String(scripted).trim() : this.input.value().trim();
    if (this.sendingFiles) return; // the last message's files are still on their way
    // The agent the box names has the line, whatever terminal came on show since (task P30.SS2.SH4.T12).
    if (scripted == null && this.termTo) {
      const to = this.termTo;
      if (this.files?.length) this.sendWithFiles(cx, text, (full, cx) => this.sendTerminal(cx, to, full, text));
      else if (text) this.sendTerminal(cx, to, text);
      return;
    }
    // Staged files go with the composer's message (a scripted line leaves them staged).
    if (scripted == null && this.files?.length && (this.fmTo || this.project)) {
      if (this.fmTo) { this.sendWithFiles(cx, text, (full, cx) => this.sendFirstMate(cx, full, true, text)); return; }
      if (!isEngineProject(this.project)) { toast("Files go to a FleetCommand team", "This project's agents are reached by typing into their terminals; attach files in a FleetCommand project's chat.", "info"); return; }
      this.draft = text;
      const to = this.target();
      const task = this.replyTo && this.replyTo.from === to ? this.replyTo.task : null;
      this.replyTo = null;
      this.sendWithFiles(cx, text, (full, cx) => this.sayNow(cx, to, full, task, undefined, false, null, text), to);
      return;
    }
    if (text && this.fmTo && scripted == null) { this.sendFirstMate(cx, text); return; }
    // Task P30.SS1.SH1.T91: the First Mate conversation with no First Mate running: said, never typed to another agent
    // of its space as a line nobody keeps.
    if (text && !this.fmTo && this.firstMateHome()) {
      toast("Not sent: no First Mate runs on this machine", "Start it with the First Mate button; your words are still in the box.", "error");
      return;
    }
    if (!text || !this.project) return;
    const kept = this.draft;
    this.draft = text;
    // Team by default; exactly one @agent or a reply: a direct message (several @: a team message they answer).
    const to = this.target();
    if (scripted != null) this.draft = kept;
    const task = this.replyTo && this.replyTo.from === to ? this.replyTo.task : null;
    if (!isEngineProject(this.project)) { this.sendDirect(cx, to, text); return; }
    if (scripted == null) {
      this.input.set_value("");
      this.draft = "";
      this.atShut = null;
    }
    if (scripted == null) this.replyTo = null;
    const p = this.project;
    this.sayNow(cx, to, text, task, undefined, scripted != null, (r) => {
      // A loose agent starts on the first message: the message becomes its first prompt.
      if (r.ok && p.loose && p.agents[0] && !liveAgent(p, p.agents[0].name)) startAgent(p, p.agents[0], text);
    });
  }
  // The copy of the project a line to `to` is written in (task P10.SS1.SH1.T91): the one holding the message it
  // answers, else where that agent last spoke, else the plan home's copy, where the First Mate reads it.
  destSlug(to, thread = null) {
    const p = this.project;
    if (!p) return null;
    return routeSlug(this.events, to, this.sendSlug ?? p.slug, thread);
  }
  // One line from the owner to `to`: drawn at once (in this frame), written with `fleetctl say` at once, and the
  // ledger read straight after, without waiting for a new snapshot of the spacedock (task P4.SS1.SH1.T2). A failed
  // send stays on screen marked "Not delivered", with the toast. `inRender`: called while the chat draws (the
  // palette's chat-say), where cx.notify() is not allowed and the frame being drawn shows the line anyway.
  // Task P10.SS1.SH1.T234: the line is drawn at once marked "Saving…", and is sent (and shown as sent) only once the
  // owner-input backup holds it, read back (ownerkeep.js); a line that cannot be kept leaves the chat and goes back
  // into the box, and nothing is sent. A failed send stays marked "Not yet delivered, retrying" and is sent again
  // until it lands.
  // `typed`: the composer's own words when the line carries files too (the saved draft is those words).
  sayNow(cx, to, text, task, thread, inRender = false, after = null, typed = null) {
    const p = this.project;
    const tr = traceSend(text, to);
    const line = sentLine(this.events, to, text, task);
    if (thread) line.thread = thread;
    line.saving = true;
    line.of = p?.slug;
    line.ofHome = isFirstMateHomeProject(p);
    this.sent = [...(this.sent ?? []), line].slice(-20);
    toEnd(this);
    if (!inRender) cx.notify();
    const dest = this.destSlug(to, thread);
    // Called while the chat draws (a palette line), the work starts from a timer: file reads begun inside a draw did
    // not finish until a later frame, and the line stayed on "Saving…" in the proof window (21 Dec).
    const work = (cx) => cx.spawn(async (cx) => {
      let input = null;
      try {
        input = await keepInput({ kind: "chat", where: dest, to: String(to || "all"), task: task ?? null, thread: thread ?? null, text, act: { type: "fleetctl", argv: sayArgv(dest, to, text, task, undefined, thread) } });
      } catch (e) {
        this.sent = (this.sent ?? []).filter((l) => l !== line);
        toast("Not kept, so not sent", `Your message could not be saved on this computer (${String(e?.message ?? e)}); it is back in the box.`, "error");
        if (!this.input.value().trim()) { this.input.set_value(text); this.draft = text; }
        cx.notify();
        return;
      }
      if (!inRender) clearDraft("chat:team", typed ?? text);
      line.saving = false;
      line.input = input;
      cx.notify();
      const r = await say(dest, to, text, task, undefined, undefined, thread, input);
      traceSaid(tr, r.ok);
      after?.(r);
      if (!r.ok) { line.failed = plainError(r.err || "fleetctl say failed"); sentFailed(input, line.failed); toast("Message not delivered yet", `${line.failed}. It is kept and sent again until it lands.`, "error"); }
      else sentOk(input);
      if (r.ok && this.project?.slug === p.slug) {
        forgetConversation();
        const events = (await loadConversation(p.slug, { fresh: true })).events;
        if (this.project?.slug === p.slug && this.eventsSlug !== FM_CHAT && events.length >= this.events.length) { if (!sameLines(this.events, events)) this.events = events; this.sent = withSent(events, this.sent).left; }
        loadMailbox().then((m) => publishCount(m.open)).catch(() => {});
      }
      if (atListEnd(this)) toEnd(this);
      cx.notify();
      this.reload(cx);
    });
    if (inRender) cx.timer.after(1, work); else work(cx);
  }

  doneKeys(e) {
    const out = [this.project?.slug, this.eventsSlug, this.sendSlug, e?.src, this.project?.name].filter(Boolean);
    return [...new Set(out)];
  }
  eventIndex(allEv, e) {
    return placeOf(allEv, e);
  }
  questionState(e, allEv) {
    const evIdx = this.eventIndex(allEv, e);
    const holds = this.project?.planItems ?? this.project?.holds ?? null;
    const answerer = leadFor(this.project) ?? FIRST_MATE;
    const doneShared = shared("mp.mailboxDone");
    // One set for every question on show, made again when either list changed (its words are compared: Herdr hands out a new copy).
    const done = Array.isArray(doneShared) && doneShared.length
      ? keptWhile(this, "keptDone", [this.doneIds, doneShared.join("|")], () => new Set([...(this.doneIds ?? []), ...doneShared])) : this.doneIds;
    const superseded = evIdx >= 0 && supersededInThread(allEv, evIdx);
    // Task P30.SS1.SH1.T91: a question that "is on the Decisions page" is answered there: once its decision is, the
    // line shows that answer and no buttons (the First Mate's of 25 Dec 17:25 kept Approve, Reject and Wait).
    let onPage = null;
    try { onPage = decisionsPageAnswer(e, decisionsNow()); } catch {}
    const rawAns = (onPage?.kind === "hold" ? onPage : null) ?? (evIdx >= 0 ? questionAnswer(allEv, evIdx, { holds, done, keys: this.doneKeys(e), answerer }) : null);
    // Which decision it is cannot be told from here: no quick answers under it, and a link to the Decisions page.
    const page = onPage?.kind === "page" && !rawAns;
    const ans = superseded && rawAns?.kind === "done" ? null : rawAns;
    return { ans, superseded, answered: Boolean(ans) || superseded, page: page && !superseded };
  }

  // Dense, bubble-less log (Linear comments / Zed agent panel): 20px avatar, "name · time · → to · #task" on
  // one line, consecutive messages from the same sender grouped under it; task and command events and
  // system notes are single dim lines aligned to the message text (no cards).
  item(t, e, i, prev, list = []) {
    const p = this.project;
    const TEXT_X = 16 + 20 + 8; // left edge of message text: px + avatar + gap
    if (e.type === "system") {
      return h_flex().id(`mp-c-${i}`).w_full().pl(TEXT_X).pr(16).py(4).gap(8).items_start()
        .child(wrapText().text_size(T.text.xs).text_color(t.dim).child(e.text))
        .child(div().flex_none().child(relTime(t, `mp-c-ts-${i}`, e.ts, { text: fmtTime(e.ts) })));
    }
    // A line sent to the agent's steering inbox (its own box, task P10.SS1.SH1.T136): who sent it, and its state.
    if (e.type === "inbox") {
      return h_flex().id(`mp-c-${i}`).w_full().pl(TEXT_X - 18).pr(16).py(4).gap(6).items_start()
        .child(div().flex_none().pt(2).child(iconEl("inbox", t.accent, 12)))
        .child(wrapText().text_size(T.text.xs).text_color(t.muted).child(`${e.from} → ${e.to}'s inbox${e.state ? ` (${e.state})` : ""} · ${e.text}`))
        .child(div().flex_none().child(relTime(t, `mp-c-ts-${i}`, e.ts, { text: fmtTime(e.ts) })));
    }
    if (e.type === "task" || e.type === "tool") {
      const isTask = e.type === "task";
      const canOpen = isTask && Boolean(e.task);
      return h_flex().id(`mp-c-${i}`).w_full().pl(TEXT_X - 18).pr(16).py(4).gap(6).items_start().rounded(T.r.ctrl)
        .when(canOpen, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Open task")
          .on_click(() => openTaskPanel(p.slug, Number(e.task) || e.task)))
        .child(div().flex_none().pt(2).child(iconEl(isTask ? "check" : "terminal", isTask ? OK : t.dim, 12)))
        // Who said it heads the words, on the same wrapped lines, so a long report gets the row's width (not a
        // column squeezed beside a long Commander name).
        .child(wrapText().text_size(T.text.xs).text_color(isTask ? t.muted : t.dim).child(e.from ? `${e.from} · ${e.text}` : e.text))
        .child(div().flex_none().child(relTime(t, `mp-c-ts-${i}`, e.ts, { text: fmtTime(e.ts) })));
    }
    const grouped = prev && prev.type === "message" && prev.from === e.from && prev.to === e.to && new Date(e.ts) - new Date(prev.ts) < GROUP_MS;
    const att = splitAttachments(e.text);
    const mine = e.from === "ty";
    const plain = mine || isPlain(att.text);
    const onFile = (path, cx) => { this.openNamed(path, cx, this.lineFleet(e)); };
    const direct = e.to && e.to !== "all";
    const live = mine ? null : liveAgent(p, e.from);
    const hovered = this.hoverMsg === i;
    // A line to a First Mate: waiting, delivered (still in its queue while it works), or not delivered (P1.SS2.SH1.T19).
    // Task P30.SS2.SH4.T7: the ledger's copy of a line sent from here keeps its mark (the ledger holds only the words).
    const own = mine ? ownCopy(e) : null;
    const sent = own ? sentLineState(own, Date.now(), Boolean(own.queued) && firstMateBusy(own.once ? own.terminal : liveFirstMate(sameName(e.to, ORCHESTRATOR) ? { role: ORCHESTRATOR } : this.fmTo)?.address)) : null;
    // A question or approval request to you; a plain statement to you ("received ...") gets no Approve / Reject / Wait (P8.SS1.SH1.T40).
    const askedMe = !mine && !e.fm && e.to === "ty" && asksSomething(e);
    // Answered already (in chat, via approval/hold/Decisions, or marked done) or superseded by a newer question in the
    // same thread: no quick answers left under it. Read against every event including optimistic sent lines (T36).
    const allEv = askedMe ? Chat.prototype.sentEvents.call(this) : null;
    const qState = askedMe ? this.questionState(e, allEv) : { ans: null, superseded: false, answered: false };
    const { ans, answered } = qState;
    const listKb = Boolean(KC(this).fh?.is_focused?.());
    const kbSel = listKb && this.selMsg === i && this.hoverMsg == null;
    // Key hints (A R W) while the row is hovered or keyboard-selected.
    const onPage = Boolean(qState.page);
    // Only a line that asks for a yes has them: Approve under any other sends an approval of nothing (P30.SS2.SH4.T4).
    const forYes = askedMe && !answered && !onPage && asksForYes(e);
    const hints = forYes && (hovered || kbSel);
    const quick = (id, label, color, text, key) => h_flex().id(id).h(22).pl(8).pr(hints ? 4 : 8).gap(6).rounded(T.r.ctrl).items_center().cursor_pointer()
      .border_1().border_color(t.border).text_color(color).text_size(T.text.xs).font_medium().hover((s) => s.bg(t.hover).border_color(t.input))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => this.answerAsk(cx, e, key, text))
      .child(label).when(hints, (el) => el.child(kbd(t, key.toUpperCase())));
    return h_flex().id(`mp-c-${i}`).w_full().px(16).pt(grouped ? 2 : 10).gap(8).items_start().relative()
      .border_1().border_color(kbSel ? t.accent : clear)
      .when(hovered, (el) => el.bg(t.hover))
      .on_hover((h, cx) => {
        const n = h ? i : this.hoverMsg === i ? null : this.hoverMsg;
        if (n !== this.hoverMsg) {
          this.hoverMsg = n;
          // A question to you under the mouse takes the keyboard (A / R / W) unless a draft is being written.
          if (h && askedMe && !String(this.draft ?? "").trim()) { try { KC(this).fh?.focus(); globalThis.__fvZone = "chat"; } catch {} }
          cx.notify();
        }
      })
      .when(askedMe, (el) => el.on_mouse_down("left", (_e, cx) => { this.selMsg = i; try { KC(this).fh?.focus(); } catch {} cx.notify(); }))
      .child(grouped ? div().w(20).flex_none() : mine
        ? h_flex().flex_none().size(20).rounded_full().bg(t.accent).items_center().justify_center().text_size(T.text.xs).font_semibold().text_color(t.accent_foreground).child("Y")
        : div().id(`mp-c-av-${i}`).flex_none().cursor_pointer().tooltip(`Show only ${e.from}`).on_click((_e, cx) => this.filterTo(e.from, cx)).child(agentAvatar(t, e.from, live, 20)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .when(!grouped, (el) => el.child(h_flex().h(20).gap(6).items_center()
          .child(mine ? div().text_size(T.text.xs).font_semibold().child("You")
            : div().id(`mp-c-who-${i}`).min_w(0).truncate().text_size(T.text.xs).font_semibold().cursor_pointer().hover((s) => s.text_color(t.accent))
              .tooltip(`Show only ${e.from}`).on_click((_e, cx) => this.filterTo(e.from, cx)).child(direct && e.to !== "ty" ? shortAgentName(e.from) : e.from))
          .when(direct, (el) => el.child(div().id(`mp-c-pair-${i}`).flex_shrink_1().min_w(0).truncate().cursor_pointer().text_size(T.text.xs).text_color(t.dim)
            .hover((s) => s.text_color(t.accent))
            .on_click((_e, cx) => { this.pair = [e.from, e.to]; this.filter = null; toEnd(this); cx.notify(); })
            .tooltip(`To ${e.to === "ty" ? "you" : e.to}. Click to show only this conversation`)
            .child(`→ ${e.to === "ty" ? "you" : shortAgentName(e.to)}`)))
          // The Task is named once: an agent's own name has it already, and said twice it ran under the agents' strip.
          .when(Boolean(e.task) && ![e.from, e.to].some((n) => sameName(String(n ?? "").replace(/@.*$/, ""), `cmd-${e.task}`)), (el) => el.child(this.ticketChip(t, `mp-c-task-${i}`, e)))
          .child(div().flex_none().child(relTime(t, `mp-c-ts-${i}`, e.ts, { text: fmtTime(e.ts) })))))
        // An agent's words with lines, lists, bold, code or a table: drawn as in its terminal (task P30.SS2.SH4.T10).
        .when(Boolean(att.text) && !plain, (el) => el.child(answerView(t, `mp-c-md-${e.id ?? e.ts}`, att.text, {
          cols: answerCols(this.w, this.fullOn), size: T.text.xs, line: T.lh.sm, root: p?.path ?? p?.dir ?? "", fleet: p?.fleet ?? "local", onFile })))
        .when(Boolean(att.text) && plain, (el) => el.child(filesText(t, `mp-c-md-${e.id ?? e.ts}`, att.text, { size: T.text.xs, line: T.lh.sm, onFile }) ?? wrapText(false).text_size(T.text.xs).line_height(`${T.lh.sm}px`).text_color(t.foreground).child(att.text)))
        // Attached files: a thumbnail for a picture this machine has, else name and size (task P4.SS1.SH1.T21).
        .when(att.files.length > 0, (el) => el.child(h_flex().flex_wrap().gap(6).pt(2)
          .children(att.files.map((f, k) => this.fileChip(t, `mp-c-f-${i}-${k}`, f, null, this.lineFleet(e))))))
        // A line to a First Mate: waiting (queued for its turn), then delivered (P1.SS2.SH1.T19).
        .when(Boolean(sent), (el) => { const st = sent; return el.child(div().id(`mp-c-st-${i}`).text_size(T.text.xs).whitespace_normal()
          .text_color(st.kind === "failed" ? BAD : st.kind === "delivered" ? t.dim : t.accent).opacity(st.kind === "delivered" ? 0.8 : 1).child(st.text)); })
        // A question to you: answer with one click; once answered or marked done, show what was decided and when.
        .when(askedMe && onPage, (el) => el.child(h_flex().pt(3).pb(2).child(div().id(`mp-c-dec-${i}`).cursor_pointer().text_size(T.text.xs).font_medium().text_color(t.accent)
          .hover((s) => s.opacity(0.8)).tooltip("This question is answered on the Decisions page")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => { openDecisions(); showCenter("mp-view"); }).child("Open Decisions"))))
        .when(forYes, (el) => el.child(h_flex().pt(4).pb(2).gap(6)
          .children(QUICK.map(([key, label, color, text]) => quick(`mp-c-q${key}-${i}`, label, color ?? t.muted, text, key)))))
        .when(askedMe && Boolean(ans), (el) => el.child(h_flex().id(`mp-c-ans-${i}`).pt(3).pb(2).gap(6).items_center()
          .child(wrapText().text_size(T.text.xs).text_color(t.dim).child(formatAnswerLabel(ans)))
          .when(Boolean(ans?.at), (el) => el.child(relTime(t, `mp-c-ans-ts-${i}`, ans.at, { text: fmtTime(ans.at) }))))))
      // Hover: reply straight to the sender (icon button, top right of the row).
      .when(hovered && !mine, (el) => el.child(h_flex().absolute().top(grouped ? 0 : 8).right(12).child(
        iconButton(t, `mp-c-reply-${i}`, "send", (_e, cx) => { this.leaveTerminal(); this.replyTo = e; this.input.focus(); cx.notify(); }, `Reply to ${e.from}`, { size: 22, filled: true }))));
  }

  filterTo(name, cx) {
    if (sameName(name, ORCHESTRATOR)) { this.openBox(this.mateBox ? null : name, cx); cx.notify(); return; }
    this.pick(this.filter === name && !this.pair ? null : name);
    toEnd(this);
    cx.notify();
  }

  sendDirect(cx, to, text) {
    const p = this.project;
    const live = p.agents.map((a) => ({ a, l: liveAgent(p, a.name) })).filter((x) => x.l);
    const name = to && to !== "all" ? to : live.length === 1 ? live[0].a.name : null;
    if (!name) {
      toast("Who should get it?", live.length ? `Start with @name: ${live.map((x) => x.a.name).join(", ")}.${p.fm ? " firstmate itself listens in its own space." : ""}`
        : `Nothing in ${p.name} is running, so there is no terminal to type into.${p.fm ? " firstmate itself listens in its own space." : ""}`, "info");
      return;
    }
    const l = liveAgent(p, name);
    if (!l) { toast(`${name} is not running`, "There is no terminal to type into; the message is still in the box.", "info"); return; }
    this.input.set_value("");
    this.draft = "";
    this.atShut = null;
    this.replyTo = null;
    const slug = p.slug;
    cx.spawn(async (cx) => {
      // Task P10.SS1.SH1.T234: kept in the owner-input backup before it is typed into the terminal.
      let input = null;
      try {
        input = await keepInput({ kind: "terminal", where: slug, to: name, text, act: { type: "terminal" } });
        cx.notify(); // on screen from here (ownerkeep.js typedLines), marked as being sent
        clearDraft("chat:team", text);
      } catch (e) {
        toast("Not kept, so not sent", `Your message could not be saved on this computer (${String(e?.message ?? e)}); it is back in the box.`, "error");
        if (!this.input.value().trim()) { this.input.set_value(text); this.draft = text; }
        cx.notify();
        return;
      }
      const err = await sendToAgent(p, name, l, text);
      if (err) {
        // Task P30.SS2.SH4.T7: it stays in the chat, marked, and is typed again until it lands (ownerkeep.js).
        sentFailed(input, err);
        toast(`Not delivered to ${name} yet`, `${err}. It is kept and sent again until it lands.`, "error", { live: l });
      } else { sentOk(input); logLocalChat(slug, { to: name, text, input }); } // `input`: the backup's line is this one (lines)
      this.reload(cx);
    });
  }

  // A question to you, answered with one click or key. A fleetctl approval request is decided with
  // `fleetctl approve|reject <id>`, as the Mailbox does (a message would leave it open); Wait, and any other
  // question, goes to the asker as a message.
  answerAsk(cx, e, key, text) {
    if (!asksForYes(e)) return; // the keys A, R and W reach a question that has no buttons too
    if (e?.type === "approval" && e.approvalId != null && (key === "a" || key === "r")) {
      const verb = key === "a" ? "approve" : "reject";
      const at = e.src ?? this.project?.slug;
      if (!at) return;
      cx.spawn(async (cx) => {
        // Decided where it was asked: the copy whose ledger holds the request (task P10.SS1.SH1.T91).
        const r = await hp([verb, String(e.approvalId)], { p: at, as: "ty" });
        if (!r.ok) toast(verb === "approve" ? "Not approved" : "Not rejected", r.err, "error");
        // The buttons go at once; the next read of the ledger brings the decision itself.
        else this.events = [...this.events, { type: "system", from: "ty", to: "all", answers: e.approvalId, ts: new Date().toISOString(), text: `${verb === "approve" ? "Approved" : "Rejected"}: ${e.text}` }];
        cx.notify();
      });
      return;
    }
    // In the asked message's thread, so the asker sees which message this answers (P8.SS1.SH1.T40).
    this.sendTo(cx, e.from, text, e.task, replyThread(e), { id: e.id ?? null, from: e.from, ts: e.ts, text: e.text });
  }
  sendTo(cx, to, text, task, thread, answers = null) {
    // Task P30.SS2.SH4.T10: in the First Mate's conversation (no project open, or its own space) a press on Approve did nothing.
    // The answer goes as a line written there does, to who asked; the draft and who gets the next line stay as they are.
    const orch = sameName(to, ORCHESTRATOR);
    if (this.firstMateHome() && (orch || sameName(to, FIRST_MATE) || sameName(to, this.fmTo?.name))) {
      const was = this.fmTo;
      if (orch !== (was?.role === ORCHESTRATOR) || !was) this.fmTo = orch ? orchestratorTalk() : firstMateTalk() ?? awayFirstMate();
      const mine = this.fmTo;
      this.sendFirstMate(cx, text, true, null, answers);
      if (mine !== was) this.fmTo = was;
      cx.notify();
      return;
    }
    if (!this.project || (this.firstMateHome() && !isFirstMateHomeProject(this.project))) { toast("Not sent", `Open the project ${to} works in to answer it.`, "info"); return; }
    if (!isEngineProject(this.project)) { this.sendDirect(cx, to, text); return; }
    this.sayNow(cx, to, text, task, thread);
  }

  // No project open: a compact list of projects to open (each one's chat appears once it is open).
  picker(t) {
    const list = this.pickList ?? [];
    const open = (x) => { selectProject(x.slug, "overview"); showCenter("mp-view"); };
    return v_flex().w_full().px(T.sp.md).pt(T.sp.lg).gap(T.sp.xxs)
      .child(div().px(T.sp.sm).pb(T.sp.sm).text_size(T.text.xs).text_color(t.dim).whitespace_normal().child("Open a project to chat with its team."))
      .children(list.map((x) => h_flex().id(`mp-chat-pick-${x.slug}`).h(T.h.rowDense).px(T.sp.sm).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click(() => open(x))
        .child(tile(x.name, { kind: "project", size: 16, color: x.color, radius: 4 }))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(t.foreground).child(x.name))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(agentsText(x)))));
  }

  rail(t) {
    const p = this.project;
    // Without a project the rail lists the projects (click opens one; the panel then expands again).
    const projects = p ? [] : (this.pickList ?? []);
    // A click anywhere on the strip opens the chat; what has an action of its own keeps the press to itself.
    const own = (el) => div().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(el);
    const mate = this.firstMateHome() && this.hasOrchestrator();
    return v_flex().id("mp-chat").size_full().items_center().gap(8).py(12).bg(t.surface).rounded(T.r.dialog).border_1().border_color(t.border)
      .cursor_pointer().hover((s) => s.border_color(t.accent)).on_click((_e, cx) => { this.unread = 0; openChat(cx); })
      .child(own(iconButton(t, "mp-chat-expand", "chevron-left", (_e, cx) => { this.unread = 0; openChat(cx); }, "Open the chat", { size: 32 })))
      .child(own(iconButton(t, "mp-chat-rail-full", "maximize", () => { this.unread = 0; toggleFullChat(); }, "Open the chat full width", { size: 32 })))
      .child(div().relative().child(h_flex().size(28).rounded(T.r.panel).bg(t.raised).items_center().justify_center().child(iconEl("messages", t.accent, 14)))
        .when(this.unread > 0, (el) => el.child(h_flex().absolute().right(-6).top(-6).h(16).min_w(16).px(4).rounded(T.r.panel).bg(t.accent).items_center().justify_center()
          .text_size(T.text.micro).font_semibold().text_color(t.accent_foreground).child(String(Math.min(99, this.unread))))))
      .child(div().w(24).h(1).bg(t.border))
      .when(mate, (el) => el.child(own(div().id("mp-cr-orchestrator").cursor_pointer().tooltip("The Orchestrator: its own messages")
        .on_click((_e, cx) => { this.openBox(ORCHESTRATOR, cx); this.unread = 0; openChat(cx); }).child(this.mateFace(t, false, "mp-cr-label-orchestrator", RAIL_LABEL)))))
      .children(seen("strip", p && !mate ? (p.loose ? p.agents.map((a) => a.name) : stripPage(stripAgents(p, this.homeLines() ? NONE : this.events, this.filter), this.stripAll === p.slug).names) : []).map((name) => own(div().id(`mp-cr-${name}`).cursor_pointer().tooltip(p.loose ? name : agentTip(p, this.events, name))
        .on_click((_e, cx) => { if (!p.loose) this.openBox(name, cx); this.unread = 0; openChat(cx); })
        .child(v_flex().items_center().gap(2).child(agentAvatar(t, name, stripLive(p, this.events, name), 24))
          .when(!p.loose, (el) => el.child(labelLines(t, false, railLabel(shortLabel(p, this.events, name)), `mp-cr-label-${name}`, RAIL_LABEL)))))))
      .children(projects.map((x) => own(div().id(`mp-cr-p-${x.slug}`).cursor_pointer().tooltip(`Open ${x.name}`)
        .on_click(() => { selectProject(x.slug, "overview"); showCenter("mp-view"); })
        .child(tile(x.name, { kind: "project", size: 24, color: x.color, radius: 6 })))));
  }

  // Opens one box: an agent's own (its name) or the main chat (null), leaving a First Mate conversation.
  // The Orchestrator's box is in the First Mate's conversation, which FleetCommand keeps, and what is written in it goes to
  // the Orchestrator (task P30.SS2.SH4.T7).
  openBox(name, cx = null) {
    this.leaveTerminal();
    if (sameName(name, ORCHESTRATOR)) {
      const was = this.firstMateHome();
      this.pick(null);
      this.fmTo = { ...orchestratorTalk(), at: Date.now() };
      this.fmLeft = false;
      this.mateBox = true;
      this.pickInput();
      try { this.draft = this.input.value(); } catch {}
      if (!was && cx) this.reload(cx);
      try { toEnd(this); } catch {}
      return;
    }
    if (this.mateBox && name == null && cx) { this.mateBox = false; this.writeTo(FIRST_MATE, cx); return; }
    if (this.fmTo) { this.leaveFirstMate(); if (cx) this.reload(cx); }
    this.pick(name ?? null);
    this.selMsg = null;
    this.hoverMsg = null;
    try { toEnd(this); } catch {}
  }
  // Whether there is an Orchestrator to show a box for: one runs here, or the lines held name it.
  hasOrchestrator() {
    if (this.mateBox || this.fmTo?.role === ORCHESTRATOR) return true;
    try { if (orchestratorTerminal()) return true; } catch {}
    return keptWhile(this, "keptOrch", [this.events, this.events?.length], () => (this.events ?? []).some((e) => sameName(e?.from, ORCHESTRATOR) || sameName(e?.to, ORCHESTRATOR)));
  }
  mateFace(t, lit, id, width) {
    let live = null;
    try { const at = orchestratorTerminal(); live = at ? { status: firstMateBusy(at.address) ? "working" : "idle" } : null; } catch {}
    return v_flex().items_center().gap(2).child(agentAvatar(t, ORCHESTRATOR, live, 24)).child(labelLines(t, lit, shortLabel(null, [], ORCHESTRATOR), id, width));
  }
  // The strip beside the First Mate's conversation: the main chat, and the Orchestrator's box.
  mateStrip(t) {
    const entry = (id, tip, lit, face, go) => div().id(id).flex_none().cursor_pointer().tooltip(tip).on_click((_e, cx) => { go(cx); cx.notify(); })
      .child(div().p(2).rounded(T.r.ctrl).border_2().border_color(lit ? t.accent : clear).child(face));
    return v_flex().id("mp-chat-side").flex_none().w(60).h_full().items_center().pt(12).gap(8).border_l_1().border_color(t.border)
      .child(entry("mp-cs-main", "First Mate, Director and Orchestrator: the main chat", !this.mateBox,
        h_flex().size(24).rounded_full().bg(t.raised).items_center().justify_center().child(iconEl("messages", !this.mateBox ? t.accent : t.muted, 13)), (cx) => { if (this.mateBox) this.openBox(null, cx); }))
      .child(div().flex_none().w(24).h(1).bg(t.border))
      .child(entry("mp-cs-orchestrator", "The Orchestrator: its own messages, and the First Mate's to it", Boolean(this.mateBox), this.mateFace(t, Boolean(this.mateBox), "mp-cs-label-orchestrator"), (cx) => { if (!this.mateBox) this.openBox(ORCHESTRATOR, cx); }));
  }
  // The side strip of the open (or full-width) chat (task P10.SS1.SH1.T133: the owner saw "no icons just the chat
  // window" once it was expanded; the avatars were drawn by the collapsed rail only). The top icon is the main chat
  // (First Mate and Director), then one icon per other agent; the lit one is the box on show.
  agentStrip(t) {
    const p = this.project;
    const on = this.fmTo || this.pair ? undefined : this.filter ?? null;
    const { names, more } = stripPage(stripAgents(p, this.events, this.filter), !this.shortDraw && this.stripAll === p?.slug, on, this.shortDraw ? STRIP_LIGHT : STRIP_PAGE);
    seen("strip", names);
    // Square corners: a full ring ran through the name under the icon (task P30.SS2.SH4.T7).
    const ring = (lit, el) => el.p(2).rounded(T.r.ctrl).border_2().border_color(lit ? t.accent : clear);
    const entry = (id, tip, lit, name, face) => div().id(id).flex_none().cursor_pointer().tooltip(tip)
      .on_click((_e, cx) => { this.openBox(name, cx); cx.notify(); })
      .child(ring(lit, div().child(face)));
    return v_flex().id("mp-chat-side").flex_none().w(60).h_full().items_center().pt(12).gap(8).border_l_1().border_color(t.border)
      .child(entry("mp-cs-main", "First Mate, Director and Orchestrator: the main chat", on === null, null,
        h_flex().size(24).rounded_full().bg(t.raised).items_center().justify_center().child(iconEl("messages", on === null ? t.accent : t.muted, 13))))
      .child(div().flex_none().w(24).h(1).bg(t.border))
      .child(scrollY("mp-chat-side-scroll", v_flex().id("mp-chat-side-list").flex_1().min_h(0).w_full().items_center().gap(8).pb(12)
        // Each icon says whose it is (task P10.SS1.SH1.T136: every Commander's icon looked the same): its name and
        // Task on hover, and a short label under it.
        .children(names.map((name) => entry(`mp-cs-${name}`, `${agentTip(p, this.events, name)}: its own messages`, on === name, name,
          v_flex().items_center().gap(2).child(agentAvatar(t, name, stripLive(p, this.events, name), 24))
            .child(labelLines(t, on === name, shortLabel(p, this.events, name), `mp-cs-label-${name}`)))))
        .when(more > 0, (el) => el.child(div().id("mp-cs-more").flex_none().cursor_pointer().text_size(T.text.xs).text_color(t.accent).tooltip(`Show ${more} more agents`)
          .on_click((_e, cx) => { this.stripAll = p?.slug; cx.notify(); }).child(`+${more}`)))));
  }

  render(cx) {
    if (this.wantDraw) { this.wantDraw = false; cx.timer.after(1, (cx) => cx.notify()); }
    const t0 = Date.now();
    this.linesTop = null; // set by a draw that has the lines (lineEls)
    const el = this.draw(cx);
    traceShown(this.drawn ?? [], Date.now() - t0);
    traceFirstLines(this.drawn, this.asOf ? "saved" : this.project ? "conversation" : "chat file");
    return el;
  }
  draw(cx) {
    this.pickFromTour();
    // An agent's box on show lists its steering inbox too (read at most every 20 s; task P10.SS1.SH1.T136).
    if (this.filter && !this.pair && !this.fmTo && !isCollapsed(RIGHT)) this.loadBoxInbox(cx, this.filter);
    // Keyboard zone "chat" (F6 / "c" in the view, shortcuts.js): the task panel's composer when it is open, else the chat's.
    const fz = shared("mp.focus");
    if (fz?.to === "chat" && fz.at !== this.fzAt && Date.now() - fz.at < 3000) {
      this.fzAt = fz.at;
      globalThis.__fvZone = "chat";
      // A timer task, not cx.spawn: focus() throws during render and a spawn body starts synchronously.
      cx.timer.after(1, (cx) => {
        if (isCollapsed(RIGHT)) { run("layout.resize", { id: RIGHT.id, px: RIGHT.open }); setShared(RIGHT.key, false); }
        try { (shared("mp.taskPanel") && this.tpInput ? this.tpInput : this.input).focus(); } catch {}
        cx.notify();
      });
    }
    const t = theme();
    const p = this.project;
    const slug = currentSlug();
    if (slug && slug !== p?.slug && this.wanted !== slug) { this.wanted = slug; this.reload(cx); }
    if (!slug && this.wanted !== null) { this.wanted = null; this.reload(cx); }
    // Agent page: the conversation follows the agent (a filter pill; × shows the whole team again).
    const ctx = p?.loose ? null : agentCtxOf();
    if (ctx !== this.agentCtx) {
      this.agentCtx = ctx;
      if (p && (!ctx || p.agents.some((a) => a.name === ctx))) { this.pick(ctx); toEnd(this); }
    }
    // Older code opens tasks with mp.openTask: show them in this panel.
    const ot = shared("mp.openTask");
    if (ot && ot.at !== this.otSeen) { this.otSeen = ot.at; cx.spawn(async () => openTaskPanel(ot.slug, ot.id)); }
    let tp = shared("mp.taskPanel");
    if (panelLeft(this, tp, view()) && !this.descEdit) { tp = null; cx.spawn(async () => closeTaskPanel()); }
    if (tp && tp.at !== this.tpSeenAt) {
      this.tpSeenAt = tp.at; this.tpMenu = null; this.tpConfirm = null; this.descEdit = null; this.tpAll = null;
      if (isCollapsed(RIGHT)) cx.spawn(async () => { run("layout.resize", { id: RIGHT.id, px: RIGHT.open }); setShared(RIGHT.key, false); });
    }
    const dm = shared("mp.devTpMenu"); // design previews only: open a task panel dropdown
    if (tp && dm && dm.at !== this.dmAt) { this.dmAt = dm.at; this.tpMenu = `${tp.slug}/${tp.id}:${dm.k}`; }
    const dd = shared("mp.devChatDraft"); // design previews only: put a draft in the composer ({ text, at })
    if (dd && dd.at !== this.ddAt) { this.ddAt = dd.at; cx.timer.after(1, (cx) => { this.input.set_value(dd.text ?? ""); this.draft = this.input.value(); this.atIdx = dd.idx ?? 0; try { this.input.focus(); } catch {} cx.notify(); }); }
    if (!KC(this).fh && !KC(this).asked) { KC(this).asked = true; cx.timer.after(1, (cx) => { try { KC(this).fh = cx.focus_handle(); } catch {} cx.notify(); }); }
    if (!globalThis.__fvChatSendKeys && !globalThis.__fvChatSendAsked) { globalThis.__fvChatSendAsked = true; cx.spawn(async (cx) => { bindSendKey(cx); cx.notify(); }); }
    const cg = shared("mp.chatGo");
    if (cg && cg.at !== this.cgAt) {
      this.cgAt = cg.at;
      this.pick(cg.name ?? null);
      cx.spawn(async (cx) => {
        if (shared("mp.taskPanel")) setShared("mp.taskPanel", null);
        if (isCollapsed(RIGHT)) { run("layout.resize", { id: RIGHT.id, px: RIGHT.open }); setShared(RIGHT.key, false); }
        this.input.set_value(cg.text ?? ""); this.draft = this.input.value(); this.atShut = this.draft;
        this.input.focus();
        cx.notify();
      });
    }
    // Task P30.SS1.SH1.T13 (review 1): with no project open the chat is the First Mate's at once, with no project to pick
    // ("Open a project to chat with its team" stood there). Its × goes back to the list of projects until one opens.
    // Task P30.SS1.SH1.T91: in the First Mate's own space too, where the lines went to its terminal and into no history.
    if (!this.fmTo && !this.fmLeft && (this.project ? this.firstMateHome() : !this.openingList())) {
      // Task P30.SS1.SH1.T96: with none running the conversation is open too: what is written waits for it.
      this.mateBox = false;
      const f = firstMateTalk() ?? (!demo() && terminalsKnown() ? awayFirstMate() : null);
      if (f) {
        this.fmTo = f; this.pickInput?.();
        // Kept, so that who gets the lines is the same after a restart (task P30.SS2.SH4.T7). What is kept already stands.
        if (!shared("mp.fmTalk") && !demo()) {
          const at = Date.now();
          this.ftAt = at;
          cx.timer.after(1, () => { if (!shared("mp.fmTalk") && this.fmTo === f) setShared("mp.fmTalk", { ...f, at }); });
        } try { this.draft = this.input.value(); } catch {} }
    }
    const ft = shared("mp.fmTalk");
    if (ft && ft.at !== this.ftAt) {
      // One kept from before this window started: who gets the lines, and nothing more. It opened a chat they had closed.
      const old = this.ftAt === undefined && this.madeAt && ft.at < this.madeAt;
      this.ftAt = ft.at;
      const homeWas = this.firstMateHome();
      this.fmTo = ft;
      this.termTo = null; // picked over the agent on show, which stays on offer
      this.mateBox = false;
      // Task P30.SS1.SH1.T91: the button opens the conversation again after the pill's ×, with its kept lines.
      const back = Boolean(this.fmLeft) || !homeWas;
      this.fmLeft = false;
      this.pickInput();
      this.draft = this.input.value();
      cx.spawn(async (cx) => {
        if (old) { if (back || ft.role === ORCHESTRATOR) this.reload(cx); cx.notify(); return; }
        if (back) this.reload(cx);
        if (shared("mp.taskPanel")) setShared("mp.taskPanel", null);
        // A hidden column is opened by the button (toolbar.js talkFromHeader); while it slides in, mp.chatHidden is
        // still set, and opening it again here would restart the slide from nothing.
        if (!chatHidden() && isCollapsed(RIGHT)) { run("layout.resize", { id: RIGHT.id, px: RIGHT.open }); setShared(RIGHT.key, false); }
        this.input.focus();
        cx.notify();
      });
    }
    this.followTerminal(cx);
    // "first-mate-say:<text>" (herdr-app do fleet-view.first-mate-say:…): sent as the composer sends it, with the
    // screen on show, so a check can send from any screen without keys (P1.SS2.SH1.T6).
    const fs = shared("mp.fmSay");
    if (fs && fs.at !== this.fsAt && this.fmTo) {
      this.fsAt = fs.at;
      const text = String(fs.text ?? "").trim();
      if (text) this.sendFirstMate(cx, text, true);
    }
    // "chat-say:<text>" (herdr-app do fleet-view.chat-say:…): a team line sent as the composer sends it, so a check
    // can time what the owner's own lines take to show without typing into his window (task P4.SS1.SH1.T2).
    const cs = shared("mp.chatSay");
    if (cs && cs.at !== this.csAt && p) {
      this.csAt = cs.at;
      const text = String(cs.text ?? "").trim();
      if (text) this.send(cx, text);
    }
    // "chat-attach:<path>|…", "chat-paste", "chat-send:<text>": the paperclip, Ctrl+V and Enter, without the pointer
    // (task P4.SS1.SH1.T21). Run from a timer: they notify, which a draw may not.
    const cf = shared("mp.chatFiles");
    if (cf && cf.at !== this.cfAt && (p || this.fmTo)) {
      this.cfAt = cf.at;
      cx.timer.after(1, (cx) => {
        if (cf.op === "attach") this.attachPaths(cx, String(cf.arg).split("|").map((x) => x.trim()).filter(Boolean));
        else if (cf.op === "paste") this.pasteImage(cx);
        // "chat-type:<text>": typed into the composer and kept as its draft, not sent (task P10.SS1.SH1.T234).
        else if (cf.op === "type") {
          this.input.set_value(String(cf.arg ?? ""));
          this.draft = this.input.value();
          draftsStore().set(this.draftKey(), this.draft);
          cx.notify();
        // A command any program can give never types into an agent's terminal in the owner's name: his own Enter or click does
        // (task P30.SS2.SH4.T12). A proof window, whose words are nobody's, may.
        } else if (this.termTo && !temporaryFolder(appHome())) toast("Not sent", `Only you can write to ${this.termTo.name}'s terminal: press Enter in the box.`, "error");
        else { this.input.set_value(String(cf.arg ?? "")); this.draft = this.input.value(); this.send(cx); }
      });
    }
    if (tp?.slug && this.tpProject?.slug !== tp.slug && this.tpWanted !== tp.slug) { this.tpWanted = tp.slug; this.reload(cx); }
    // Hidden column (or sliding away / in): an empty panel; the mode decides (toolbar.js setChat).
    if (chatHidden()) return div().id("mp-chat").size_full().bg(t.surface).rounded(T.r.dialog).border_1().border_color(t.border);
    this.syncFull(cx);
    if (isCollapsed(RIGHT)) return this.rail(t);
    if (tp?.slug) return taskPanel(this, t, tp);
    const full = Boolean(this.fullOn);
    const read = (el) => (full ? el.w_full().max_w(READ_W) : el);
    const list = this.visible();
    this.stayNewest(list);
    this.drawn = list;
    const at = Boolean(p) && this.atOpen();
    // Header pill for the conversation filter (agent or a pair); × shows everything again.
    const fLabel = this.pair ? `${this.pair[0]} ⇄ ${this.pair[1] === "ty" ? "you" : this.pair[1]}` : this.filter ? (this.filter === "ty" ? "you" : this.filter) : null;
    const pill = () => h_flex().id("mp-chat-filter").flex_shrink(1).min_w(0).h(22).pl(8).pr(4).gap(4).rounded(T.r.ctrl).items_center().cursor_pointer()
      .bg(`${t.accent}1f`).text_size(T.text.xs).text_color(t.accent).hover((s) => s.bg(`${t.accent}33`)).tooltip("Show everyone")
      .on_click((_e, cx) => { this.pick(null); toEnd(this); cx.notify(); })
      .when(Boolean(this.filter) && !this.pair, (el) => el.child(div().flex_none().size(T.dot).rounded_full().bg(colorFor(`agent:${this.filter}`))))
      .child(div().min_w(0).max_w(160).truncate().child(fLabel)).child(iconEl("x", t.accent, 11));
    const tab = (k, label) => v_flex().id(`mp-ct-${k}`).flex_none().cursor_pointer().on_click((_e, cx) => { this.tab = k; toEnd(this); cx.notify(); })
      .child(div().h(40).px(2).pt(13).text_size(T.text.sm).font_medium().text_color(this.tab === k ? t.foreground : t.muted).child(label))
      .child(div().h(2).rounded_full().bg(this.tab === k ? t.accent : clear));

    // The side strip stays beside the conversation, open or full width (task P10.SS1.SH1.T133).
    // Not over the First Mate conversation (task P30.SS1.SH1.T91): its lines name FleetCommand's agents, not this space's.
    const strip = Boolean(p) && !p.loose && !this.firstMateHome();
    return h_flex().id("mp-chat").relative().size_full().bg(t.surface).rounded(T.r.dialog).border_1().border_color(t.border).overflow_hidden().text_color(t.foreground)
      .on_size_change((size, cx) => { measure("chat")(size); if (Math.abs((this.w ?? 0) - size.width) > 6) { this.w = size.width; cx.notify(); } })
      // A click anywhere in the panel makes "chat" the last keyboard zone (an overlay closing gives it back).
      .on_mouse_down("left", () => { globalThis.__fvZone = "chat"; })
      // Files dropped anywhere on the chat are attached to the next message (task P4.SS1.SH1.T21).
      .on_drop((ev, cx) => this.attachPaths(cx, ev?.paths))
      .child(this.conversationBody(t, cx, { p, full, read, list, at, fLabel, pill }))
      .when(strip, (el) => el.child(this.agentStrip(t)))
      .when(this.firstMateHome() && this.hasOrchestrator(), (el) => el.child(this.mateStrip(t)));
  }
  // Earlier and newer lines, above the list (a row in it would shift the lines' places for scroll_to_item).
  pager(t) {
    const { earlier, newer, lines } = this.page;
    const go = (id, label, press) => div().id(id).cursor_pointer().text_color(t.accent).hover((s) => s.opacity(0.8))
      .on_click((_e, cx) => press(cx)).child(label);
    const newerPage = (cx) => { this.back = Math.max(0, (this.back ?? 0) - PAGE); this.first = null; this.selMsg = null; this.hoverMsg = null; toEnd(this); cx.notify(); };
    const row = h_flex().px(16).gap(12).items_center()
      .child(div().flex_1().min_w(0).truncate().child(newer ? `${newer} newer lines below` : `The newest ${lines.length} lines`))
      .when(earlier > 0, (el) => el.child(go("mp-chat-earlier", `Earlier (${earlier})`, (cx) => this.earlier(cx))))
      .when(newer > 0, (el) => el.child(go("mp-chat-newer", "Newer", newerPage)));
    // At full width it stands in the column of the lines (task P30.SS2.SH1.T12).
    return h_flex().id("mp-chat-pager").flex_none().w_full().h(26).justify_center().items_center().border_b_1().border_color(t.border).text_size(T.text.xs).text_color(t.dim)
      .child(this.fullOn ? row.w_full().max_w(READ_W) : row.w_full());
  }
  // The conversation: header, messages and composer (the side strip is beside it).
  conversationBody(t, cx, { p, full, read, list, at, fLabel, pill }) {
    this.stayAtEnd(cx);
    const note = this.noted = this.note(list);
    const to = this.termTo, heads = chatHeads({ project: p, firstMate: to ? null : this.fmTo, filter: to ? null : fLabel });
    const home = this.firstMateHome(), hint = p || this.fmTo || to ? this.teamHint(t) : null;
    const empty = list.length === 0 ? this.emptyText(note) : null;
    // Task P30.SS1.SH1.T96: a note that comes in over the lines after a start takes its room from them, and the newest (the
    // kept ones) stood below the edge. Only in the window's first minute: later the owner may be reading further up.
    const away = this.mateAway(), over = `${note ?? ""}|${away}|${list.length}`;
    if (over !== this.overLines) {
      this.overLines = over;
      if (this.madeAt && Date.now() - this.madeAt < 60000 && !this.back)
        cx.timer?.after?.(60, (cx) => { if (atListEnd(this)) toEnd(this); cx.notify(); });
    }
    // While the column slides open it is a few pixels wide: the text keeps this width and is cut at the edge, where it broke
    // after every letter (task P30.SS1.SH1.T63).
    return v_flex().id("mp-chat-body").flex_1().min_w(240).h_full()
      // One simple header: collapse, full width, "Chat", the project.
      .child(h_flex().flex_none().px(12).pt(12).pb(12).gap(8).items_center().border_b_1().border_color(t.border)
        .child(iconButton(t, "mp-chat-collapse", "chevron-right", (_e, cx) => this.collapse(cx), "Collapse panel"))
        .child(iconButton(t, "mp-chat-full", full ? "minimize" : "maximize", (_e, cx) => this.toggleFull(cx), full ? "Restore width" : "Expand to full width", { color: full ? t.accent : undefined }))
        .child(div().text_size(T.text.sm).font_semibold().child("Chat"))
        // Task P30.SS2.SH4.T5: one name per conversation. While the First Mate's is on show its pill names it; the
        // project's name and the agent's filter pill (both "First Mate" on its own page) stood beside it, and the row
        // ran over the icon after it.
        .when(heads.project, (el) => el.child(div().id("mp-chat-of").flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(t.dim).child(`· ${p.loose ? p.agents[0]?.name ?? p.name : p.name}`)))
        .when(!p && this.openingList(), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(t.dim).child(`· ${parseSpacedockSlug(this.eventsSlug)?.name ?? this.eventsSlug}`)))
        // A saved list drawn before a read worked (task P10.SS1.SH1.T176, live store D10).
        .when(Boolean(this.oldAs()), (el) => el.child(div().id("mp-chat-asof").flex_none().h(22).px(8).rounded(T.r.ctrl).items_center().flex()
          .bg(`${t.dim}1f`).text_size(T.text.xs).text_color(t.dim).tooltip("The lines this window saved last; they are replaced as soon as a read works.")
          .child(this.oldAs())))
        .when(heads.firstMate, (el) => el.child(h_flex().id("mp-chat-fm").flex_shrink_1().min_w(0).overflow_hidden().h(22).pl(8).pr(4).gap(4).rounded(T.r.ctrl).items_center().cursor_pointer()
          .bg(`${t.accent}1f`).text_size(T.text.xs).text_color(t.accent).tooltip(`Each message goes with the screen you are on: ${screenContext()} Press × to go back to the team chat.`)
          .on_click((_e, cx) => { this.leaveFirstMate(); this.reload(cx); cx.notify(); }).child(div().flex_shrink_1().min_w(0).max_w(160).truncate().child(`→ ${this.fmTo.label}`)).child(iconEl("x", t.accent, 11))))
        // The chat and the terminal, both from the conversation (P1.SS2.SH1.T6: the owner wants to reach both).
        .when(Boolean(this.fmTo) && !to, (el) => el.child(iconButton(t, "mp-chat-fm-term", "terminal", () => this.showFirstMateTerminal(), `Show ${this.fmTo.label}'s terminal`, { size: 22 })))
        // Task P30.SS1.SH1.T91: with no project and no First Mate running, the header still names the conversation.
        // With an agent's terminal on show the box is that agent's, so the First Mate is not named over it (task P30.SS2.SH4.T12).
        .when(!p && home && !this.fmTo && !to, (el) => el.child(div().id("mp-chat-home").flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(t.dim).child("· First Mate")))
        // The First Mate's conversation is no agent's box: its own pill stands alone, for two of them ran on under the strip's
        // top icon (task P30.SS1.SH1.T63).
        .when(Boolean(p) && !home && Boolean(fLabel) && !this.fmTo, (el) => el.child(pill())))
      .when(Boolean(this.picNote), (el) => el.child(h_flex().id("mp-chat-picnote").flex_none().w_full().px(16).py(6).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(T.text.xs).text_color(WARN).whitespace_normal().child(this.picNote))
        .child(iconButton(t, "mp-chat-picnote-x", "x", (_e, cx) => { this.picNote = null; cx.notify(); }, "Close this line", { size: 20 }))))
      .when(Boolean(this.page?.earlier || this.page?.newer), (el) => el.child(this.pager(t)))
      // The lines stay, and why they are not the newest is said over them (task P30.SS1.SH1.T26).
      .when(list.length > 0 && Boolean(note), (el) => el.child(h_flex().id("mp-chat-note").flex_none().w_full().justify_center().border_b_1().border_color(t.border)
        .child(read(div().w_full().px(16).py(6).text_size(T.text.xs).text_color(WARN).whitespace_normal().child(note)))))
      // Task P30.SS1.SH1.T96: said plainly, with a button that starts it.
      .when(away && !to, (el) => el.child(h_flex().id("mp-chat-away").flex_none().w_full().justify_center().border_b_1().border_color(t.border)
        .child(read(v_flex().w_full().px(16).py(8).gap(8).items_start()
          .child(div().w_full().text_size(T.text.xs).text_color(WARN).whitespace_normal().child(this.awayNote()))
          .when(!this.fmTo?.machine && this.fmTo?.role !== ORCHESTRATOR, (el) => el.child(this.startMateButton(t)))))))
      .child(scrollY("mp-chat-scroll", v_flex().id("mp-chat-list").flex_1().min_h(0).track_scroll(this.scroll).when(full, (el) => el.items_center())
        .when(Boolean(KC(this).fh), (el) => el.track_focus(KC(this).fh)).key_context("HvChatList").on_key_down((e, cx) => this.listKey(e, cx))
        // Task P30.SS1.SH1.T91: an empty chat says which conversation it is and why it is empty (emptyText).
        .when(list.length === 0 && Boolean(empty), (el) => el.child(read(div().id("mp-chat-empty").w_full().px(T.pad.card).py(T.pad.card).text_size(T.text.sm).text_color(t.dim).whitespace_normal()
          .child(empty))))
        .when(!p && !this.fmTo && !this.openingList() && !home, (el) => el.child(read(this.picker(t))))
        .children(this.lineEls(t, cx, list, read))
        .child(div().id("mp-chat-end").flex_none().w_full().h(END_MARK_PX))))
      .when(Boolean(p) || Boolean(this.fmTo) || Boolean(to), (el) => el.child(h_flex().flex_none().px(12).pb(12).pt(12).justify_center().border_t_1().border_color(t.border).child(read(v_flex().flex_1().min_w(0).gap(8))
        .when(Boolean(this.replyTo), (el) => el.child(h_flex().h(28).pl(8).pr(4).gap(8).items_center().border_l_2().border_color(t.accent)
          .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.muted).child(`Replying to ${this.replyTo.from}: ${this.replyTo.text}`))
          .child(iconButton(t, "mp-reply-x", "x", (_e, cx) => { this.replyTo = null; cx.notify(); }, "Cancel reply", { size: 20 }))))
        // Staged files, each with its ×; they go with the next message.
        .when((this.files?.length ?? 0) > 0 || Boolean(this.staging) || Boolean(this.sendingFiles), (el) => el.child(h_flex().id("mp-chat-files").w_full().flex_wrap().gap(6)
          .children((this.files ?? []).map((f, k) => this.fileChip(t, `mp-chat-file-${k}`, f, (_e, cx) => { this.files = this.files.filter((x) => x !== f); cx.notify(); })))
          .when(Boolean(this.staging) || Boolean(this.sendingFiles), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child(this.sendingFiles ? `Sending ${this.sendingFiles === 1 ? "the file" : `${this.sendingFiles} files`}…` : "Attaching…")))))
        // Who gets it, over the box, and one click to change it (task P30.SS2.SH4.T7).
        .children([this.recipients(t)].filter(Boolean))
        // Composer; "@par" opens the agent popup above it (keys: see init).
        .child(div().relative().w_full()
          .when(at, (el) => el.child(this.atPopup(t)))
          .child(h_flex().id("mp-chat-composer").h(36).pl(12).pr(4).gap(8).items_center().rounded(T.r.panel).border_1().border_color(at ? t.accent : t.input).bg(t.background)
            .key_context(at ? "MpChatAt" : "MpChat")
            .when(Boolean(globalThis.__fvChatSendKeys), (el) => el.on_action("mp_chat_send", (_e, cx) => this.send(cx)))
            .when(at, (el) => el
              .on_action("mp_at_up", (_e, cx) => this.atMove(-1, cx))
              .on_action("mp_at_down", (_e, cx) => this.atMove(1, cx))
              .on_action("mp_at_pick", (_e, cx) => this.completeAt(this.atMatches()[this.atIdx]?.name, cx))
              .on_action("mp_at_close", (_e, cx) => { this.atShut = this.draft; cx.notify(); })
              .on_key_down((e, cx) => this.atKey(e, cx)))
            .child(Input.new(this.input).flex_1().h(28).text_size(T.text.xs).text_color(t.foreground))
            .child(iconButton(t, "mp-chat-attach", "paperclip", (_e, cx) => this.pickToAttach(cx), `Attach files (or drop them here, or paste a picture); up to ${fmtSize(10 * 1024 * 1024)} each`, { size: 24 }))
            .child(h_flex().id("mp-chat-send").flex_none().size(24).rounded(T.r.ctrl).bg(t.accent).tooltip("Send (Enter)").items_center().justify_center().cursor_pointer()
              .hover((s) => s.opacity(0.9)).on_click((_e, cx) => this.send(cx))
              .child(svg(icon("send")).size(T.icon.row).text_color(t.accent_foreground)))))
        .when(Boolean(hint), (el) => el.child(hint)))));
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./chat.js";
import { registerMod } from "./modreg.js";
registerMod("chat", SELF_MOD);
