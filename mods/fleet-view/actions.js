// Entity actions: what you can do with a machine, project, agent, task, secret or loose agent.
// One list, used by the palette's drill-in (→ / Tab on a row, Raycast "Show actions" / Linear Cmd+K on an
// item) and by every list view (→ on the highlighted row opens the palette straight on this list).
// An item: { id, title, icon, sub?, go?, children?: () => Promise<frame>, danger?, on? }.
// A frame: { title, items }. Danger items ask for a second Enter (the palette shows "Press Enter again").
import { setShared, shared, run } from "herdr";
import {
  hp, toast, demo, loadProject, listProjects, loadMachines, loadSecrets, loadLocks, lockOf, liveAgent, selectProject, openVm, showCenter,
  openDashboard, startAgent, installKey, engineHas, projectSpace, TASK_EN, PRIO, leadOf, agentRemoved,
  say, openPath,
  isEngineProject, isLocalFleet, projectKind, engineRefusal, hcAddress, stopAgentTerminal, stopTree, stopTreeSaid, saidStopped, showAgentTerminal, fmRefresh,
  askFirstmateStart, reqTime, spaceTermChoices, startFirstMate, holdStatus, livePollNow, crewNow, shortAgentName,
} from "./lib.js";
import { openForm, RISKS, riskOf } from "./form.js";

const COLS = ["backlog", "todo", "doing", "review", "blocked", "done"];
const center = () => showCenter("mp-view");

// Runs an engine change (nothing in demo mode) and tells the result.
async function change(args, opts, ok) {
  if (demo()) { toast(ok ?? "Done", "Demo mode: nothing was changed.", "success"); return true; }
  const r = await hp(args, opts);
  // Say what failed instead of "Something went wrong"; a refusal (not this project kind) is info.
  if (!r.ok) { toast(r.refused ? "Not available for this project" : ok ? `Failed: ${ok}` : "That did not work", r.err || "The engine gave no reason.", r.refused ? "info" : "error"); return false; }
  if (ok) toast(ok, "", "success");
  return true;
}

// Opens the chat composer of a project; with a name: filter to that agent and prefill "@name ".
export function chatWith(slug, name) {
  if (!(shared("mp.view")?.kind === "project" && shared("mp.view")?.slug === slug)) selectProject(slug);
  center();
  setShared("mp.chatGo", { name: name ?? null, text: name ? `@${name} ` : "", at: Date.now() });
}

// The name the side list shows for an agent of a project: a running one's terminal name, short for a Commander
// (task P31.SS1.SH1.T4). What is sent to the engine or the chat keeps the project's own name.
export function sideName(p, name, crew = crewNow()) {
  const r = [...crew.running, ...crew.asleep, ...crew.ended, ...crew.away.flatMap((m) => m.rows)]
    .find((x) => x.p?.slug === p.slug && (x.name === name || (x.rows ?? [x.a]).some((a) => a?.name === name)));
  return shortAgentName(r?.name ?? r?.a?.name ?? name);
}

// A short label for a ref (breadcrumb).
export function refLabel(ref) {
  if (!ref) return "";
  if (ref.kind === "task") return `#${ref.id}`;
  return ref.label ?? ref.name ?? ref.slug ?? "";
}

export async function actionsFor(ref) {
  try {
    switch (ref?.kind) {
      case "machine": return await machineActions(ref);
      case "project": return await projectActions(ref);
      case "agent": return await agentActions(ref);
      case "task": return await taskActions(ref);
      case "secret": return await secretActions(ref);
      case "loose": return await looseActions(ref);
      case "spaceterms": return spaceTermActions(ref);
      case "nofirstmate": return noFirstMateActions();
    }
  } catch (err) { console.warn("actions:", err); }
  return { title: refLabel(ref), items: [] };
}

// ------------------------------------------------------------ no First Mate (task P8.SS1.SH1.T27)
// What the terminal button offers when no First Mate runs in FleetCommand. Starting one runs `fleetctl hq`, which opens
// or focuses the First Mate in the Herdr window, so the row is a danger row: the list asks for a second Enter first.
export function noFirstMateActions() {
  return {
    title: "No First Mate runs in FleetCommand",
    items: [{
      id: "start-first-mate", title: "Start First Mate", icon: "play", danger: true,
      sub: "runs `fleetctl hq`: opens or focuses the First Mate in the Herdr window",
      go: () => { startFirstMate().then((ok) => { if (ok) showCenter("mp-terms"); }); },
    }],
  };
}

// ------------------------------------------------------------ a space's terminals (task 163)
// What the terminal button offers when the lead agent's terminal has ended: the space's other terminals, and a new one.
export function spaceTermActions({ space, label }) {
  const rows = spaceTermChoices(space).map((x) => ({
    id: `term-${x.address}`, title: x.tabName || x.address, icon: x.agent ? "bot" : "terminal",
    sub: [x.agent ? "agent" : "terminal", x.title, x.address].filter(Boolean).join(" · "), go: x.go,
  }));
  return {
    title: `${label ?? "This space"}: terminals`,
    items: [...rows, { id: "term-new", title: "New terminal", icon: "plus", sub: `a new tab in ${label ?? "this space"}`, go: () => { run("terminal.open", { place: "tab" }); showCenter("mp-terms"); } }],
  };
}

// ------------------------------------------------------------ machine
async function machineActions({ name }) {
  const m = (await loadMachines()).find((x) => x.name === name) ?? { name };
  await loadLocks().catch(() => {});
  const locked = Boolean(lockOf(name));
  const ed = () => modOf("editor", () => import("./editor.js"));
  return {
    title: name,
    items: [
      { id: "open", title: "Open", icon: "server", go: () => { openVm(name); center(); } },
      { id: "editor", title: "Editor", icon: "file-text", go: () => ed().then((e) => e.openEditor(name)) },
      { id: "term", title: "Terminal under editor", icon: "terminal", sub: "toggle", go: () => ed().then(async (e) => { await e.openEditor(name); await e.toggleTerminal(name); }) },
      { id: "access", title: "Access", icon: "shield", go: () => { openVm(name, "access"); center(); } },
      ...(!engineHas("vm", "set") ? [] : [{ id: "edit", title: "Edit", icon: "settings", go: () => openForm("vm-edit", { machine: m.name, host: m.host, user: m.user, port: String(m.port ?? 22), desc: m.desc ?? "" }) }]),
      ...(!engineHas("vm", "trust") ? [] : [{ id: "key", title: "Install SSH key", icon: "key", go: () => installKey(name) }]),
      ...(!engineHas("lock") ? [] : [locked
        ? { id: "unlock", title: "Unlock", icon: "lock", sub: lockOf(name)?.owner ? `locked by ${lockOf(name).owner}` : "", go: async () => { await change(["unlock", name], { as: "ty" }, `Unlocked ${name}`); loadLocks().catch(() => {}); } }
        : { id: "lock", title: "Lock", icon: "lock", sub: "60 min, for everyone", go: async () => { await change(["lock", name, "Locked by the human"], { as: "ty", ttl: 60 }, `Locked ${name}`); loadLocks().catch(() => {}); } }]),
      ...(!m.here && engineHas("vm", "rm") ? [{ id: "rm", title: "Delete", icon: "x", danger: true, sub: "the server itself is untouched", go: async () => {
        if (!(await change(["vm", "rm", name], {}, `Deleted ${name}`))) return;
        openDashboard(); center();
      } }] : []),
    ],
  };
}

// ------------------------------------------------------------ project
// Firstmate projects and Herdr spaces: their menus list what works for them, plus one line saying where the rest is done.
const whyItem = (p) => ({ id: "why", title: projectKind(p).startsWith("fm-") ? "Tasks and workers are firstmate's" : "A plain Herdr space", icon: "alert",
  sub: projectKind(p).startsWith("fm-") ? "why there is no New task, Pause, Rename…" : "no tasks or team here", go: () => toast(p.name, engineRefusal(p, p.name), "info") });
const openDecisions = () => { setShared("mp.view", { kind: "decisions", at: Date.now() }); center(); };
function otherProjectActions(p) {
  const slug = p.slug, fm = projectKind(p).startsWith("fm-");
  const tab = (k, label, icon) => ({ id: `tab-${k}`, title: `Open ${label}`, icon, go: () => { selectProject(slug, k); center(); } });
  const sp = projectSpace(p);
  return {
    title: p.name,
    items: [
      tab("overview", "overview", "layout"), tab("agents", "agents", "bot"),
      ...(fm ? [tab("tasks", "tasks", "check-square"), tab("epics", "plan", "layers")] : []),
      tab("machines", "machines", "server"), tab("activity", "activity", "activity"),
      { id: "chat", title: fm ? "Message a worker" : "Message an agent", icon: "send", sub: "typed into its terminal", go: () => chatWith(slug) },
      ...(sp ? [{ id: "space", title: "Show its terminals", icon: "terminal", sub: sp.name, go: () => { run("space.select", { id: sp.id }); showCenter("mp-terms"); } }] : []),
      ...(fm ? [{ id: "decisions", title: "Decisions", icon: "check-circle", sub: "what firstmate asks you", go: openDecisions }] : []),
      whyItem(p),
    ],
  };
}
function otherAgentActions(p, a) {
  const slug = p.slug, name = a.name, live = liveAgent(p, name), fm = projectKind(p).startsWith("fm-");
  const where = live?.remote ? hcAddress(p, name, live) : "";
  const shown = sideName(p, name);
  return {
    title: shown,
    items: [
      { id: "open", title: "Open", icon: "bot", go: () => { selectProject(slug, "agents"); setShared("mp.openAgent", { slug, name, at: Date.now() }); center(); } },
      ...(live ? [
        { id: "term", title: "Show its terminal", icon: "terminal", sub: where || "in this window", go: () => { if (showAgentTerminal(p, name, live) && !live.remote) showCenter("mp-terms"); } },
        { id: "chat", title: "Message it", icon: "send", sub: `@${shown}, typed into its terminal`, go: () => chatWith(slug, name) },
        { id: "stop", title: "Stop", icon: "square", danger: true, sub: `ends its terminal${where ? ` ${where}` : ""}`, go: async () => {
          const err = await stopAgentTerminal(p, name, live);
          if (err) toast(`Could not stop ${name}`, err, "error"); else { saidStopped(p, name, fm ? "firstmate sees it as finished." : ""); fmRefresh(); }
        } },
      ] : fm ? [{ id: "start", title: "Ask firstmate to start it", icon: "play",
        sub: a.startReq?.state === "pending" ? `requested ${reqTime(a.startReq)}, waiting` : "sends a start request", go: () => askFirstmateStart(p, a, "chose Start in the agent menu") }]
        : [{ id: "start", title: "Start", icon: "play", sub: "not from here", go: () => toast(`${name} has ended`, `Open the Herdr space ${p.name} and start an agent in a new tab.`, "info") }]),
      whyItem(p),
    ],
  };
}
function otherTaskActions(p, x) {
  const slug = p.slug;
  const pr = (x.links ?? []).find((l) => l.kind === "pr" && l.url);
  return {
    title: `#${x.id} ${x.title}`,
    items: [
      { id: "open", title: "Open", icon: "check-square", go: () => { selectProject(slug, "tasks"); center(); modOf("taskpanel", () => import("./taskpanel.js")).then((m) => m.openTaskPanel(slug, x.id)); } },
      ...(pr ? [{ id: "pr", title: "Open pull request", icon: "git-merge", sub: pr.url.replace(/^https?:\/\//, ""), go: () => openPath(pr.url).catch(() => toast("Could not open the link", pr.url, "error")) }] : []),
      ...(waitsOnOwner(x, p.planItems ?? p.tasks) ? [{ id: "decide", title: "Decide", icon: "check-circle", sub: "it waits on you", go: openDecisions }] : []),
      whyItem(p),
    ],
  };
}

async function projectActions({ slug }) {
  const p = await loadProject(slug);
  if (!p) return { title: slug, items: [] };
  if (!isEngineProject(p)) return otherProjectActions(p);
  if (p.loose) return looseActions({ slug });
  const paused = p.status === "paused";
  const tab = (k, label, icon) => ({ id: `tab-${k}`, title: `Open ${label}`, icon, go: () => { selectProject(slug, k); center(); } });
  return {
    title: p.name,
    items: [
      tab("overview", "overview", "layout"), tab("agents", "agents", "bot"), tab("tasks", "tasks", "check-square"), tab("epics", "epics", "layers"), tab("machines", "machines", "server"), tab("activity", "activity", "activity"), tab("plan", "plan", "map"), tab("board", "board", "layout-dashboard"),
      { id: "task", title: "New task", icon: "plus", go: () => openForm("task-add", { project: slug }) },
      { id: "agent", title: "Add agent", icon: "bot", go: () => openForm("agent-new", { project: slug }) },
      { id: "chat", title: "Chat with team", icon: "send", go: () => chatWith(slug) },
      { id: "pause", title: paused ? "Resume project" : "Pause project", icon: paused ? "play" : "pause", go: async () => {
        if (!(await change(["project", "set"], { p: slug, status: paused ? "active" : "paused" }, paused ? `Resumed ${p.name}` : `Paused ${p.name}`)) || demo()) return;
        holdStatus(slug, paused ? "active" : "paused"); livePollNow();
        await say(slug, "all", paused ? "Project resumed. Continue your tasks." : "Project paused by the human. Finish your current step and wait for the project to resume.");
      } },
      { id: "creds", title: "Project access", icon: "key", sub: "tokens shared with it", go: () => openForm("project-secrets", { project: slug }) },
      { id: "rename", title: "Rename", icon: "pencil", sub: "and description", go: () => openForm("project-edit", { project: slug, name: p.name, desc: p.desc ?? "" }) },
      { id: "rm", title: "Delete", icon: "x", danger: true, sub: "removed from the fleet", go: async () => {
        if (!(await change(["project", "rm"], { p: slug, confirm: slug }, `Deleted ${p.name}`)) || demo()) return;
        const sp = projectSpace({ name: p.name, fleet: p.fleet });
        if (sp) run("space.close", { id: sp.id, confirmed: true });
        const rest = (await listProjects()).filter((x) => x.slug !== slug && !x.loose);
        selectProject(rest[0]?.slug ?? null, "overview", { keepSpace: true });
      } },
    ],
  };
}

// ------------------------------------------------------------ agent
async function agentActions({ slug, name }) {
  const p = await loadProject(slug);
  const a = p?.agents?.find((x) => x.name === name);
  if (!p || !a) return { title: name, items: [] };
  if (!isEngineProject(p)) return otherAgentActions(p, a);
  if (p.loose) return looseActions({ slug });
  const live = liveAgent(p, name);
  const risk = riskOf(a);
  const shown = sideName(p, name);
  return {
    title: shown,
    items: [
      { id: "open", title: "Open", icon: "bot", go: () => { selectProject(slug, "agents"); setShared("mp.openAgent", { slug, name, at: Date.now() }); center(); } },
      { id: "chat", title: "Chat with it", icon: "send", sub: `@${shown}`, go: () => chatWith(slug, name) },
      ...(engineHas("task", "assign") ? [{ id: "task", title: "Assign task", icon: "plus", go: () => openForm("task-add", { project: slug, for: name }) }] : []),
      live
        ? { id: "stop", title: "Stop", icon: "square", danger: true, go: () => modOf("supervisor", () => import("./supervisor.js")).then((m) => { m.markManualStop(slug, name); stopTreeSaid(live.address, name, p); }) }
        : { id: "start", title: "Start", icon: "play", go: () => startAgent(p, a) },
      ...(live ? [{ id: "term", title: "Jump to terminal", icon: "terminal", go: () => showAgentTerminal(p, name, live) }] : []),
      { id: "risk", title: "Risk level", icon: "shield", sub: RISKS.find((r) => r[0] === risk)?.[1] ?? risk, children: async () => ({
        title: "Risk level",
        items: RISKS.map(([val, short, full]) => ({ id: val, title: short, sub: full, on: val === risk, icon: "shield",
          go: () => { if (val !== risk) change(["agent", "set", name], { p: slug, risk: val }, `${name}: ${full}`); } })),
      }) },
      leadOf(p) === name
        ? { id: "lead", title: "Team lead", icon: "users", sub: "this agent", on: true, go: () => toast(`${name} is the team lead`, "Set another agent as lead to change it.", "info") }
        : { id: "lead", title: "Set as lead", icon: "users", sub: `now ${leadOf(p) ?? "none"}`, go: () => change(["agent", "set", name], { p: slug, lead: "on" }, `${name} is now the team lead`) },
      { id: "rm", title: "Remove", icon: "x", danger: true, go: async () => {
        // Its terminal as it is now (it may have started since the menu opened), read before the roster row goes.
        // Ended first, in the same turn as the click: this menu closes as it runs, and a command sent after the
        // fleetctl call came back was lost (the roster row went, the terminal stayed).
        const term = liveAgent(p, name) ?? live;
        if (term && !demo()) { modOf("supervisor", () => import("./supervisor.js")).then((m) => m.markManualStop(slug, name)); stopTreeSaid(term.address, name); }
        // Once fleetctl confirms it, the agent leaves every list at once, and no answer read before can bring it back.
        if (await change(["agent", "rm", name], { p: slug }, `Removed ${name}`) && !demo()) agentRemoved(p.fleet, name);
      } },
    ],
  };
}

// ------------------------------------------------------------ task
async function taskActions({ slug, id }) {
  const p = await loadProject(slug);
  const x = p?.tasks?.find((y) => String(y.id) === String(id));
  if (!p || !x) return { title: `#${id}`, items: [] };
  if (!isEngineProject(p)) return otherTaskActions(p, x);
  const tp = () => modOf("taskpanel", () => import("./taskpanel.js"));
  const w = x.worktree?.branch ? x.worktree : null;
  const liveWt = Boolean(w) && !w.pruned && Boolean(w.path);
  const canMerge = liveWt && !w.machine && !w.merged && (x.status === "review" || x.status === "done");
  return {
    title: `#${x.id} ${x.title}`,
    items: [
      { id: "open", title: "Open", icon: "check-square", go: () => { selectProject(slug, "tasks"); center(); tp().then((m) => m.openTaskPanel(slug, x.id)); } },
      { id: "status", title: "Change status", icon: "activity", sub: TASK_EN[x.status] ?? x.status, children: async () => ({
        title: "Status",
        items: COLS.map((s) => ({ id: s, title: TASK_EN[s], on: s === x.status, icon: "chevron-right",
          go: () => { if (s !== x.status) change(["task", "set", String(x.id)], { p: slug, as: "ty", status: s }, `#${x.id} → ${TASK_EN[s]}`); } })),
      }) },
      { id: "prio", title: "Priority", icon: "alert", sub: (PRIO[x.priority] ?? PRIO.normal)[0], children: async () => ({
        title: "Priority",
        items: Object.keys(PRIO).map((k) => ({ id: k, title: PRIO[k][0], on: k === (x.priority ?? "normal"), icon: "chevron-right",
          go: () => { if (k !== (x.priority ?? "normal")) change(["task", "set", String(x.id)], { p: slug, as: "ty", priority: k }, `#${x.id}: ${PRIO[k][0]} priority`); } })),
      }) },
      ...(!engineHas("task", "assign") ? [] : [{ id: "assign", title: "Reassign", icon: "users", sub: x.agent ?? "unassigned", go: () => openForm("task-assign", { project: slug, task: x.id }) }]),
      ...(w ? [{ id: "wt", title: "Open worktree", icon: "git-merge", sub: w.branch, go: () => { selectProject(slug, "tasks"); center(); tp().then((m) => m.openTaskPanel(slug, x.id, "changes")); } }] : []),
      ...(canMerge && engineHas("worktree", "merge") ? [{ id: "merge", title: "Merge", icon: "git-merge", danger: true, sub: `${w.branch} → default branch`, go: () => change(["worktree", "merge", String(x.id)], { p: slug, as: "ty" }, `Merged #${x.id}`) }] : []),
      ...(x.status === "done" && !liveWt ? [] : [{ id: "archive", title: "Archive", icon: "box", danger: true, sub: liveWt ? "remove worktree, mark done" : "mark done", go: async () => {
        if (liveWt && engineHas("worktree", "prune") && !(await change(["worktree", "prune", String(x.id)], { p: slug, as: "ty" }))) return;
        if (x.status !== "done") await change(["task", "done", String(x.id)], { p: slug, as: "ty", note: "archived" }, `Archived #${x.id}`);
      } }]),
    ],
  };
}

// ------------------------------------------------------------ secret
async function secretActions({ name }) {
  const s = (await loadSecrets()).find((x) => x.name === name);
  if (!s) return { title: name, items: [] };
  return {
    title: name,
    items: [
      { id: "edit", title: "Edit", icon: "settings", go: () => openForm("secret-add", { edit: s }) },
      { id: "share", title: "Share with", icon: "users", sub: s.projects.length ? `${s.projects.length} project${s.projects.length === 1 ? "" : "s"}` : "not shared", children: async () => {
        const fresh = (await loadSecrets()).find((x) => x.name === name) ?? s;
        // Secrets belong to this machine's fleet; only local spacedocks can share them.
        const projects = (await listProjects()).filter((p) => isLocalFleet(p?.fleet));
        return {
          title: "Share with",
          items: projects.map((p) => {
            const on = fresh.projects.includes(p.slug);
            const label = p.loose ? p.agents?.[0]?.name ?? p.name : p.name;
            return { id: p.slug, title: label, sub: p.loose ? "loose agent" : "", on, tile: { name: p.name, color: p.color },
              go: () => change(["secret", on ? "unshare" : "share", name], { p: p.slug }, on ? `${name} no longer shared with ${label}` : `${name} shared with ${label}`) };
          }),
        };
      } },
      { id: "copy", title: "Copy name", icon: "copy", go: () => modOf("clipboard", () => import("./clipboard.js")).then(async (m) => { if (await m.copyText(name)) toast("Copied", name, "success"); }) },
      { id: "rm", title: "Remove", icon: "x", danger: true, sub: "revoke everywhere", go: () => change(["secret", "rm", name], {}, `Revoked ${name}`) },
    ],
  };
}

// ------------------------------------------------------------ loose agent
async function looseActions({ slug }) {
  const p = await loadProject(slug);
  if (!p) return { title: slug, items: [] };
  const a = p.agents?.[0] ?? { name: p.name };
  const live = liveAgent(p, a.name);
  return {
    title: a.name,
    items: [
      { id: "chat", title: "Chat", icon: "send", go: () => chatWith(slug) },
      { id: "access", title: "Machine access", icon: "server", go: () => { selectProject(slug, "overview"); center(); } },
      ...(live ? [{ id: "stop", title: "Stop", icon: "square", danger: true, go: () => modOf("supervisor", () => import("./supervisor.js")).then((m) => { m.markManualStop(slug, a.name); stopTreeSaid(live.address, a.name); }) }] : []),
      { id: "creds", title: "Project access", icon: "key", sub: "tokens shared with it", go: () => openForm("project-secrets", { project: slug }) },
      { id: "rm", title: "Delete", icon: "x", danger: true, go: async () => {
        if (!(await change(["project", "rm"], { p: slug, confirm: slug }, `Deleted ${a.name}`)) || demo()) return;
        if (live) { modOf("supervisor", () => import("./supervisor.js")).then((m) => m.markManualStop(slug, a.name)); stopTreeSaid(live.address, a.name); }
        const rest = (await listProjects()).filter((x) => !x.loose);
        selectProject(rest[0]?.slug ?? null, "overview", { keepSpace: true });
      } },
    ],
  };
}

// Opens the palette straight on an entity's actions (→ on a row in any list view).
export function openActions(ref) {
  if (!ref) return;
  modOf("palette", () => import("./palette.js")).then((m) => m.openPaletteWith({ drill: ref }));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./actions.js";
import { waitsOnOwner } from "./counts.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("actions", SELF_MOD);
