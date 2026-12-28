// The tasks page's data (tickets 17-19), with no gpui or herdr import so it loads in tests on every platform.
// Everything here is a pure function of what `fleetctl` prints as JSON: `spacedock ls --json` (the registered
// repos), `task list --json --root <repo>` (each repo's tasks) and `agent ls --json` (the running agents). The page (tasksview.js) only draws it and
// keeps nothing of its own beyond the last answer. When fleetctl cannot be read, the answer is a plain sentence
// that names the cause, never an empty list; a repo whose plan was never started is "No plan yet", not a failure.

import { onePlanCopies } from "./planmodel.js";
import { token } from "./livestore-read.js";
import { heldBelow, taskWaits, waitsOnOwner } from "./counts.js";
import { holderName } from "./decisionspec.js";
import { AGENT_WORDS, agentWord, doesText, seenText } from "./crew.js";

const arr = (x) => (Array.isArray(x) ? x : []);

/**
 * How a task's proof went, in one plain line (task P29.SS2.SH1.T1), or null when it has none: { good, text }. `good` is
 * true when it held, false when it was refused or passed over, null when it was made and not run again yet.
 */
export function proofWords(proof) {
  if (!proof?.state) return null;
  const on = proof.commit ? ` on commit ${String(proof.commit).slice(0, 7)}` : "";
  const why = proof.why ? `: ${proof.why}` : "";
  const kind = proof.of === "refactor" ? " It is a refactor's proof: the tests pass before and after the change."
    : proof.of === "text" ? " It is a proof of text: the words are in the documents." : "";
  if (proof.state === "held") return { good: true, text: `Proof held${on}: its commands were run again and ended the same.${kind}` };
  if (proof.state === "made") return { good: null, text: `Proof made${on}. It has not been run again yet.${kind}` };
  if (proof.state === "refused") return { good: false, text: `Proof refused${on}${why}` };
  return { good: false, text: `Accepted without a proof that held${on}${why}` };
}

/** A reason's first part, for a row: "the galley parts are late; they come on Friday" is cut at the semicolon, never in a word. */
const firstPart = (s) => String(s ?? "").trim().split(/[;.](?:\s|$)/)[0].trim();
/**
 * A task's state in the owner's words, from its plan record. One in progress is only started: `taskNow` says whether anyone works
 * on it. `items`: its plan, to say what a waiting one waits for. "waiting on you" is said by counts.js waitsOnOwner alone: every
 * blocked Task said it, so the pages gave three numbers for one plan (task P30.SS2.SH4.T6).
 */
export function taskState(item, items = null) {
  const status = item?.status;
  if (status === "done") return "done";
  if (item?.accepted) return "accepted";
  if (item?.hold && item.hold.state !== "answered" && heldBelow(item)) return `waiting on ${holderName(item.hold)}`;
  if (waitsOnOwner(item, items)) return item.blocked_reason && !item.hold ? `waiting on you: ${firstPart(item.blocked_reason)}` : "waiting on you";
  switch (status) {
    case "backlog":
    case "todo":
      return waitText(taskWaits(item, items));
    case "doing":
      return STARTED;
    case "blocked":
      return item.blocked_reason ? `blocked: ${firstPart(item.blocked_reason)}` : "blocked, no reason given";
    case "review":
      return "in review"; // the First Mate's to look at; only one with a proof reaches the owner (task P29.SS2.SH1.T1)
    default:
      return String(status ?? "unknown");
  }
}
function waitText(w) {
  if (w?.question) return w.holder ? `waiting for the answer of ${holderName(w.holder)}` : `waiting for the answer to ${w.question}`;
  if (w?.after) return `waiting for ${w.after[0]}${w.after.length > 1 ? ` and ${w.after.length - 1} more` : ""}`;
  return "waiting to start";
}
const STARTED = "started, no agent";
/**
 * The state of a task row at this draw (task P30.SS1.SH1.T63: every Task in progress said "working", with no agent on it).
 * `agents`: the running agents' rows; `off`: the ones that do not run or cannot be seen (crewOffRows), each with what is known
 * of it (`say`). A Task in progress is "working" while an agent of it works, else it says what it waits for.
 */
export function taskNow(row, agents, off = []) {
  if (row?.state !== STARTED) return row?.state;
  const on = taskAgent(row, agents);
  if (on) return on.state === AGENT_WORDS.working ? on.state : `started, its agent ${doesText(Object.keys(AGENT_WORDS).find((k) => AGENT_WORDS[k] === on.state) ?? on.state)}`;
  if (row.refused != null) return `proof refused${row.refused ? `: ${row.refused}` : ""}`;
  const was = taskAgent(row, off);
  return was?.say ? `started, ${was.say}` : STARTED;
}

/**
 * One row for each task of each repo, in the order fleetctl lists them: { key, repo, id, title, state }, and `refused`: why its
 * proof was refused, for one still in progress.
 */
export function taskRows(repos) {
  const rows = [];
  for (const r of arr(repos))
    for (const t of arr(r.tasks)) {
      const proof = t.status === "doing" ? r.proofs?.[t.id] : null;
      rows.push({ key: `${repoKey(r)}:${t.id}`, repo: repoKey(r), id: String(t.id), title: String(t.title ?? ""), state: taskState(t, r.tasks),
        ...(proof?.state === "refused" ? { refused: firstPart(proof.why) } : {}) });
    }
  return rows;
}

/** A repo's key on the page: its name, with its machine for another machine's repo ("FleetCommand on prince-desktop"). */
export const repoKey = (r) => (r?.label != null ? String(r.label) : r?.machine ? `${r.name} on ${r.machine}` : String(r?.name ?? ""));

/**
 * Each project once, whichever machine holds it (task P10.SS1.SH1.T92). The page listed every machine's copy as a repo
 * of its own ("FleetCommand", "FleetCommand on macstudios-mac-studio", one per test container), in each machine's own
 * order, so the PC and the Mac showed different pages. Now a project is the copy on its plan home (planmodel
 * onePlanCopies, the plans page's rule), named plainly, in name order; `holder` is the machine whose copy it is (null
 * for this one), `machines` every real machine holding it. A project only test containers hold is left out, as on the
 * plans page. The agent rows that named a dropped copy name the kept one. `page`: loadPage's answer.
 */
export function oneRepoPerProject(page, { choices = [], home = null } = {}) {
  const repos = arr(page?.repos);
  const sds = repos.map((r, i) => ({ i, name: String(r.spacedock ?? r.name ?? ""), fleet: r.machine ? String(r.machine) : "local", remote: String(r.remote ?? ""), path: r.path, missing: Boolean(r.missing) }));
  const alias = new Map();
  const kept = [];
  for (const one of onePlanCopies(sds, { choices, home })) {
    const r = repos[one.sd.i];
    const out = { ...r, machine: null, holder: r.machine ?? null, machines: one.machines, label: String(r.name ?? "") };
    for (const c of one.copies) alias.set(repoKey(repos[c.i]), repoKey(out));
    kept.push(out);
  }
  // A test container's clone has a remote of its own (`/srv/fleetcommand`), so it is no copy of any project: an agent
  // working there is shown under the project of the same name.
  for (const r of repos) {
    const k = repoKey(r);
    if (alias.has(k)) continue;
    const same = kept.find((x) => String(x.spacedock ?? x.name) === String(r.spacedock ?? r.name));
    if (same) alias.set(k, repoKey(same));
  }
  kept.sort((a, b) => a.label.localeCompare(b.label));
  const agents = arr(page?.agents).map((a) => (a?.repo != null && alias.has(a.repo) ? { ...a, repo: alias.get(a.repo) } : a));
  return { ...page, repos: kept, agents };
}

/** The machine an agent runs on, from its address ("prince-desktop/t6w"); null for this computer. */
export const machineOf = (address) => {
  const a = String(address ?? "");
  const i = a.lastIndexOf("/");
  return i > 0 ? a.slice(0, i) : null;
};

/** An agent's state in the one table of words (crew.js), from `fleetctl agent ls --json`'s `state` and its Task's status. */
export const agentState = (state, task = null) => AGENT_WORDS[agentWord(state, task)];

/** The terminal name `fleetctl dispatch` gives a task's agent (src/dispatch.ts terminalNameOf). */
export const terminalNameOf = (task) =>
  `cmd-${task}`.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 32);

/** Where a path lies under a folder (either slash, any case on Windows paths). */
const under = (path, folder) => {
  const n = (x) => String(x ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  const a = n(path), f = n(folder);
  if (!a || !f) return false;
  const win = /^[a-z]:\//i.test(f);
  const [x, y] = win ? [a.toLowerCase(), f.toLowerCase()] : [a, f];
  return x === y || x.startsWith(`${y}/`);
};

/**
 * One row for each running agent (an ended one is left out), in the order fleetctl lists them:
 * { key, address, name, repo, task, title, state }. The task is the one fleetctl names on the row, else the
 * one whose dispatch gives the terminal its name; an agent on no task has task null.
 * Two repos can hold the same task id (GambitFighters and PRMLLMLibrary both have P1.SS1.SH1.T1), so a task is
 * the pair of its repo and its id (task P2.SS1.SH1.T74): the agent's repo is its spacedock (fleetctl's
 * `spacedock`, from the fleet.spacedock label), else the repo its folder is in. Only when neither names a repo
 * does the id alone pick one, and then only when one repo has that id; never another repo's task.
 */
export function agentRows(agents, repos) {
  const rows = [];
  for (const a of arr(agents)) {
    if (!a || a.state === "exited") continue;
    const address = String(a.address ?? "");
    const machine = machineOf(address);
    // Both machines keep a copy of the same plan, so a repo is looked up on the agent's own machine first
    // (the PC's P8 Commanders had no title on the Mac: only the Mac's repos were read; task P1.SS2.SH1.T13).
    const onMachine = arr(repos).filter((r) => (r.machine ?? null) === machine);
    const pool = onMachine.length ? onMachine : arr(repos);
    const dock = a.spacedock != null ? String(a.spacedock) : null;
    let own = dock != null ? pool.filter((r) => String(r.spacedock ?? r.name) === dock) : [];
    if (own.length > 1 && a.cwd) own = own.filter((r) => under(a.cwd, r.path)).concat(own.filter((r) => !under(a.cwd, r.path)));
    if (!own.length && a.cwd) own = pool.filter((r) => under(a.cwd, r.path));
    const named = dock != null || own.length > 0;
    const same = (t) => (a.task != null ? String(t.id) === String(a.task) : terminalNameOf(t.id) === a.name);
    let repo = own[0] ?? null;
    let hit = repo ? arr(repo.tasks).find(same) ?? null : null;
    if (!named) {
      // No repo named: the id alone, and only when exactly one repo (on its machine first) has it.
      for (const set of [pool, arr(repos)]) {
        const has = set.filter((r) => arr(r.tasks).some(same));
        if (has.length === 1) { repo = has[0]; hit = arr(repo.tasks).find(same); break; }
        if (has.length > 1) break;
      }
    }
    rows.push({
      key: address,
      address,
      machine,
      class: a.class ?? null,
      model: a.model ?? null,
      route: a.route ?? null,
      name: String(a.name ?? address),
      repo: repo && (hit || named) ? repoKey(repo) : null,
      task: hit ? String(hit.id) : a.task != null ? String(a.task) : null,
      title: hit ? String(hit.title ?? "") : "",
      state: a.word ? AGENT_WORDS[a.word] : agentState(a.state, hit?.status ?? a.task_status),
      ...(a.say ? { say: a.say } : {}),
    });
  }
  return rows;
}

/**
 * The running agent of one task row ({ repo, id }): the one whose repo and task are both the row's, else null.
 * A task id another repo shares never opens that repo's terminal (task P2.SS1.SH1.T74).
 */
const BY_TASK = new WeakMap();
const taskOf = (repo, task) => `${repo}\u0000${task}`;
// The rows of a list by their Task: every started Task looked through all agents there ever were (task P30.SS1.SH1.T98).
function byTask(agents) {
  let x = BY_TASK.get(agents);
  if (x && x.n === agents.length) return x.m;
  x = { n: agents.length, m: new Map() };
  for (const a of agents) {
    if (!a || a.task == null) continue;
    const k = taskOf(a.repo, a.task), l = x.m.get(k);
    if (l) l.push(a); else x.m.set(k, [a]);
  }
  BY_TASK.set(agents, x);
  return x.m;
}
export function taskAgent(row, agents) {
  if (!row || !Array.isArray(agents)) return null;
  const on = byTask(agents).get(taskOf(row.repo, row.id)) ?? [];
  // A Commander and its Fighters share a Task: the one that works stands for them.
  return on.find((a) => a.state === AGENT_WORDS.working) ?? on[0] ?? null;
}

const stripBom = (s) => String(s ?? "").replace(/^﻿/, "");

// fleetctl's own message from a failed call: its `{"error":{"message"}}` line, else its stderr without the
// leading `fleetctl <command>:`.
function failureText(r) {
  const lines = `${stripBom(r?.stderr)}\n${stripBom(r?.stdout)}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const j = JSON.parse(lines[i]);
      if (j && typeof j === "object" && j.error) return String(j.error.message ?? j.error.kind ?? j.error);
    } catch {}
  }
  const plain = stripBom(r?.stderr).split(/\r?\n/).map((l) => l.replace(/^fleetctl(?:\s+[a-z0-9-]+)*:\s*/i, "").trim()).filter(Boolean).join(" ");
  return plain || `it stopped with exit code ${r?.code ?? "unknown"}`;
}
// fleetctl's answer for a repository whose plan was never started (src/plan-store.ts NO_PLAN): not a failure.
const NO_PLAN = /no plan in this repository yet/i;
const isTimeout = (reason) => /took longer than|timed out|time ?limit|timeout/i.test(reason);

/**
 * Runs one fleetctl read and parses its JSON list: { ok: true, json } or { ok: false, message }, the message a
 * plain sentence that names the cause. `run(args)` resolves to { code, stdout, stderr } and rejects when
 * fleetctl cannot be started; `bin` is the fleetctl the page runs, named in the message.
 */
export async function readJson(run, args, { bin = "fleetctl" } = {}) {
  const command = `fleetctl ${args.filter((a) => !String(a).startsWith("--")).slice(0, 2).join(" ")}`;
  let r;
  try {
    r = await run(args);
  } catch (e) {
    const reason = String(e?.message ?? e).trim() || "it could not be started";
    if (isTimeout(reason)) return { ok: false, message: `fleetctl did not answer in time (${bin}): ${reason}. The page tries again in a few seconds.` };
    return { ok: false, message: `Cannot find fleetctl (${bin}): ${reason}. Put fleetctl back on your PATH, or run fleetctl install ui again; the page tries again every few seconds.` };
  }
  if (r?.code !== 0) {
    const reason = failureText(r);
    return { ok: false, message: `${command} failed: ${reason}`, noPlan: NO_PLAN.test(reason) };
  }
  let json;
  try {
    json = JSON.parse(stripBom(r.stdout));
  } catch {
    json = undefined;
  }
  if (!Array.isArray(json)) return { ok: false, message: `${command} gave an answer the page cannot read` };
  return { ok: true, json };
}

/**
 * Reads everything the page shows. Resolves to { error, repos: [{ name, path, tasks?, error? }], agents,
 * agentsError }: `error` is a plain sentence when the registered repos cannot be read, and then there is nothing
 * else to show; `agentsError` is one when `fleetctl agent ls` cannot be read, and then there are no agent rows.
 */
export async function loadPage(run, { bin = "fleetctl", others = null } = {}) {
  const docks = await readJson(run, ["spacedock", "ls", "--json"], { bin });
  if (!docks.ok) return { error: docks.message, repos: [], agents: [], agentsError: null };
  const repos = [];
  for (const d of docks.json) {
    const name = String(d?.name ?? d?.path ?? "");
    const t = await readJson(run, ["task", "list", "--json", "--root", String(d?.path ?? "")], { bin });
    // A spacedock with no plan yet has no tasks and says so (B16); `error` is kept for a read that really failed.
    // The remote makes copies on two machines one project (task P10.SS1.SH1.T92, oneRepoPerProject).
    const remote = d?.remote ? { remote: String(d.remote) } : {};
    repos.push(t.ok ? { name, path: d.path, ...remote, tasks: t.json }
      : t.noPlan ? { name, path: d.path, ...remote, noPlan: true, tasks: [] }
      : { name, path: d.path, ...remote, error: t.message });
  }
  // The other machines' repos (the PC's, seen from the Mac): `others()` resolves to [{ name, machine, path,
  // tasks?, error? }]. Their tasks come from the screens' shared spacedock snapshots (lib.js store, the one
  // source of fleet data), not from a `--fleet <machine> task list` of their own.
  if (others) {
    let more = [];
    try { more = arr(await others()); } catch { more = []; }
    for (const r of more) if (r && r.name) repos.push({ ...r, tasks: r.error ? undefined : arr(r.tasks).filter((t) => t && (t.level == null || t.level === "task")) });
  }
  const ag = await readJson(run, ["agent", "ls", "--json"], { bin });
  return { error: null, repos, agents: ag.ok ? agentRows(ag.json, repos) : [], agentsError: ag.ok ? null : ag.message };
}

/**
 * The page's answer from the live values (task P26.SS4.SH1.T2): `projects` is lib.js liveProjectsNow() (every machine's
 * copy of every spacedock, with its plan items and agents). Same shape as loadPage's, built from memory with no program:
 * this machine's copies as plain repos, another machine's as repos with that `machine`, and a running agent for each
 * agent the watcher holds a live status for (agentRows reads the rest from the repos).
 */
/**
 * Task P30.SS1.SH1.T13 (the owner's order of 23 Dec 12:16): only the project in view has its tasks loaded. `inView` (its
 * name; null when none is) marks every other project `away`: one line that opens it, never "No plan yet" or "No tasks",
 * which would be a guess about data nobody read. Without `inView` every project's tasks are taken as here.
 */
/** The crew's running agents as `fleetctl agent ls --json` rows, another machine's with that machine before its address. */
const crewAgents = (crew) => arr(crew?.running).map((r) => {
  const address = String(r.address || r.name);
  return { address: !r.machine || address.includes("/") ? address : `${r.machine}/${address}`, name: r.name ?? r.a?.name, state: r.state ?? r.word ?? "unknown", word: r.word ?? null, ...(r.say ? { say: r.say } : {}),
    spacedock: r.p?.loose ? null : r.p?.name ?? null, task: r.task || null, class: r.terminal?.labels?.["fleet.class"] ?? r.a?.class ?? null, cwd: r.p?.path };
});
/** The page's agent rows from the crew alone, over the repos already read: asked at each draw, so no slow read holds them up. */
export const crewRows = (crew, repos) => agentRows(crewAgents(crew), repos);
/** The agents that sleep, ended or cannot be seen, as rows a Task finds its own among, each with what is known of it (`say`). */
export const crewOffRows = (crew, repos) => agentRows(crewAgents({ running: [
  ...arr(crew?.away).flatMap((m) => m.rows.map((r) => ({ ...r, machine: m.machine, say: `its agent was ${r.word || r.at ? seenText(r) : "not heard from"}` }))),
  ...[...arr(crew?.asleep), ...arr(crew?.ended).filter((r) => r.word === "silent")].map((r) => ({ ...r, say: `its agent ${doesText(r.word)}` })),
] }), repos);
/**
 * Task P30.SS1.SH1.T63: `crew` (lib.js crewNow()) names the agents that run, as every other place does: its running ones are the
 * page's, an agent no project lists yet among them, and none of a machine not heard from, whose last word may still be "working".
 * `holds` (lib.js planHolds): how much of a plan its rows are, kept on the repo when that is not all (task P30.SS1.SH1.T60).
 */
export function livePage(projects, { isLocal = (f) => f === "local", inView, crew = null, holds = () => "all", old = () => "" } = {}) {
  const here = inView === undefined ? null : token(inView);
  const repos = [];
  const agents = crewAgents(crew);
  for (const p of arr(projects)) {
    if (!p || p.loose) continue;
    const local = isLocal(p.fleet);
    const items = arr(p.planItems).filter((t) => t && (t.level == null || t.level === "task"));
    const base = {
      name: String(p.label ?? p.name ?? p.path ?? ""), spacedock: String(p.name ?? ""), path: p.path, remote: p.remote ? String(p.remote) : "",
      ...(p.proofs ? { proofs: p.proofs } : {}),
      ...(local ? {} : { machine: String(p.fleet), missing: Boolean(p.missing) }),
    };
    if (here !== null && token(p.name) !== here) repos.push({ ...base, away: true, slug: p.slug, tasks: [] });
    else {
      const has = holds(p);
      repos.push(!items.length && !p.planAt ? { ...base, noPlan: true, tasks: [] } : { ...base, ...(has === "all" ? {} : { holds: has }), ...(old(p) ? { old: old(p) } : {}), tasks: items });
    }
    if (crew) continue;
    for (const a of arr(p.agents)) {
      if (!a || !a.liveStatus || a.gone) continue;
      const address = String(a.address ?? a.name ?? "");
      agents.push({
        address: local || address.includes("/") ? address : `${p.fleet}/${address}`,
        name: a.name, state: a.liveStatus, spacedock: p.name, task: a.task || null, class: a.class ?? null, cwd: p.path,
      });
    }
  }
  return { error: null, repos, agents: agentRows(agents, repos), agentsError: null };
}

/** Starts a repo's plan (`fleetctl plan init --root <path>`), the way out of "No plan yet":
 * { ok: true } or { ok: false, message } with fleetctl's own words. */
export async function startPlan(run, path) {
  let r;
  try {
    r = await run(["plan", "init", "--root", String(path ?? "")]);
  } catch (e) {
    return { ok: false, message: `fleetctl plan init could not be started: ${String(e?.message ?? e).trim()}` };
  }
  return r?.code === 0 ? { ok: true } : { ok: false, message: `fleetctl plan init failed: ${failureText(r)}` };
}

/** Finished tasks (done or accepted) fold into one line per repo; the rest show as rows. A repo's open work
 * read under dozens of done rows, and the other machine's repos sat below the page's end (task P1.SS2.SH1.T13). */
export const isFinished = (state) => state === "done" || state === "accepted";
export function splitFinished(rows) {
  const open = [], finished = [];
  for (const x of arr(rows)) (isFinished(x.state) ? finished : open).push(x);
  return { open, finished };
}

/**
 * The page's answer in demo mode (bug B13), built from the in-memory demo project alone, so the page runs no
 * fleetctl and shows none of the real fleet. `project` is the demo project ({ name, dir, tasks, agents }),
 * `live` its agents' states by name (demo.js DEMO_LIVE). Epics are left out, as `fleetctl task list` lists
 * tasks only. Each agent's task is the first open one assigned to it.
 */
export function demoPage(project, live = {}) {
  const tasks = arr(project?.tasks).filter((t) => t && t.kind !== "epic");
  const repos = [{ name: String(project?.name ?? "demo"), path: String(project?.dir ?? ""), tasks }];
  const open = (t) => t.status !== "done";
  const agents = arr(project?.agents).filter(Boolean).map((a) => {
    const mine = tasks.filter((t) => t.agent === a.name && open(t));
    const t = mine.find((x) => x.status === "doing") ?? mine[0];
    return { address: `demo:${a.name}`, name: a.name, state: live[a.name] ?? "idle", ...(t ? { task: t.id } : {}) };
  });
  return { error: null, repos, agents: agentRows(agents, repos), agentsError: null };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./tasksmodel.js";
import { registerMod } from "./modreg.js";
registerMod("tasksmodel", SELF_MOD);
