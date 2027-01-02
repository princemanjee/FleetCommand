// Who works, once (task P30.SS1.SH1.T63).
//
// The owner, 25 Dec 2026: the LCARS panel named 1 agent while 8 worked, one bar said 9, another 8, and agents asleep for four
// days stood in the explorer like the others. Each place had its own list: the agents open in this window, the store's values
// (asked every five minutes), the terminals fleetctl read. Every place that names or counts agents asks this one now.
//
// Its source is the terminal core's own list, which the window holds live for this machine and every machine the core is
// connected to: the list `fleetctl agent ls` prints. An agent is a live terminal with a `fleet.class` label. The projects'
// rows only add what the core does not know: the page an agent opens, which agents sleep and since when, and the agents of a
// machine this core does not reach itself (a container behind another machine), as the live store has them.
//
// Pure functions. No imports but the module registry: they run under Bun too.

const arr = (x) => (Array.isArray(x) ? x : []);
const str = (x) => (x == null ? "" : String(x));
const low = (x) => str(x).toLowerCase();
/** A machine's name as the store's keys write it, in lower case; "" is the machine this window runs on. */
export const machKey = (m, here = []) => {
  const k = low(m).replace(/\.local$/, "").replace(/[^a-z0-9_-]/g, "_");
  return !k || k === "local" || arr(here).some((h) => h && machKey(h) === k) ? "" : k;
};
/** The machine an address names ("rog/t3" -> "rog"), or null for this one. */
export const addrMachine = (address) => { const a = str(address), i = a.indexOf("/"); return i > 0 ? a.slice(0, i) : null; };
const bare = (address) => str(address).slice(str(address).indexOf("/") + 1);

// The shells src/adapters.ts knows; Windows' own is the one whose name ends in "shell".
const SHELL = /^(?:ash|bash|cmd|csh|dash|fish|ksh|nu|pwsh|sh|tcsh|zsh|[a-z]+shell)$/;
export function promptShell(argv) {
  const [program, ...args] = arr(argv);
  if (program === undefined) return false;
  const name = low(str(program).split(/[\\/]/).at(-1)).replace(/\.exe$/, "").replace(/^-/, "");
  if (!SHELL.test(name)) return false;
  return args.some((a) => /^-noexit$/i.test(a)) || args.every((a) => /^-(?:l|i|il|li|-login|-interactive|nologo|noprofile)$/i.test(a));
}
const statusWord = (t) => str(typeof t?.status === "object" ? t.status?.state : t?.status);
/** What an agent's terminal does, in `fleetctl agent ls`'s words (src/adapters.ts agentState). "exited" and "lost" (only a shell is left in it) are no agent: noAgent. */
export function terminalState(t) {
  if (str(t?.state || "live") !== "live") return "exited";
  const word = statusWord(t);
  // Its program was lost and the core put a shell in its place (src/adapters.ts agentMissing).
  if (!word && t.labels?.["fleet.role"] !== "shell" && promptShell(t.argv) && (!t.foreground || promptShell(t.foreground.argv))) return "lost";
  if (!word) return "starting";
  return { idle: "idle", done: "idle", working: "working", blocked: "blocked", error: "error" }[word] ?? "unknown";
}
/** Whether a terminal in this state (terminalState) holds no agent any more. */
export const noAgent = (state) => state === "exited" || state === "lost";
/**
 * The one table of words for what an agent does (its twin for the command line is src/agent-words.ts, and a test holds the two
 * together). Every page and `fleetctl agent ls` say these and no others, and no word stands for two of them.
 */
export const AGENT_WORDS = { working: "working", waiting: "waiting for orders", asks: "asks a question", error: "stopped on an error", starting: "starting",
  silent: "stopped responding", finished: "finished", asleep: "asleep", ended: "ended" };
/**
 * Which of them fits: `status` is what the terminal says ("" or null: no terminal; "lost": only a shell is left in it), `task`
 * its Task's status in the plan. A terminal that works is working whatever was reported. Finished is only for an agent that
 * reported its Task done: a terminal's own "done" says no more than that its turn ended.
 */
export function agentWord(status, task = null) {
  if (!status || status === "exited") return "ended";
  if (status === "idle" || status === "done") return task === "done" || task === "review" ? "finished" : "waiting";
  if (status === "blocked") return "asks";
  return ["working", "error", "starting", "asleep"].includes(status) ? status : "silent";
}
/** The order agents stand in wherever they are listed or counted: the working ones first (task P32.SS1.SH2.T51). */
export const WORD_ORDER = ["working", "asks", "error", "starting", "waiting", "silent", "finished", "asleep", "ended"];
export const wordRank = (word) => { const i = WORD_ORDER.indexOf(word); return i < 0 ? WORD_ORDER.length : i; };
/** How many agents do what: `rows` run, each with its word ("asleep" rows among them sleep), `asleep` more sleep. */
export function countsOf(rows, asleep = 0) {
  const c = { working: 0, waiting: 0, asks: 0, error: 0, starting: 0, silent: 0, finished: 0, asleep };
  for (const r of arr(rows)) if (Object.hasOwn(c, r.word)) c[r.word]++;
  return c;
}
/** The one line every place says: "3 working · 2 waiting for orders · 10 finished · 8 asleep". The rarer words only when there are any. */
export const countsText = (c) => ["working", "waiting", "asks", "error", "starting", "silent", "finished", "asleep"]
  .filter((k) => c[k] > 0 || ["working", "waiting", "finished", "asleep"].includes(k)).map((k) => `${c[k]} ${AGENT_WORDS[k]}`).join(" · ");
/** The word in a sentence, after "its agent" or "its Commander": "is waiting for orders", "asks a question", "has ended". */
export const doesText = (word) => (["asks", "error", "silent"].includes(word) ? "" : word === "ended" || word === "finished" ? "has " : "is ") + (AGENT_WORDS[word] ?? str(word));
/** The word as a page shows it on its own: "Waiting for orders". */
export const wordText = (word) => { const s = AGENT_WORDS[word] ?? str(word); return s.slice(0, 1).toUpperCase() + s.slice(1); };
/** What a group of agents that do not run is called: the words of those in it, "Ended" or "Ended, stopped responding". */
export const groupText = (l) => wordText(["ended", "silent"].filter((w) => arr(l).some((r) => (r.word ?? "ended") === w)).map((w) => AGENT_WORDS[w]).join(", "));
/** "3 min ago", "2 h ago", "4 days ago"; "" when it is not known. */
export function ageText(at, now = Date.now()) {
  if (!at) return "";
  const m = Math.max(0, Math.floor((now - at) / 60000));
  return m < 1 ? "less than 1 min ago" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} days ago`;
}
/** What is known of an agent nobody can see now: "last seen working 3 min ago". */
export const seenText = (r, now = Date.now()) => ["last seen", r?.word === "asks" ? "asking a question" : r?.word ? AGENT_WORDS[r.word] ?? r.word : "", ageText(r?.at, now)].filter(Boolean).join(" ");
/** A live sign older than this says nothing of now. */
export const SIGN_MS = 60000;
/** Whether `fleetctl agent ls` lists this terminal as running: one started as an agent, the watcher left out. */
export const isAgentTerminal = (t) => typeof t?.labels?.["fleet.class"] === "string" && t.labels["fleet.role"] !== "watcher" && !noAgent(terminalState(t));

const taskOf = (a) => str(a?.task).replace(/@.*$/, "");
// A plan's Tasks by id, kept with the list they are in: plans of 2,500 Tasks gathered again each time an agent's state moved
// took a fifth of the 50 ms a draw has (task P30.SS1.SH1.T62). The Task itself is kept, so its status is the one it has now.
const PLANS = new WeakMap();
function planTask(tasks, id) {
  return Array.isArray(tasks) ? readyPlan(tasks).get(low(id)) ?? null : null;
}
let planBuilds = 0;
/** How many plans were gathered by id so far (test/p30-t101-draws.test.ts: a draw gathers none). */
export const planIndexWork = () => planBuilds;
/** Gathers a plan's Tasks by id, once for each list: the build of the projects does it ahead of the draws (task P30.SS1.SH1.T101). */
export function readyPlan(tasks) {
  let kept = PLANS.get(tasks);
  if (kept?.n !== tasks.length) { planBuilds++; PLANS.set(tasks, (kept = { n: tasks.length, by: new Map(tasks.map((x) => [low(x?.id), x])) })); }
  return kept.by;
}
/** Since when an agent sleeps or is stopped (ms): when the watcher put it to sleep, else its last word; null when not known. */
const sinceOf = (a) => { const ms = Date.parse(a?.asleepSince || a?.at || ""); return Number.isFinite(ms) ? ms : null; };
const isMate = (a) => Boolean(a?.firstMate) || low(a?.name) === "first-mate";
/**
 * One agent: its machine's key, its project and its name. Two projects may each have a P1.SS1.SH1.T1 on one machine; the
 * First Mate is one, whichever project lists it.
 */
export const agentKey = (m, p, name, a = null) => `${m}\0${isMate(a) || low(name) === "first-mate" ? "" : low(p?.name)}\0${low(name)}`;

/**
 * The fleet's agents, each once: { running, working, asleep, ended, away, rest }.
 *  - running: [{ key, name, p, a, rows, listed, terminal, address, machine, task, state, word }], what `agent ls` lists as running,
 *    the First Mate first and then by name (`rows`: every project's row of that agent); working: those of them that work.
 *  - asleep: [{ key, p, a, machine, since, heard, word }], the ones that sleep: `since` is when it was put to sleep, `heard` its
 *    last word. ended: the same for the ones that ended or stopped responding and are still kept: `since` is when this window
 *    saw it (null when it did not). They are in no count, not in that of the sleeping ones either.
 *  - away: [{ machine, since, rows, old }], the machines not heard from; `rows` ({ key, name, p, a, task, word, at }) are their
 *    agents that did not sleep, the ones this window saw running last among them. They are in no other list: nothing says
 *    whether they run. `old`: the machine itself may be heard from, but these agents' last live sign is over SIGN_MS old.
 *    `word` (agentWord's keys) is what each does or did.
 *  - rest: [{ p, a }], every other row a page may still show, each once: started by hand, sent out a moment ago, or over.
 *
 * o: { rows: [{ p, a }], every project's agents; terminals: the core's list, or null when it was not read; covers(machine):
 *      whether this core lists that machine's terminals itself; away: Map of machine -> since (ms or null); here: this
 *      machine's names; live(p, a): what is known of an agent the core cannot say anything of; old(p, a): { status, at } for one
 *      whose last live sign is too old to say it runs, else null; make(terminal): { p, a } for a terminal no project lists yet;
 *      seen(agentKey): when an agent's terminal was seen last (ms), or null;
 *      ran: [{ name, p, a, machine, task, word, at }], the agents that ran when their machine was last heard from }.
 */
export function crewOf({ rows = [], terminals = null, covers = () => true, away = new Map(), here = [], live = () => null, old = () => null, make = () => null, seen: seenAt = () => null, ran = [] } = {}) {
  const keys = new Map(); // a machine's key is asked for each row: worked out once per name
  const key = (m) => { if (!keys.has(m)) keys.set(m, machKey(m, here)); return keys.get(m); };
  const gone = new Set([...away.keys()].map(key));
  const machineOf = (p, a) => addrMachine(a?.term?.address ?? a?.address) ?? a?.term?.machine ?? a?.machine ?? p?.fleet ?? null;
  const at = new Map(), byTask = new Map(), byName = new Map();
  const add = (m, k, v) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
  const list = arr(rows).filter((r) => r?.a && r.a.role !== "watcher" && r.a.term?.role !== "watcher");
  for (const r of list) {
    const m = key(machineOf(r.p, r.a)), address = r.a.term?.address ?? r.a.address;
    if (address) add(at, `${m}\0${bare(address)}`, r);
    if (taskOf(r.a)) add(byTask, `${m}\0${low(r.p?.name)}\0${low(taskOf(r.a))}`, r);
    add(byName, `${m}\0${low(r.a.name)}`, r);
  }
  const statusOf = (p, id) => (id ? planTask(p?.tasks, id)?.status ?? null : null);
  const running = [], taken = new Set(), seen = new Set();
  const idOf = (address) => `${key(addrMachine(address))}\0${bare(address)}`;
  const alive = new Set(arr(terminals).filter(isAgentTerminal).map((t) => idOf(t.address)));
  // A live terminal that is not in `agent ls` (started by hand, no labels): its row neither runs for the fleet nor stopped.
  const idsOf = (l) => new Set(l.flatMap((t) => [idOf(t.address), ...(t.name ? [`${key(addrMachine(str(t.address)))}\0${low(t.name)}`] : [])]));
  const isLost = (t) => typeof t?.labels?.["fleet.class"] === "string" && terminalState(t) === "lost";
  const byHand = idsOf(arr(terminals).filter((t) => t && !isAgentTerminal(t) && !isLost(t) && str(t.state || "live") === "live"));
  const shells = idsOf(arr(terminals).filter(isLost)); // an agent whose program is gone: only a shell is left in its terminal
  const inSet = (set, m, a) => set.has(`${m}\0${low(a.name)}`) || Boolean(a.term?.address ?? a.address) && set.has(`${m}\0${bare(a.term?.address ?? a.address)}`);
  const hand = (m, a) => inSet(byHand, m, a);
  for (const t of arr(terminals)) {
    if (!isAgentTerminal(t)) continue;
    const address = str(t.address), machine = addrMachine(address), m = key(machine), id = `${m}\0${bare(address)}`;
    if (gone.has(m) || seen.has(id)) continue;
    seen.add(id);
    const task = str(t.labels["fleet.task"]), dock = low(t.labels["fleet.spacedock"]);
    // An address is used again after its agent ended, so a row at it counts only when it is of the same Task or name.
    const same = (r) => !taskOf(r.a) || !task || low(taskOf(r.a)) === low(task) || low(r.a.name) === low(t.name);
    // A Commander and its Fighters carry one Task: a row of that Task is this terminal's when it has its name, or when no
    // other terminal has it (the agent was resumed in a new terminal and the row still says the old one).
    const mineByTask = (r) => low(r.a.name) === low(t.name) || (!taken.has(r) && !alive.has(`${m}\0${bare(r.a.term?.address ?? r.a.address)}`));
    const mine = [...new Set([
      ...(at.get(id) ?? []).filter(same),
      ...(task ? (byTask.get(`${m}\0${dock}\0${low(task)}`) ?? []).filter(mineByTask) : []),
      ...(!task && t.name ? byName.get(`${m}\0${low(t.name)}`) ?? [] : []),
    ])];
    for (const r of mine) taken.add(r);
    const named = mine.filter((r) => low(r.a.name) === low(t.name));
    const best = named.find((r) => !r.p?.loose) ?? mine.find((r) => !r.p?.loose) ?? mine[0] ?? make(t);
    if (best) running.push({ key: id, name: str(t.name || best.a?.name), p: best.p, a: best.a, rows: mine.map((r) => r.a), listed: mine.length > 0, terminal: t, address, machine, task: task || taskOf(best.a), state: terminalState(t),
      word: agentWord(terminalState(t), statusOf(best.p, task || taskOf(best.a))) });
  }
  const overBy = (p, a) => { const l = p?.fm ? arr(p.tasks).filter((x) => x?.agent === a.name) : []; return l.length > 0 && l.every((x) => x.status === "done"); }; // a firstmate worker is named by its Tasks
  const asleep = [], ended = [], unheard =new Map([...gone].map((m) => [m, []]));
  const olds = new Map(); // machine -> its agents whose last live sign is too old
  const oneOf = (m, p, a) => agentKey(m, p, a?.name, a);
  const known = new Set(running.map((r) => oneOf(key(r.machine), r.p, r.a)));
  const lost = (m, name, p, a, task, more = {}) => {
    const l = unheard.get(m), one = agentKey(m, p, name, a);
    if (!l.some((x) => x.key === one)) l.push({ key: one, name: str(name), p, a, task: str(task), word: null, at: null, ...more });
  };
  // What ran on a machine when it was last heard from is known by name, whether a project lists it yet or not.
  for (const r of arr(ran)) if (gone.has(key(r.machine))) { lost(key(r.machine), r.name, r.p, r.a, r.task, { word: r.word ?? null, at: r.at ?? null }); known.add(oneOf(key(r.machine), r.p, r.a)); }
  const rest = new Map();
  for (const r of list) {
    const { p, a } = r;
    if (taken.has(r)) continue;
    const machine = machineOf(p, a), m = key(machine), one = oneOf(m, p, a);
    const other = () => { if (!rest.has(one)) rest.set(one, { p, a }); };
    // One started by hand is not in `agent ls`; the explorer keeps it in a group of its own.
    if (a.outside || (!gone.has(m) && hand(m, a))) { other(); continue; }
    if (known.has(one)) continue;
    // The core's list is whole for a machine it reaches: an agent with no terminal in it does not run, whatever is kept of it.
    const l = gone.has(m) || (terminals && covers(m === "" ? null : machine)) ? null : live(p, a);
    if (l) running.push({ key: one, name: str(a.name), p, a, rows: [a], listed: true, terminal: null, address: str(l.address), machine: m === "" ? null : machine, task: taskOf(a), state: l.starting ? "starting" : l.status === "done" ? "idle" : str(l.status),
      word: agentWord(l.starting ? "starting" : str(l.status), statusOf(p, taskOf(a))) });
    else if (a.starting || a.startReq?.state === "pending") { other(); continue; } // sent out or asked for a moment ago, no terminal yet
    else if (statusOf(p, taskOf(a)) === "done" || overBy(p, a)) { other(); continue; } // its work is over
    else if (a.asleep) asleep.push({ key: one, p, a, machine: m === "" ? null : machine, since: sinceOf(a), heard: sinceOf(a), word: "asleep" });
    else if (a.ended) { other(); continue; }
    else if (gone.has(m)) lost(m, a.name, p, a, taskOf(a));
    else {
      const was = terminals && covers(m === "" ? null : machine) ? null : old(p, a);
      if (was) {
        if (!olds.has(m)) olds.set(m, { machine: m === "" ? null : machine, since: null, old: true, rows: [] });
        const g = olds.get(m);
        g.rows.push({ key: one, name: str(a.name), p, a, task: taskOf(a), word: agentWord(str(was.status), statusOf(p, taskOf(a))), at: was.at ?? null });
        g.since = Math.max(g.since ?? 0, was.at ?? 0) || null;
      } else ended.push({ key: one, p, a, machine: m === "" ? null : machine, since: seenAt(one), heard: sinceOf(a), word: inSet(shells, m, a) ? "silent" : "ended" });
    }
    known.add(one);
  }
  for (const one of known) rest.delete(one);
  // The First Mate first, then by name, then by machine; `late`: the last heard of before all that. What a row is sorted by is
  // worked out once for each row, not in each comparison: it was half of what the crew costs (task P30.SS1.SH1.T62).
  const sort = (l, late = false) => {
    if (l.length < 2) return;
    const keys = new Map(l.map((r) => [r, { at: late ? r.since ?? r.heard ?? 0 : 0, mate: isMate(r.a) ? 0 : 1, name: str(r.name ?? r.a?.name), machine: str(r.machine) }]));
    l.sort((x, y) => {
      const a = keys.get(x), b = keys.get(y);
      return b.at - a.at || a.mate - b.mate || (a.name === b.name ? 0 : a.name.localeCompare(b.name, undefined, { numeric: true })) || a.machine.localeCompare(b.machine);
    });
  };
  for (const l of [running, ...unheard.values(), ...[...olds.values()].map((g) => g.rows)]) sort(l);
  for (const l of [asleep, ended]) sort(l, true);
  return { running, working: running.filter((r) => r.state === "working"), asleep, ended, away: [...[...away].map(([machine, since]) => ({ machine, since, rows: unheard.get(key(machine)) ?? [] })), ...olds.values()], rest: [...rest.values()] };
}

/**
 * The topology's fleets with the agents as the crew has them: one that does not run is left out, one that runs has its state
 * now, and one its fleet does not list yet is put under its spacedock. One whose last live sign is old stays, with what it was
 * last seen doing (`say`), and is not counted. The counts follow.
 */
export function topologyOfCrew(fleets, crew, here = []) {
  const olds = arr(crew?.away).filter((m) => m.old).flatMap((m) => m.rows.map((r) => ({ ...r, machine: m.machine, state: "unknown", say: seenText(r) })));
  const rest = new Map([...arr(crew?.running), ...olds].map((r) => [r.key, r]));
  const out = arr(fleets).map((f) => {
    if (!f?.reachable) return f;
    const m = machKey(f.local ? null : f.name, here);
    const take = (a) => {
      if (!a) return null;
      const named = addrMachine(a.address), id = `${named ? machKey(named, here) : m}\0${bare(a.address)}`;
      const hit = rest.get(id) ?? [...rest.values()].find((r) => machKey(r.machine, here) === m && r.task && low(r.task) === low(a.task) && low(r.a?.name) === low(a.name));
      if (!hit) return null;
      rest.delete(hit.key);
      return { ...a, state: hit.state, status: hit.state, word: hit.word, ...(hit.say ? { say: hit.say } : {}) };
    };
    const all = (l) => arr(l).map(take).filter(Boolean);
    return { ...f, ...(f.orchestrator ? { orchestrator: take(f.orchestrator) } : {}), ...(f.first_mate !== undefined ? { first_mate: take(f.first_mate) } : {}),
      spacedocks: arr(f.spacedocks).map((d) => ({ ...d, admirals: all(d.admirals), ...(d.commodores ? { commodores: all(d.commodores) } : {}), loose: all(d.loose),
        ships: arr(d.ships).map((s) => ({ ...s, captain: take(s.captain), commanders: all(s.commanders), fighters: all(s.fighters) })) })) };
  });
  for (const r of rest.values()) {
    const f = out.find((x) => x?.reachable && machKey(x.local ? null : x.name, here) === machKey(r.machine, here));
    if (!f) continue;
    const role = low(r.terminal?.labels?.["fleet.role"] ?? r.a?.role);
    const agent = { address: r.address, name: r.name, rank: isMate(r.a) ? "first-mate" : ["captain", "fighter", "admiral", "commodore"].includes(role) ? role : "commander", task: r.task, state: r.state, status: r.state, word: r.word, ...(r.say ? { say: r.say } : {}) };
    if (agent.rank === "first-mate" && !f.first_mate) { f.first_mate = agent; continue; }
    const d = f.spacedocks.find((x) => low(x.name) === low(r.p?.name));
    const ship = d?.ships.find((s) => r.task && low(r.task).startsWith(`${low(s.id)}.`));
    if (ship && agent.rank === "captain" && !ship.captain) ship.captain = agent;
    else if (ship) ship[agent.rank === "fighter" ? "fighters" : "commanders"].push(agent);
    else if (d && (agent.rank === "admiral" || agent.rank === "commodore")) (d[`${agent.rank}s`] ??= []).push(agent);
    else if (d) d.loose.push(agent);
    else f.spacedocks.push({ name: (!r.p?.loose && r.p?.name) || "No spacedock", path: "", exists: true, admirals: [], ships: [], loose: [agent] });
  }
  for (const f of out) {
    if (!f?.reachable) continue;
    const c = { captains: 0, commanders: 0, fighters: 0 };
    for (const d of f.spacedocks) {
      const n = (l) => l.filter((a) => a && !a.say).length;
      for (const a of d.loose) if (!a.say && c[`${a.rank}s`] !== undefined) c[`${a.rank}s`]++;
      for (const s of d.ships) { c.captains += n([s.captain]); c.commanders += n(s.commanders); c.fighters += n(s.fighters); }
    }
    f.counts = { ...f.counts, ...c };
  }
  return out;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./crew.js";
import { registerMod } from "./modreg.js";
registerMod("crew", SELF_MOD);
