// Dialogs. fleetctl does all writes (routed to the fleet that owns the chosen spacedock);
// passwords and tokens go straight to the OS secret store and never stay in app state.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, TextareaState, Textarea, Popover } from "gpui-base";
import { props, theme, openOverlay, closeOverlay, notify, setShared, shared, readTextFile } from "herdr";
import { TEAMS, COMMON_PROMPT, loadCustomTeams, changeCustomTeams } from "./teams.js";
import { IMPORT_PH, IMPORT_EXAMPLE, parseMachines, pickFile, slugify } from "./vmimport.js";
import { copyText } from "./clipboard.js";
import { SecretWizard } from "./secretwizard.js";
import { answerWithValue } from "./secretrequests.js";
import { newAssimilationFields } from "./assimilationbox.js";
import { newAssimilationArgs } from "./assimilationmodel.js";
import { fixtureOn as assimFixtureOn, openAssimilations, loadAssimilations } from "./assimilationsview.js";
import { SEVERITIES as BUG_SEVERITIES, reportCall, reportProblem, bugsChanged, openBugs } from "./bugsview.js";
import { kbd } from "./ide.js";
import { decisionFormSpec, filledDecision } from "./decisionspec.js";
import { selectable, refLinks } from "./selectable.js";
import {
  fleetctl, ENGINES, engineOf, ENGINE_CHOICES, scrollY, MOD, demo, hostOs, rememberFocus, leadOf, OK, WARN, BAD, hp, hpCmd, installKey, looseSlug, loadSecrets, selectProject, openVm, loadProject, loadMachines, listProjects, listFleets, fleetctlFor, isLocalFleet, groupSpacedocksByFleet, clearSpacedockCache, samePath, renameSelection, spacedockSlug, startAgent, showCenter, button, toast, iconEl, clear, tile, grid,
  say, isHerdrSlug, isEngineProject, engineRefusal, setLocalAttach, engineHas, formAvailable, sayArgv, freeTask, pause } from "./lib.js";
import { keepInput, sentOk, sentFailed, sentSuperseded, inputState } from "./ownerkeep.js";
import { bindDraft, clearDraft } from "./drafts.js";
// Forms in files of their own (declareForm below).
import "./projectnewform.js";
import "./projectregisterform.js";
import "./projectderegform.js";

// A box for a sentence or more (Role and Done means of an agent): it wraps, and grows with its text from two rows to eight.
// `prev` is the box the page already holds; a one-line box kept from before an upgrade is replaced, with its text.
export function longBoxState(prev, placeholder) {
  if (typeof prev?.set_auto_grow === "function") return prev;
  let value = "";
  try { value = String(prev?.value() ?? ""); } catch {}
  const st = TextareaState.new({ placeholder, value, rows: 2 });
  try { st.set_soft_wrap(true); st.set_auto_grow(2, 8); } catch {}
  return st;
}
// The box keeps the keyboard on a press; workspace.js mp-view steals it on every press that reaches it (task P31.SS1.SH1.T29).
export const longBox = (t, st) => h_flex().w_full().min_w(0).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
  .child(Textarea.new(st).w_full().min_w(0).px(T.sp.md).py(T.sp.sm).rounded(T.r.ctrl).border_1().border_color(t.border)
    .bg(t.background).text_size(T.text.sm).text_color(t.foreground));

// Task P10.SS1.SH1.T234: a dialog that takes the owner's words keeps them in the owner-input backup before it does
// anything else. Never a value meant for the secret store or a password (those dialogs, and every masked field, are
// left out). A decision's answer and a message are sent again until they land; the other dialogs' words are kept.
const NOT_WORDS = new Set(["secret-answer", "vm-password", "vm-sudo", "project-secrets", "vm-import"]);
const WORD_TYPES = new Set([undefined, "text", "textarea"]);
// Refusals of what was typed (nothing went anywhere): the dialog stays open with them, they are not sent again.
/** How long the dialog of an answer stays open while fleetctl writes the answer down. */
export const ANSWER_DIALOG_MS = 500;
const TYPED_WRONG = /^(Choose an option|Write your decision|Required:|Decision id is missing)/;

const ENGINE_FORMS = new Set(["project-edit", "project-secrets", "task-add", "task-assign", "agent-new", "message", "source-add", "source-edit"]);
const FORM_EN = { "project-edit": "Rename", "project-secrets": "Project access", "task-add": "New task", "task-assign": "Reassign", "agent-new": "Add agent", message: "Message", "source-add": "Add source", "source-edit": "Edit source" };
export function formRefusal(kind, extra = {}) {
  if (!ENGINE_FORMS.has(kind) || !extra?.project || extra.tour || isEngineProject(extra.project)) return null;
  return engineRefusal(extra.project);
}

export function toFleetRisk(risk) {
  if (risk === "low" || risk === "careful") return "low";
  if (risk === "high" || risk === "autonomous") return "high";
  return "medium";
}

export function toShipClass(app) {
  if (app === "codex") return "codex";
  if (app === "claude" || !app) return "claude-code";
  return String(app);
}

function parseAddedId(out) {
  const line = String(out ?? "").trim().split(/\r?\n/).pop()?.trim() ?? "";
  return line.replace(/^added\s+/i, "").trim();
}

// Ensure the spacedock's plan store has a Ship (sprint) that can own a new task.
// With `epic` (New Task in Epic) only a Ship under that Planet is used, and one is made there when it has none.
export async function ensurePlanSprint(sd, preferredParent = "", epic = null) {
  if (!sd?.path) return { ok: false, err: "Choose a spacedock with a repository path first." };
  const chosen = String(preferredParent ?? "").trim();
  if (chosen) return { ok: true, id: chosen };
  const fleet = sd.fleet;
  let items = Array.isArray(sd.planItems) && sd.planItems.length ? sd.planItems : null;
  if (!items) {
    const ls = await fleetctlFor(fleet, ["plan", "list"], { json: true, root: sd.path }, 20000);
    if (ls.ok && Array.isArray(ls.json)) items = ls.json;
  }
  if (items) {
    const byId = new Map(items.map((x) => [String(x.id), x]));
    const under = (x) => { for (let y = x, n = 0; y && n < 16; y = byId.get(String(y.parent)), n++) if (String(y.id) === String(epic)) return true; return false; };
    const sprints = items.filter((x) => x.level === "sprint" && (epic == null || under(x)));
    const open = sprints.find((x) => x.status !== "done") ?? sprints[sprints.length - 1];
    if (open?.id) return { ok: true, id: String(open.id) };
  } else {
    const init = await fleetctlFor(fleet, ["plan", "init"], { root: sd.path }, 20000);
    if (!init.ok) return { ok: false, err: init.err || "Could not initialize plan." };
    items = [];
  }
  let epicId = epic ?? items.find((x) => x.level === "epic")?.id ?? null;
  if (!epicId) {
    const e = await fleetctlFor(fleet, ["plan", "add"], { level: "epic", title: sd.name || "Project", root: sd.path }, 20000);
    if (!e.ok) return { ok: false, err: e.err || `Could not create the ${DEFAULT_LABELS.epic}.` };
    epicId = parseAddedId(e.out);
  }
  let featureId = items.find((x) => x.level === "feature" && x.parent === epicId)?.id ?? (epic == null ? items.find((x) => x.level === "feature")?.id : null) ?? null;
  if (!featureId) {
    const f = await fleetctlFor(fleet, ["plan", "add"], { level: "feature", parent: epicId, title: "General", root: sd.path }, 20000);
    if (!f.ok) return { ok: false, err: f.err || `Could not create the ${DEFAULT_LABELS.feature}.` };
    featureId = parseAddedId(f.out);
  }
  const s = await fleetctlFor(fleet, ["plan", "add"], { level: "sprint", parent: featureId, title: "Backlog", root: sd.path }, 20000);
  if (!s.ok) return { ok: false, err: s.err || `Could not create the ${DEFAULT_LABELS.sprint}.` };
  return { ok: true, id: parseAddedId(s.out) };
}

function resolveAfterIds(raw, tasks = []) {
  const parts = String(raw ?? "").split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const token of parts) {
    const num = token.replace(/^#/, "");
    if (/^\d+$/.test(num)) {
      const hit = (tasks ?? []).find((t) => String(t.ref) === num || String(t.id) === num);
      out.push(hit ? String(hit.id) : num);
    } else {
      out.push(num);
    }
  }
  return out;
}

// Create a task (or Planet/epic) in the chosen spacedock through the fleet that owns it.
// The agent picker's value as the plan's assignee: "Any" (team) is none, "@lead" is the spacedock's lead.
export function assigneeFor(value, sd) {
  if (value == null || value === "" || value === "team") return undefined;
  if (value === "@lead") return (sd?.agents ?? []).find((x) => x?.lead)?.name || undefined;
  return String(value);
}
export async function createTaskInSpacedock(sd, values = {}, extra = {}) {
  if (!sd?.path) return { ok: false, err: "Choose a spacedock first." };
  const title = String(values.title ?? "").trim();
  if (!title) return { ok: false, err: "Required: Title" };
  const fleet = sd.fleet;
  const fleetOpts = isLocalFleet(fleet) ? {} : { fleet };
  const desc = [String(values.desc ?? "").trim(), values.source ? `Source: ${values.source}` : ""].filter(Boolean).join("\n\n");
  const epic = values.kind === "epic" && extra.epic == null;
  if (epic) {
    const ls = await fleetctlFor(fleet, ["plan", "list"], { json: true, root: sd.path }, 20000);
    if (!ls.ok) {
      const init = await fleetctlFor(fleet, ["plan", "init"], { root: sd.path }, 20000);
      if (!init.ok) return { ok: false, err: init.err || "Could not initialize plan." };
    }
    const r = await fleetctlFor(fleet, ["plan", "add"], { level: "epic", title, desc: desc || undefined, status: "backlog", root: sd.path }, 20000);
    if (!r.ok) return { ok: false, err: r.err };
    return { ok: true, id: parseAddedId(r.out), fleet, spacedock: sd.name, path: sd.path, epic: true };
  }
  const sprint = await ensurePlanSprint(sd, values.parent || extra.parent, extra.epic ?? null);
  if (!sprint.ok) return { ok: false, err: sprint.err };
  const afterIds = resolveAfterIds(values.after, sd.tasks);
  const r = await hp(["task", "add"], {
    ...fleetOpts,
    root: sd.path,
    parent: sprint.id,
    title,
    priority: values.priority || "normal",
    status: values.status || "todo",
    desc: desc || undefined,
    after: afterIds.length ? afterIds.join(",") : undefined,
    assignee: assigneeFor(values.for, sd),
  });
  if (!r.ok) return { ok: false, err: r.err };
  const id = parseAddedId(r.out);
  // The agent picked in the form ("Any" and "Lead" name nobody): the new task is assigned to it.
  const who = String(values.for ?? "");
  if (id && who && who !== "team" && !who.startsWith("@") && engineHas("task", "assign")) {
    const a = await hp(["task", "assign", id], { ...fleetOpts, root: sd.path, for: who });
    if (!a.ok) return { ok: false, err: `${id} was added, but not assigned to ${who}: ${a.err}` };
  }
  return { ok: true, id, parent: sprint.id, fleet, spacedock: sd.name, path: sd.path, epic: false };
}

// Agents belong to the fleet, not to a spacedock: a name already joined is shared by every spacedock of that fleet.
export function joinErr(err, name, fleet) {
  if (!/already joined/i.test(String(err ?? ""))) return err;
  return `${name} is already an agent of ${isLocalFleet(fleet) ? "this fleet" : `fleet ${fleet}`}. Agents are fleet-wide, so every spacedock of that fleet already has ${name}; pick another name.`;
}

// Join one agent (or a team) into the fleet that owns the chosen spacedock.
export async function createAgentInSpacedock(sd, values = {}, teamRows = null) {
  if (!sd) return { ok: false, err: "Choose a spacedock first." };
  const fleet = sd.fleet;
  const fleetOpts = isLocalFleet(fleet) ? {} : { fleet };
  const risk = toFleetRisk(values.risk);
  if ((values.mode ?? "single") === "team") {
    const chosen = (teamRows ?? [])
      .map((a) => ({
        on: a.on !== false,
        name: String(typeof a.name === "string" ? a.name : a.name?.value?.() ?? "").trim(),
        role: String(typeof a.role === "string" ? a.role : a.role?.value?.() ?? "").trim(),
        app: a.app ?? "claude",
        prompt: a.prompt ?? "",
      }))
      .filter((a) => a.on && a.name);
    if (!chosen.length) return { ok: false, err: "Pick at least one agent with a name." };
    const joined = [];
    for (const a of chosen) {
      const r = await hp(["agent", "join", a.name], {
        ...fleetOpts,
        role: a.role || undefined,
        class: toShipClass(a.app),
        risk,
      });
      if (!r.ok) return { ok: false, err: joinErr(r.err, a.name, fleet) };
      const joinedName = r.out.split(/\r?\n/).pop().trim() || a.name;
      joined.push({ ...a, risk, name: joinedName });
    }
    return { ok: true, joined, fleet, spacedock: sd.name };
  }
  const name = String(values.name ?? "").trim();
  if (!name) return { ok: false, err: "Required: Name" };
  const role = String(values.role ?? "").trim();
  const r = await hp(["agent", "join", name], {
    ...fleetOpts,
    role: role || undefined,
    class: toShipClass(values.app),
    risk,
  });
  if (!r.ok) return { ok: false, err: joinErr(r.err, name, fleet) };
  const joinedName = r.out.split(/\r?\n/).pop().trim() || name;
  return { ok: true, joined: [{ name: joinedName, role, app: values.app ?? "claude", risk }], fleet, spacedock: sd.name };
}

function spacedockChoices(projects) {
  const out = [];
  for (const g of groupSpacedocksByFleet(projects)) {
    for (const s of g.spacedocks) {
      out.push([s.slug, `${s.name} · ${g.label}`, s.name]);
    }
  }
  return out;
}

/**
 * Declares a form in a file of its own: { spec(p, data): { title, submit, icon?, fields }, save?(form, input): an error or
 * null, width?, tall? }. A declared kind takes the place of a built-in one of the same name. `tall`: the dialog has a
 * fixed height and its fields scroll (a form with a rows field wants it). load(form, cx, redraw): called once when the
 * dialog opens; redraw() after a read that changes what spec says. A spec's ready(values) that answers false greys the
 * button and stops Enter. Such a file may import this one, which imports it: nothing of this file but its functions
 * may be used while that file loads.
 */
export function declareForm(kind, decl) { (globalThis.__fvForms ??= new Map()).set(kind, decl); }
function declared(kind) { return globalThis.__fvForms?.get(kind); }

export function openForm(kind, extra = {}) {
  if (!formAvailable(kind) && !(kind === "vm-attach" && isHerdrSlug(extra?.project))) { toast("Not available yet", "fleetctl has no command for this yet.", "info"); return; }
  const no = formRefusal(kind, extra);
  if (no) { toast(`${FORM_EN[kind] ?? "This"}: not available here`, no, "info"); return; }
  if (!extra?.tour) rememberFocus(`form:${kind}`); // focus goes back to this zone when the dialog closes (lib.js focus manager)
  openOverlay({ mod: MOD, props: { role: "form", kind, ...extra }, kind: "dialog", ...(kind === "agent-new" || kind === "bug-report" || declared(kind)?.tall ? { height: 0.88 } : {}), width: declared(kind)?.width ?? (kind === "agent-new" || kind === "loose-agent" || kind === "vm-import" ? 680 : kind === "message" || kind === "snippet" || kind === "secret-add" || kind === "assimilation" ? 640 : kind === "task-add" ? 520 : kind === "bug-report" ? 600 : 480), modal: true });
}

// The tallest a note field grows before it scrolls (about nine lines of a decision's Why).
export const NOTE_MAX_H = 220;

// Field: { key, label, ph?, value?, type: text|masked|textarea|choice|multi|rows, choices?, optional?, show?(values) }
// A rows field: { columns: [{ key, ph?, optional? }], add (the button's words), value?: [row] }; see Form.rowsEditor.
// A custom field: { draw(form, t) }, what a declared form draws itself; mark it optional.
// No help text under fields: a label on top and a short placeholder inside.

// Agent picker of the task / epic form: [value, label, short label for the closed dropdown].
function forChoices(project, agents) {
  const lead = leadOf(project);
  return [
    ["team", "Any", "Any"],
    ...(lead ? [["@lead", "Lead", "Lead"]] : []),
    ...agents.map(([n]) => [n, n === lead ? `${n} · lead` : n, n]),
  ];
}

export function spec(p, data) {
  const own = declared(p.kind);
  if (own) return own.spec(p, data);
  // "No project yet" only of a list that was read (task P30.SS2.SH3.T5).
  const noDock = data.projectsFailed ? "The projects could not be read" : data.projectsRead === false ? "Reading the projects…" : "No project yet";
  const machines = data.machines.map((m) => [m.name, m.name]);
  const projMachines = (data.project?.machines ?? []).map((n) => [n, n]);
  const agents = (data.project?.agents ?? p.agents ?? []).map((a) => [a.name, a.name]);
  const docks = spacedockChoices(data.projects ?? []);
  const fleets = (data.fleets ?? [{ name: "local", label: "This fleet" }]).map((f) => [f.name, f.label ?? f.name]);
  const defaultDock = p.project ?? docks[0]?.[0] ?? "";
  switch (p.kind) {
    case "assimilation": return { title: "New Assimilation", submit: "Start", icon: "box", fields: newAssimilationFields(data.assimilation, data.sectorHere) };
    // Report a bug (P8.SS1.SH1.T71): the project on either machine; `fleetctl bug add` makes the fix Task at once.
    case "bug-report": return {
      title: "Report a bug", submit: "Report bug", icon: "alert",
      fields: [
        { key: "spacedock", label: "Project", type: "choice", value: defaultDock, choices: docks.length ? docks : [[defaultDock, defaultDock || noDock, defaultDock]] },
        { key: "title", label: "Title", ph: "Save button does nothing" },
        { key: "happens", label: "What happens", type: "textarea", rows: 3, ph: "Clicking Save leaves the file unsaved, no message" },
        { key: "should", label: "What should happen", type: "textarea", rows: 2, ph: "The file is saved and the title loses its dot" },
        { key: "steps", label: "Steps", type: "textarea", rows: 2, optional: true, ph: "1. Open a file  2. Change a line  3. Click Save" },
        { key: "severity", label: "Severity", type: "seg", value: "normal", choices: BUG_SEVERITIES },
        { key: "screenshot", label: "Screenshot path", optional: true, ph: "C:\\shots\\save-bug.png" },
      ],
    };
    case "project-new": return {
      title: "Commission Spacedock", submit: "Commission", icon: "layout",
      fields: [
        { key: "fleet", label: "Fleet", type: "choice", value: p.fleet ?? "local", choices: fleets },
        { key: "path", label: "Repository path", ph: "/path/to/repo" },
      ],
    };
    case "project-edit": return {
      title: "Edit Spacedock", submit: "Save",
      fields: [
        { key: "name", label: "Name", value: p.name },
        { key: "desc", label: "Description", type: "textarea", optional: true, value: p.desc },
      ],
    };
    case "vm-add": return {
      title: "New Machine", submit: "Add", icon: "server",
      fields: [
        { key: "name", label: "Name", ph: "web-frontend-01" },
        { key: "host", label: "Host", ph: "192.168.1.10" },
        { key: "port", label: "Port", value: "22", join: 96 },
        { key: "user", label: "User", ph: "root" },
        { key: "password", label: "Password", type: "masked" },
        { key: "sudo", label: "Sudo access", type: "switch", value: false },
      ],
    };
    case "vm-import": return {
      title: "Import Machines", submit: "Import", icon: "server",
      fields: [
        { key: "text", label: "Machines", type: "textarea", rows: 7, value: p.text ?? "", ph: IMPORT_PH },
        { key: "preview", label: "Preview", type: "import", optional: true },
      ],
    };
    case "editor-custom": return {
      title: `Editor · ${p.machine}`, submit: "Save", icon: "file-text",
      fields: [
        { key: "command", label: "Command", ph: "code -n", value: p.command ?? "" },
        { key: "kind", label: "Opens", type: "choice", value: p.editorKind ?? "terminal", choices: [["terminal", "In a terminal pane"], ["gui", "As its own app"]] },
      ],
    };
    case "vm-edit": return {
      title: `Edit Machine · ${p.machine}`, submit: "Save",
      fields: [
        { key: "host", label: "Host", value: p.host }, { key: "port", label: "Port", value: p.port, join: 96 },
        { key: "user", label: "User", value: p.user }, { key: "desc", label: "Description", optional: true, value: p.desc },
      ],
    };
    case "vm-sudo": return {
      title: `Sudo · ${p.machine}`, submit: "Save", icon: "shield",
      fields: [
        { key: "user", label: "User", value: p.user ?? "" },
        { key: "password", label: "Password", type: "masked" },
      ],
    };
    case "secret-answer": return {
      title: `Secret for ${p.request?.task ?? "a Berth"} · ${p.request?.name ?? ""}`, submit: "Send", icon: "key",
      fields: [{ key: "value", label: `Value for ${p.request?.env ?? ""} (written to that Berth's .env only)`, type: "masked" }],
    };
    case "vm-password": return {
      title: `SSH Password · ${p.machine}`, submit: "Save", icon: "key",
      fields: [{ key: "password", label: "Password", type: "masked" }],
    };
    case "vm-attach": {
      const herdrOnly = new Set(isEngineProject(p.project) ? data.machines.filter((m) => m.herdr).map((m) => m.name) : []);
      const free = machines.filter(([n]) => !(p.attached ?? []).includes(n) && !herdrOnly.has(n));
      return { title: "Attach Machines", submit: "Attach", icon: "server", fields: [{ key: "machines", label: "Machines", type: "multi", choices: free, value: [] }] };
    }
    case "loose-agent": return {
      title: "New Loose Agent", submit: "Create", icon: "bot",
      fields: [
        { key: "app", label: "Engine", type: "choice", value: "claude", choices: ENGINE_CHOICES, big: true },
        { key: "name", label: "Name", ph: "architect" },
        { key: "role", label: "Role", optional: true, ph: "Helps plan architecture" },
        { key: "access", label: "Machine access", type: "access", optional: true },
        { key: "creds", label: "Tokens shared with this agent", type: "multi", optional: true, value: [], choices: (data.secrets ?? []).map((x) => [x.name, x.name]) },
      ],
    };
    case "project-secrets": return {
      title: "Project Access", submit: "Save", icon: "key",
      fields: [{ key: "creds", label: "Tokens shared with this project", type: "multi", optional: true,
        value: (data.secrets ?? []).filter((x) => (x.projects ?? []).includes(p.project)).map((x) => x.name),
        choices: (data.secrets ?? []).map((x) => [x.name, x.name]) }],
    };
    case "decision": return decisionFormSpec(p.decision ?? {});
    case "snippet": {
      const e = p.edit;
      return {
        title: e ? "Edit Snippet" : "New Snippet", submit: "Save", icon: "inbox",
        fields: [
          { key: "kind", label: "Type", type: "choice", value: e?.kind ?? "prompt", choices: [["prompt", "Prompt"], ["note", "Note"], ["command", "Command"], ["link", "Link"]] },
          { key: "title", label: "Title", value: e?.title ?? "", ph: "Deploy checklist" },
          { key: "text", label: "Content", type: "textarea", rows: 10, value: e?.text ?? "", ph: "Paste or write anything…" },
        ],
      };
    }
    // Compact layout of its own (Form.taskAdd): title, description, one row of agent/priority/column,
    // the rest under "More options". Opened with { for } (Assign Task) the agent is fixed: a header chip.
    case "task-add": {
      const sources = (data.project?.sources ?? []).map((x) => [x.name, x.name]);
      const sprints = (data.project?.sprints ?? []).map((s) => [s.id, `${s.id} · ${s.title}`, s.id]);
      return {
        title: "New Task", submit: "Create Task", icon: "plus",
        fields: [
          { key: "spacedock", label: "Spacedock", type: "choice", value: defaultDock, choices: docks.length ? docks : [[defaultDock, data.project?.name ?? defaultDock, data.project?.name ?? defaultDock]] },
          // Task or Epic (Planet); opened from an epic ({ epic }) it is always a task of it.
          { key: "kind", label: "Kind", type: "seg", value: p.asEpic ? "epic" : "task", choices: [["task", "Task"], ["epic", DEFAULT_LABELS.epic]] },
          { key: "title", label: "Title", ph: "Deploy API to staging" },
          { key: "desc", label: "Description", type: "textarea", rows: 3, optional: true, ph: "Details, links, what done looks like" },
          { key: "for", label: "Agent", type: "choice", optional: true, value: p.for ?? (p.asEpic ? "@lead" : "team"), choices: forChoices(data.project, agents) },
          { key: "priority", label: "Priority", type: "seg", value: "normal", choices: [["low", "Low"], ["normal", "Normal"], ["high", "High"], ["urgent", "Urgent"]] },
          { key: "status", label: "Column", type: "seg", value: "todo", choices: [["backlog", "Backlog"], ["todo", "To Do"]] },
          { key: "parent", label: DEFAULT_LABELS.sprint, type: "choice", optional: true, value: p.parent ?? "", choices: [["", "Auto"], ...sprints] },
          { key: "machine", label: "Machine", type: "choice", optional: true, value: "", choices: [["", "Any"], ...projMachines] },
          { key: "after", label: "Waits for", optional: true, ph: "P1.SS1.SH1.T1 or #2" },
          { key: "source", label: "Source", type: "choice", optional: true, value: "", choices: [["", "None"], ...sources] },
        ],
      };
    }
    case "task-assign": return {
      title: `Reassign Task #${p.task}`, submit: "Reassign",
      fields: [{ key: "for", label: "Agent", type: "choice", value: agents[0]?.[0] ?? "", choices: agents }],
    };
    case "agent-new": {
      const single = (v) => (v.mode ?? "single") === "single";
      return {
        title: "New Agent", submit: "Launch", icon: "bot", wide: true,
        fields: [
          { key: "spacedock", label: "Spacedock", type: "choice", value: defaultDock, choices: docks.length ? docks : [[defaultDock, data.project?.name ?? defaultDock, data.project?.name ?? defaultDock]] },
          { key: "mode", label: "Launch", type: "choice", value: "single", choices: [["single", "One agent"], ["team", "A team"]] },
          { key: "app", label: "Engine", type: "choice", value: "claude", choices: ENGINE_CHOICES, big: true, show: single },
          { key: "name", label: "Name", ph: "deploy-agent", show: single },
          { key: "role", label: "Role", optional: true, ph: "Handles deployments and CI/CD", show: single },
          { key: "team", label: "Team", type: "team", optional: true, show: (v) => !single(v) },
          { key: "access", label: "Machine access", type: "access", optional: true },
          { key: "risk", label: "Risk level", labelFn: (v) => (single(v) ? "Risk level" : "Risk level · every agent"), type: "seg", value: "balanced",
            choices: RISKS.map((r) => [r[0], r[1]]), dots: Object.fromEntries(RISKS.map((r) => [r[0], r[3]])), hint: (v) => RISKS.find((r) => r[0] === v)?.[2] ?? "" },
          { key: "goal", label: "Prompt", type: "textarea", rows: 6, optional: true, ph: "What should the agent (or team) do?" },
        ],
      };
    }
    case "message": return {
      title: p.task ? `Message · #${p.task}` : "Message", submit: "Send", icon: "send",
      fields: [
        { key: "to", label: "To", type: "choice", value: p.to ?? "all", choices: [["all", "Team"], ...agents] },
        { key: "text", label: "Message", type: "textarea", rows: 5 },
      ],
    };
    // Code source (repo) of a project: sources.js / hp source add|set.
    case "source-add":
    case "source-edit": {
      const src = p.source ?? {}, edit = p.kind === "source-edit";
      const remote = (v) => ["github", "gitlab", "bitbucket", "other-remote"].includes(v.kind);
      const locs = src.locations ?? [];
      const vms = locs.filter((l) => l.type === "vm").map((l) => `${l.machine}:${l.path}${l.deployed ? ` deployed${l.service ? " " + l.service : ""}` : ""}`).join("\n");
      return {
        title: edit ? `Edit Source · ${src.name}` : "Add Source", submit: edit ? "Save" : "Add", icon: "git-branch",
        fields: [
          ...(edit ? [] : [{ key: "name", label: "Name", ph: "web-frontend" }]),
          { key: "kind", label: "Where it lives", type: "choice", value: src.kind ?? "github",
            choices: [["github", "GitHub"], ["gitlab", "GitLab"], ["bitbucket", "Bitbucket"], ["other-remote", "Other remote"], ["vm-path", "VM path"], ["local-path", "Local path"]] },
          { key: "url", label: "Remote URL", ph: "https://github.com/org/repo", value: src.url ?? "", show: remote },
          { key: "branch", label: "Default branch", value: src.branch ?? "main" },
          { key: "secret", label: "Token (Tokens & Access)", type: "choice", optional: true, value: src.secret ?? "", show: remote,
            choices: [["", "Auto by host"], ...(data.secrets ?? []).filter((x) => /git|bitbucket|azdo/.test(`${x.provider ?? x.kind}`)).map((x) => [x.name, x.name])] },
          { key: "local", label: "Local folder on this computer", optional: true, ph: hostOs() === "windows" ? "C:\\code\\repo" : "/path/to/repo", value: locs.find((l) => l.type === "local")?.path ?? "" },
          { key: "vms", label: "VM paths, one per line: machine:/path [deployed [service]]", type: "textarea", rows: 3, optional: true, value: vms, ph: "web-frontend-01:/srv/app deployed nginx" },
        ],
      };
    }
    default: return { title: p.kind, submit: "OK", fields: [] };
  }
}

export class Form {
  init(cx) {
    this.p = props() ?? {};
    // Add/edit secret has its own multi-step wizard (secretwizard.js).
    if (this.p.kind === "secret-add") { this.wiz = new SecretWizard(this.p); this.wiz.init(cx); return; }
    this.data = { machines: [], projects: [], projectsRead: false, fleets: [{ name: "local", label: "This fleet", local: true }], project: null, secrets: [] };
    this.values = {};
    this.inputs = {};
    this.error = "";
    this.busy = false;
    this.focusedKey = null;
    this.handle = cx.focus_handle();
    // "form-submit" (palette.js) presses this dialog's submit button, as a click does, so a check can drive the
    // real window without the pointer (task P8.SS1.SH1.T81). Only a command given after the dialog opened counts.
    this.openedAt = Date.now();
    try {
      this.cmdTimer = cx.timer.every(250, (cx) => {
        const c = shared("mp.formCmd");
        if (!c || c.at < this.openedAt || c.at === this.cmdAt) return;
        this.cmdAt = c.at;
        if (c.op === "submit") this.submit(cx);
      });
    } catch {}
    this.customTeams = [];
    this.teamName = InputState.new({ placeholder: "Team name" });
    this.teamPick(TEAMS[0].id);
    cx.spawn(async (cx) => { this.customTeams = (await loadCustomTeams()).teams; cx.notify(); });
    this.build(cx);
    // Each list arrives on its own and the form takes it at once: one slow or failing call (the machines
    // ask Herdr) no longer leaves the Spacedock, Agent and Ship dropdowns empty (plan task 164).
    const refresh = () => {
      this.spec = spec(this.p, this.data);
      for (const f of this.spec.fields) if ((f.type === "choice" || f.type === "multi" || f.type === "seg") && (this.values[f.key] === undefined || this.values[f.key] === "")) this.values[f.key] = f.value;
      if (this.p.mode) this.values.mode = this.p.mode;
      if (this.p.kind === "task-add" && !this.values.for) this.values.for = this.spec.fields.find((f) => f.key === "for")?.value ?? "";
      if (this.p.kind === "task-assign" && !this.values.for) this.values.for = this.spec.fields[0]?.value ?? "";
    };
    declared(this.p.kind)?.load?.(this, cx, () => { refresh(); cx.notify(); });
    const setAccess = () => {
      const accessNames = this.p.kind === "loose-agent" ? this.data.machines.map((m) => m.name) : (this.data.project?.machines ?? []);
      this.access = Object.fromEntries(accessNames.map((n) => [n, { on: this.p.kind !== "loose-agent", sudo: false }]));
    };
    const take = (key, load, fallback) => cx.spawn(async (cx) => {
      try { this.data[key] = await load(); } catch { this.data[key] = fallback; }
      refresh(); setAccess(); cx.notify();
    });
    if (this.p.kind === "assimilation") take("assimilation", async () => { const r = await fleetctl(["screen", "new-assimilation"], { json: true }, 60000); if (!r.ok || !r.json) throw new Error(r.err); return r.json; }, null);
    if (this.p.kind === "assimilation") take("sectorHere", async () => { const r = await fleetctl(["sector", "here"], { json: true }, 30000); if (!r.ok || !r.json) throw new Error(r.err); return r.json; }, null);
    take("machines", loadMachines, []);
    take("fleets", listFleets, undefined);
    take("secrets", loadSecrets, []);
    cx.spawn(async (cx) => {
      try { this.data.projects = await listProjects(); } catch { this.data.projects = []; this.data.projectsFailed = true; }
      this.data.projectsRead = true;
      refresh(); cx.notify();
      const targetSlug = this.values.spacedock || this.p.project || this.data.projects[0]?.slug || "";
      if (targetSlug) { try { this.data.project = await loadProject(targetSlug); } catch {} }
      refresh(); setAccess();
      cx.notify();
    });
  }

  // Text inputs are created once (typed text survives when machine/project lists arrive).
  build(cx) {
    this.spec = spec(this.p, this.data);
    let first = null;
    for (const f of this.spec.fields) {
      const type = f.type ?? "text";
      if (["choice", "multi", "seg", "team", "access", "switch", "import", "note", "custom"].includes(type)) { this.values[f.key] = f.value; continue; }
      if (type === "rows") {
        (this.rows ??= {})[f.key] = (f.value?.length ? f.value : [{}]).map((x) => this.newRow(f, x));
        this.readRows(f);
        first ??= this.rows[f.key][0].inputs[f.columns[0].key];
        continue;
      }
      // Species rows (New Assimilation): one program path box and a Sector each; Add Species makes another row.
      if (type === "species") { this.speciesRows ??= [this.speciesRow()]; first ??= this.speciesRows[0].input; continue; }
      this.values[f.key] = f.value ?? "";
      const st = type === "textarea"
        ? TextareaState.new({ value: f.value ?? "", placeholder: f.ph ?? "", rows: f.rows ?? 3 })
        : InputState.new({ value: f.value ?? "", placeholder: f.ph ?? "" });
      if (type === "masked") st.set_masked(true);
      st.on("change", (_e, cx) => { this.values[f.key] = st.value(); cx.notify(); });
      // An unsent draft survives closing the dialog and a window restart (task P10.SS1.SH1.T234); never a secret.
      if (WORD_TYPES.has(f.type) && !NOT_WORDS.has(this.p.kind) && !this.p.tour && !f.value) bindDraft(st, this.draftKey(f.key), (d) => { this.values[f.key] = d; });
      if (type !== "textarea") st.on("submit", (_e, cx) => this.submit(cx));
      st.on("focus", (_e, cx) => { this.focusedKey = f.key; cx.notify(); });
      this.inputs[f.key] = st;
      first ??= st;
    }
    if (first) { first.focus(); cx.timer.after(250, () => first.focus()); }
  }

  // The view's last call, whatever closed the dialog (views.js): a declared form stops its own work.
  gone() { declared(this.p?.kind)?.gone?.(this); }

  close() { this.takeBack?.(); try { this.cmdTimer?.cancel(); } catch {} closeOverlay(this.p.overlay); }

  // A rows field: one line of boxes per row (f.columns), a cross on each row and Add under them. values[f.key] is the
  // list of the rows that hold anything, each { <column key>: text }.
  newRow(f, from = {}) {
    const n = (this.rowSeq = (this.rowSeq ?? 0) + 1);
    const inputs = {};
    for (const c of f.columns) {
      const st = InputState.new({ value: from[c.key] ?? "", placeholder: c.ph ?? "" });
      st.on("change", (_e, cx) => { this.readRows(f); cx.notify(); });
      st.on("submit", (_e, cx) => this.submit(cx));
      st.on("focus", (_e, cx) => { this.focusedKey = `${f.key}:${n}:${c.key}`; cx.notify(); });
      inputs[c.key] = st;
    }
    return { n, inputs };
  }
  readRows(f) {
    this.values[f.key] = this.rows[f.key]
      .map((r) => Object.fromEntries(f.columns.map((c) => [c.key, String(r.inputs[c.key].value() ?? "").trim()])))
      .filter((r) => Object.values(r).some(Boolean));
  }
  rowsEditor(t, f) {
    const rows = this.rows?.[f.key] ?? [];
    const box = (r, c) => Input.new(r.inputs[c.key]).flex_1().min_w(0).h(T.h.input).px(T.sp.md).rounded(T.r.ctrl).border_1()
      .border_color(this.focusedKey === `${f.key}:${r.n}:${c.key}` ? t.accent : t.input).bg(t.background).text_size(T.text.sm).text_color(t.foreground);
    return v_flex().gap(T.sp.sm)
      .children(rows.map((r) => h_flex().id(`mp-f-rows-${f.key}-${r.n}`).gap(T.sp.sm).items_center()
        .children(f.columns.map((c) => box(r, c)))
        .child(h_flex().id(`mp-f-rows-${f.key}-${r.n}-x`).flex_none().size(24).rounded(T.r.ctrl).items_center().justify_center().cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip("Remove this row")
          .on_click((_e, cx) => { this.rows[f.key] = this.rows[f.key].filter((x) => x !== r); this.readRows(f); cx.notify(); })
          .child(iconEl("x", t.dim, 12)))))
      .child(h_flex().id(`mp-f-rows-${f.key}-add`).h(T.h.btnSm).gap(T.sp.xs).items_center().cursor_pointer().text_size(T.text.xs).font_medium().text_color(t.accent)
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          const r = this.newRow(f);
          this.rows[f.key] = [...this.rows[f.key], r];
          cx.notify();
          cx.timer.after(1, () => { try { r.inputs[f.columns[0].key].focus(); } catch {} });
        })
        .child(iconEl("plus", t.accent, 12)).child(f.add ?? "Add"));
  }

  speciesRow() {
    const input = InputState.new({ placeholder: hostOs() === "windows" ? "C:\\Program Files\\App\\app.exe" : "/Applications/App.app" });
    input.on("submit", (_e, cx) => this.submit(cx));
    return { input, sector: "" };
  }
  speciesValues(f) {
    const def = f?.sectors?.[0]?.[0] ?? "";
    return (this.speciesRows ?? []).map((r) => ({ path: String(r.input.value() ?? ""), sector: r.sector || def }));
  }
  speciesEditor(t, f) {
    const rows = this.speciesRows ?? [];
    const def = f.sectors?.[0]?.[0] ?? "";
    return v_flex().gap(T.sp.sm)
      .children(rows.map((r, i) => h_flex().id(`mp-f-sp-${i}`).gap(T.sp.sm).items_center()
        .child(Input.new(r.input).flex_1().min_w(0).h(T.h.input).px(T.sp.md).rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.background).text_size(T.text.sm).text_color(t.foreground))
        .child(h_flex().flex_none().gap(4).children((f.sectors ?? []).map(([val, text]) => {
          const on = (r.sector || def) === val;
          return h_flex().id(`mp-f-sp-${i}-${val}`).h(T.h.btnSm).px(T.sp.md).rounded(T.r.ctrl).items_center().cursor_pointer().text_size(T.text.xs).font_medium()
            .border_1().border_color(on ? t.accent : t.border).bg(on ? t.selected : clear).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
            .tooltip(text).on_click((_e, cx) => { r.sector = val; cx.notify(); }).child(val);
        })))
        .child(rows.length > 1
          ? h_flex().id(`mp-f-sp-${i}-x`).flex_none().size(24).rounded(T.r.ctrl).items_center().justify_center().cursor_pointer().hover((s) => s.bg(t.hover))
            .tooltip("Remove this Species").on_click((_e, cx) => { this.speciesRows = rows.filter((x) => x !== r); cx.notify(); }).child(iconEl("x", t.dim, 12))
          : div().w(24))))
      .child(h_flex().id("mp-f-sp-add").h(T.h.btnSm).gap(T.sp.xs).items_center().cursor_pointer().text_size(T.text.xs).font_medium().text_color(t.accent)
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { const r = this.speciesRow(); this.speciesRows = [...rows, r]; cx.notify(); cx.timer.after(1, () => { try { r.input.focus(); } catch {} }); })
        .child(iconEl("plus", t.accent, 12)).child("Add Species"))
      .when(!(f.sectors ?? []).length, (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child("Reading the Sectors…")));
  }

  // Team mode: an editable copy of a template (built-in or your own): names, roles,
  // engine per agent, who is included. Rows can be added and the result saved as a team.
  allTeams() {
    return [...TEAMS, ...(this.customTeams ?? []).map((c) => ({ ...c, custom: true, glyph: c.glyph ?? "users", color: c.color ?? "#76818f" }))];
  }
  teamRow(a) {
    const name = InputState.new({ value: a.name ?? "", placeholder: "agent-name" });
    const role = InputState.new({ value: a.role ?? "", placeholder: "What this agent does" });
    return { name, role, app: a.app ?? "claude", on: true, prompt: a.prompt ?? "" };
  }
  teamPick(id) {
    this.teamId = id;
    const team = this.allTeams().find((x) => x.id === id);
    this.teamAgents = team ? team.agents.map((a) => this.teamRow(a)) : [this.teamRow({}), this.teamRow({ app: "codex" })];
    this.teamName?.set_value(team?.custom ? team.name : "");
  }
  async saveTeam(cx) {
    const name = this.teamName.value().trim();
    if (!name) { this.error = "Give the team a name first."; cx.notify(); return; }
    const team = {
      id: `custom-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, name, desc: "Your team",
      agents: this.teamAgents.filter((a) => a.name.value().trim()).map((a) => ({ name: a.name.value().trim(), role: a.role.value().trim(), app: a.app, prompt: a.prompt })),
    };
    if (!team.agents.length) { this.error = "Add at least one agent."; cx.notify(); return; }
    const ok = await changeCustomTeams((all) => [...all.filter((x) => x.id !== team.id), team]);
    this.customTeams = (await loadCustomTeams()).teams;
    this.teamId = team.id;
    this.error = ok ? "" : "Could not save the team.";
    if (ok) toast(`Team "${name}" saved`, `${team.agents.length} agents`, "success");
    cx.notify();
  }

  teamEditor(t) {
    const input = (st, w) => Input.new(st).h(28).px(8).rounded(T.r.ctrl).border_1().border_color(t.border).bg(t.background).text_size(T.text.sm).text_color(t.foreground)
      .when(Boolean(w), (el) => el.w(w).flex_none()).when(!w, (el) => el.flex_1().min_w(0));
    const teamCard = (x) => {
      const on = x.id === this.teamId;
      return v_flex().id(`mp-team-${x.id}`).w_full().min_w(0).h(40).px(12).justify_center().rounded(T.r.panel).cursor_pointer().tooltip(x.desc ?? x.name)
        .border_1().border_color(on ? t.accent : t.border).bg(on ? `${t.accent.slice(0, 7)}1f` : t.raised)
        .on_click((_e, cx) => { this.teamPick(x.id); cx.notify(); })
        .child(h_flex().gap(8).items_center()
          .child(tile(x.name, { size: 22, color: x.color, glyph: x.glyph, radius: 6 }))
          .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).font_semibold().child(x.name))
          .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(String(x.agents.length)))
          .when(Boolean(x.custom), (el) => el.child(h_flex().id(`mp-team-del-${x.id}`).size(18).rounded(T.r.chip).items_center().justify_center().text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(BAD))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.spawn(async (cx) => { await changeCustomTeams((all) => all.filter((y) => y.id !== x.id)); this.customTeams = (await loadCustomTeams()).teams; if (this.teamId === x.id) this.teamPick(TEAMS[0].id); cx.notify(); }); })
            .child(iconEl("x", null, 11)))));
    };
    const engine = (a, i, app, label) => h_flex().id(`mp-team-e-${i}-${app}`).h(24).px(8).rounded(T.r.ctrl).items_center().cursor_pointer().text_size(T.text.xs).font_medium()
      .bg(a.app === app ? t.surface : clear).text_color(a.app === app ? t.foreground : t.dim)
      
      .on_click((_e, cx) => { a.app = app; cx.notify(); }).child(label);
    return v_flex().gap(8)
      .child(grid("mp-team-cards", this.allTeams().map(teamCard), 636, { min: 180, gap: 8 }))
      .child(v_flex().rounded(T.r.panel).border_1().border_color(t.border).overflow_hidden()
        .children(this.teamAgents.map((a, i) => h_flex().id(`mp-team-a-${i}`).h(44).px(12).gap(8).items_center()
          .when(i > 0, (el) => el.border_t_1().border_color(t.border))
          .child(h_flex().id(`mp-team-on-${i}`).flex_none().size(18).rounded(T.r.chip).items_center().justify_center().cursor_pointer()
            .border_1().border_color(a.on ? t.accent : t.input).bg(a.on ? t.accent : clear)
            .on_click((_e, cx) => { a.on = !a.on; cx.notify(); })
            .when(a.on, (el) => el.child(iconEl("check", t.accent_foreground, 12))))
          .child(input(a.name, 140)).child(input(a.role))
          .child(h_flex().flex_none().p(2).gap(2).rounded(T.r.panel).bg(t.background).border_1().border_color(t.border)
            .children(Object.entries(ENGINES).map(([k, e]) => engine(a, i, k, e.short))))
          .child(h_flex().id(`mp-team-rm-${i}`).flex_none().size(22).rounded(T.r.ctrl).items_center().justify_center().cursor_pointer().text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { this.teamAgents.splice(i, 1); cx.notify(); })
            .child(iconEl("x", null, 12)))))
        .child(h_flex().h(40).px(12).gap(8).items_center().border_t_1().border_color(t.border).bg(t.raised)
          .child(h_flex().id("mp-team-addrow").h(28).px(12).gap(6).rounded(T.r.ctrl).items_center().cursor_pointer().text_size(T.text.sm).text_color(t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { this.teamAgents.push(this.teamRow({})); cx.notify(); })
            .child(iconEl("plus", null, 12)).child("Add Agent"))
          .child(h_flex().id("mp-team-blank").h(28).px(12).gap(6).rounded(T.r.ctrl).items_center().cursor_pointer().text_size(T.text.sm).text_color(t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { this.teamPick("__new"); cx.notify(); })
            .child(iconEl("layers", null, 12)).child("Start Empty"))
          .child(div().flex_1())
          .child(input(this.teamName, 170))
          .child(h_flex().id("mp-team-save").h(28).px(12).rounded(T.r.ctrl).items_center().cursor_pointer().text_size(T.text.sm).font_medium()
            .border_1().border_color(t.border).bg(t.surface).hover((s) => s.border_color(t.accent))
            .on_click((_e, cx) => cx.spawn(async (cx) => this.saveTeam(cx)))
            .child("Save as Team"))));
  }

  visible() { return this.spec.fields.filter((f) => !f.show || f.show(this.values)); }

  missing() {
    return this.visible().find((f) => {
      // Rows: one at least (unless optional), and no row that lacks a column it must have.
      if (f.type === "rows") {
        const list = this.values[f.key] ?? [];
        return (!f.optional && !list.length) || list.some((r) => f.columns.some((c) => !c.optional && !r[c.key]));
      }
      return !f.optional && f.type !== "multi" && f.type !== "species" && !String(this.values[f.key] ?? "").trim();
    });
  }

  submit(cx) {
    if (this.busy) return;
    // Opened by the tutorial: show how it works, never save anything.
    if (this.p.tour) { toast("Tutorial", "Nothing was saved — this was just a demo.", "info"); this.close(); return; }
    if (this.p.kind === "vm-import") return this.runImport(cx);
    if (this.spec?.ready?.(this.values) === false) return;
    const miss = this.missing();
    if (miss) { this.error = `Required: ${miss.label}`; cx.notify(); return; }
    this.busy = true; this.error = ""; cx.notify();
    // Task P30.SS1.SH1.T13: an answer's steps, for a proof run (decisions.js decStep).
    const step = (s) => { if (this.p.kind === "decision") modOf("decisions", () => import("./decisions.js")).then((m) => m.decStep(this.p.decision?.id ?? this.p.decision?.key, s)).catch(() => {}); };
    step("Record decision pressed");
    // Task P30.SS2.SH4.T4: the page shows it decided now, before the words are kept; taken back when they are not, or when the
    // dialog is closed before the save has it.
    const shown = this.p.kind === "decision" ? modOf("decisions", () => import("./decisions.js"))
      .then((m) => { const d = filledDecision(this.p.decision ?? {}); return m.showDecided(d, this.decisionPick(d), this.values.text); }).catch(() => null) : null;
    this.takeBack = () => { shown?.then((back) => back?.()); };
    cx.spawn(async (cx) => {
      let input = null;
      try { input = await this.keepWords(); step(`kept: ${input ?? "nothing to keep"}`); } catch (e) {
        step(`not kept: ${String(e?.message ?? e)}`);
        this.takeBack();
        this.busy = false;
        this.error = `Not saved on this computer, so nothing was sent (${String(e?.message ?? e)}). Your words are still here.`;
        cx.notify();
        return;
      }
      let err = null;
      // Task P30.SS1.SH1.T13 (message 30): an answer whose words are kept needs no open dialog. fleetctl takes about two
      // seconds to write it down; the page shows it decided at once, so the dialog goes after half a second and the answer ends
      // on its own, as work of no view (work of the dialog ends with it). One that fails then says so in a notice.
      const saved = (this.p.kind === "decision" && input ? freeTask(() => this.save(input)) : this.save(input))
        .then((e) => ({ err: e ?? null }), (e) => ({ err: String(e?.message ?? e) || "Could not save." }));
      if (this.p.kind === "decision" && input) {
        const soon = await Promise.race([saved, pause(ANSWER_DIALOG_MS).then(() => null)]);
        if (!soon) {
          step("the dialog closes; the answer goes on");
          const takeBack = this.takeBack;
          this.takeBack = null;
          freeTask(async () => {
            const late = (await saved).err;
            step(late ? `not saved: ${late}` : "saved");
            if (!late) { sentOk(input); return; }
            takeBack();
            sentFailed(input, late);
            await this.answerFailed(late);
          }).catch(() => {});
          this.clearDrafts();
          this.close();
          return;
        }
      }
      err = (await saved).err;
      step(err ? `not saved: ${err}` : "saved; the dialog closes");
      this.busy = false;
      if (err) {
        this.takeBack();
        // Kept and sent again by itself: the dialog closes; the Decisions page shows it waiting.
        if (input && inputState(input)?.input?.act && !TYPED_WRONG.test(err)) {
          sentFailed(input, err);
          if (this.p.kind === "decision") await this.answerFailed(err);
          else toast("Kept, not delivered yet", `${err}\nYour words are kept on this computer and sent again until they land.`, "error");
          this.clearDrafts();
          this.close();
          return;
        }
        if (input) sentSuperseded(input, `not done (${err}); the words stayed in the dialog`);
        this.error = err; cx.notify(); return;
      }
      if (input) sentOk(input);
      this.clearDrafts();
      this.close();
    });
  }

  // Task P30.SS2.SH5.T20: the notice of an answer that did not land says what its row says (decisions.js).
  async answerFailed(err) {
    const n = (await modOf("decisions", () => import("./decisions.js"))).answerNotice(err, this.p.decision?.fleet);
    toast(n.title, `${n.why} ${n.kept} ${n.next}`, n.waits ? "info" : "error");
  }

  // The owner's words in this dialog, kept before anything runs (task P10.SS1.SH1.T234): the input's id, or null when
  // the dialog takes none. Rejects when they could not be kept.
  async keepWords() {
    const v = this.values, p = this.p;
    if (p.tour || NOT_WORDS.has(p.kind)) return null;
    const fields = {};
    for (const f of this.visible()) if (WORD_TYPES.has(f.type) && String(v[f.key] ?? "").trim()) fields[f.key] = String(v[f.key]);
    for (const f of this.visible()) if (f.type === "rows" && v[f.key]?.length) fields[f.key] = v[f.key].map((r) => Object.values(r).filter(Boolean).join(": ")).join("\n");
    if (p.kind === "decision") {
      const d = filledDecision(p.decision ?? {});
      const pick = this.decisionPick(d);
      const chosen = pick === "__custom" ? "" : Array.isArray(pick) ? pick.join("; ") : String(pick ?? "");
      const words = String(v.text ?? "");
      if (!chosen && !words.trim()) return null;
      return keepInput({ kind: "decision", where: String(d.id ?? d.key ?? (d.task ? `task ${d.task}` : "")), project: d.spacedock ?? d.project ?? null, fleet: d.fleet ?? "local", title: d.title ?? d.prompt ?? null, choice: chosen || null, text: [chosen, words.trim()].filter(Boolean).join(". "), words, act: { type: "decision", decision: d, pick, text: words.trim() } });
    }
    if (!Object.keys(fields).length) return null;
    const slug = v.spacedock || p.project;
    if (p.kind === "message") {
      const text = String(v.text ?? "").trim();
      return keepInput({ kind: "message", where: slug ?? null, to: String(v.to || "all"), task: p.task ?? null, text, act: { type: "fleetctl", argv: sayArgv(slug, v.to, text, p.task) } });
    }
    const text = fields.text ?? Object.entries(fields).map(([k, x]) => `${k}: ${x}`).join("\n");
    return keepInput({ kind: `dialog:${p.kind}`, where: slug ?? null, text, fields });
  }
  // Where a field's draft is kept: the dialog's kind, what it is about (the decision, the task, the project), the field.
  draftKey(field) {
    const p = this.p;
    const about = p.kind === "decision" ? (p.decision?.id ?? p.decision?.key ?? (p.decision?.task ? `task-${p.decision.task}` : "")) : [p.project, p.task, p.machine].filter(Boolean).join("/");
    return `form:${p.kind}:${about}:${field}`;
  }
  clearDrafts() {
    for (const f of this.spec?.fields ?? []) if (WORD_TYPES.has(f.type)) clearDraft(this.draftKey(f.key));
  }
  // The decision dialog's choice as saveDecision takes it: one option's text, a list (check boxes), or "__custom".
  decisionPick(d) {
    const v = this.values;
    const texts = (d.options ?? []).map((o) => (o && typeof o === "object" ? o.text : o));
    return Array.isArray(v.choice) ? v.choice.map((i) => texts[Number(i)]).filter((x) => x != null) : v.choice === "__custom" || v.choice == null ? "__custom" : texts[Number(v.choice)] ?? "__custom";
  }

  // ---- vm-import: the text is parsed on every change (cached), previewed, then imported row by row.
  imp() {
    const text = this.values.text ?? "";
    const names = this.data.machines.map((m) => m.name).join(",");
    if (this._imp && this._imp.text === text && this._imp.names === names) return this._imp;
    if (this._imp && this._imp.text !== text) { this.results = {}; this.importDone = false; }
    const res = parseMachines(text);
    const projs = this.data.projects.filter((x) => !x.loose);
    for (const r of res.rows) {
      r.exists = this.data.machines.some((m) => m.name === r.name);
      r.slugs = []; r.unknown = [];
      for (const pr of r.projects) {
        const f = projs.find((x) => x.slug === pr || x.slug === slugify(pr) || slugify(x.name) === slugify(pr));
        if (f) r.slugs.push(f.slug); else r.unknown.push(pr);
      }
      const prev = this._imp?.rows.find((x) => x.name === r.name);
      r.on = prev ? prev.on : !r.error;
    }
    this._imp = { text, names, ...res };
    return this._imp;
  }
  willImport(r) { return r.on && !r.error && (!r.exists || Boolean(this.values.overwrite)); }

  async loadFile(path, cx) {
    const text = await readTextFile(path).catch(() => null);
    if (text == null) { this.error = `Cannot read ${path}`; cx.notify(); return; }
    this.inputs.text?.set_value(text);
    this.values.text = text; this.error = ""; cx.notify();
  }

  runImport(cx) {
    if (this.importDone) { this.close(); return; }
    const imp = this.imp();
    const todo = imp.rows.filter((r) => this.willImport(r));
    if (!todo.length) { this.error = imp.error || (imp.rows.length ? "Nothing selected to import." : "Paste machines or load a file."); cx.notify(); return; }
    if (demo()) { toast("Demo mode — nothing imported", `${todo.length} machine${todo.length > 1 ? "s" : ""} parsed`, "info"); return; }
    this.busy = true; this.error = ""; this.results = {}; cx.notify();
    cx.spawn(async (cx) => {
      let done = 0;
      for (const [i, r] of todo.entries()) {
        this.progress = `${i + 1}/${todo.length}`;
        this.results[r.name] = [null, "Adding…"]; cx.notify();
        const herdrP = isHerdrSlug(this.p.project);
        const res = await hp(["vm", "add", r.name], { p: (!herdrP && this.p.project) || undefined, host: r.host, user: r.user, port: r.port, os: r.os || undefined, desc: r.desc || undefined, sudo: r.sudo ? "on" : "off" }, 90000, r.password || undefined);
        if (!res.ok) { this.results[r.name] = [BAD, res.err || "Failed"]; cx.notify(); continue; }
        done++;
        const missed = [...r.unknown];
        if (herdrP) await setLocalAttach(this.p.project, r.name, true).catch(() => missed.push(this.p.project));
        for (const slug of r.slugs) if (!(await hp(["project", "attach", r.name], { p: slug })).ok) missed.push(slug);
        const trusted = res.out.split(/\r?\n/).pop().trim() === "trusted";
        this.results[r.name] = missed.length ? [WARN, `Added · no project ${missed.join(", ")}`]
          : !r.password ? [OK, "Added"] : trusted ? [OK, "Added · key installed"] : [WARN, "Added · key not installed"];
        cx.notify();
      }
      this.busy = false; this.progress = ""; this.importDone = true;
      this.data.machines = await loadMachines();
      toast(`Imported ${done} of ${todo.length} machines`, done < todo.length ? "Some rows failed, see the list." : "", done === todo.length ? "success" : "info");
      cx.notify();
    });
  }

  importLabel() {
    if (this.importDone) return "Done";
    if (this.busy) return `Importing ${this.progress ?? ""}…`;
    const k = this.imp().rows.filter((r) => this.willImport(r)).length;
    return k ? `Import ${k} machine${k === 1 ? "" : "s"}` : "Import";
  }

  importPanel(t) {
    const imp = this.imp();
    const n = imp.rows.length, exist = imp.rows.filter((r) => r.exists && !r.error).length;
    const res = this.results ?? {};
    const cell = (w, el, color) => (w ? div().w(w).flex_none() : div().flex_1()).min_w(0).truncate().text_size(T.text.xs).text_color(color ?? t.foreground).child(el);
    const tools = h_flex().pt(8).gap(8).items_center()
      .child(button(t, "mp-imp-load", "Load File…", (_e, cx) => cx.spawn(async (cx) => { const path = await pickFile(); if (path) await this.loadFile(path, cx); else if (path === "") { this.error = "No machines file in that folder (config, machines.csv, machines.json, machines.txt or hosts.txt)."; cx.notify(); } }), { small: true, iconName: "paperclip" }))
      .child(button(t, "mp-imp-ex", "Copy Example", (_e, cx) => cx.spawn(async (cx) => { const ok = await copyText(IMPORT_EXAMPLE, cx); toast(ok ? "Example copied" : "Copy failed", ok ? "CSV with every column" : "", ok ? "success" : "error"); }), { small: true, iconName: "copy" }))
      .child(div().flex_1())
      .when(Boolean(imp.format), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child(`${imp.format} · ${n} row${n === 1 ? "" : "s"}`)));
    if (!n) return v_flex().child(tools).when(Boolean(imp.error), (el) => el.child(div().pt(12).text_size(T.text.xs).text_color(BAD).child(imp.error)));
    const status = (r) => res[r.name] ? [res[r.name][0] ?? t.muted, res[r.name][1]]
      : r.error ? [BAD, r.error] : r.exists ? [this.values.overwrite ? WARN : t.dim, this.values.overwrite ? "Overwrite" : "Exists · skip"]
      : r.unknown.length ? [WARN, `New · no project ${r.unknown.join(", ")}`] : [OK, "New"];
    return v_flex().child(tools)
      .when(exist > 0, (el) => el.child(h_flex().pt(12).gap(8).items_center()
        .child(switchEl(t, "mp-imp-ow", Boolean(this.values.overwrite), (cx) => { this.values.overwrite = !this.values.overwrite; cx.notify(); }, this.busy))
        .child(div().text_size(T.text.sm).text_color(this.values.overwrite ? t.foreground : t.muted).child(`Overwrite existing (${exist})`))))
      .child(v_flex().mt(12).rounded(T.r.panel).border_1().border_color(t.border).overflow_hidden()
        .child(h_flex().h(28).px(12).gap(6).items_center().bg(t.raised)
          .child(div().w(16).flex_none())
          .child(cell(104, "Name", t.dim)).child(cell(0, "Host", t.dim)).child(cell(64, "User", t.dim)).child(cell(36, "Port", t.dim))
          .child(cell(30, "Pass", t.dim)).child(cell(30, "Sudo", t.dim)).child(cell(70, "Projects", t.dim)).child(cell(112, "Status", t.dim)))
        .child(scrollY("mp-imp-rows", v_flex().max_h(230)
          .children(imp.rows.map((r, i) => {
            const [sc, st] = status(r);
            const can = !r.error && !this.busy && !this.importDone;
            return h_flex().id(`mp-imp-r-${i}`).flex_none().h(28).px(12).gap(6).items_center().border_t_1().border_color(t.border)
              .when(!this.willImport(r) && !res[r.name], (el) => el.opacity(0.55))
              .child(h_flex().id(`mp-imp-on-${i}`).flex_none().size(16).rounded(T.r.chip).items_center().justify_center().when(can, (el) => el.cursor_pointer())
                .border_1().border_color(r.on && !r.error ? t.accent : t.input).bg(r.on && !r.error ? t.accent : clear)
                .on_click((_e, cx) => { if (can) { r.on = !r.on; cx.notify(); } })
                .when(r.on && !r.error, (el) => el.child(iconEl("check", t.accent_foreground, 11))))
              .child(cell(104, r.name)).child(cell(0, r.host, t.muted)).child(cell(64, r.user || "—", t.muted)).child(cell(36, r.port, t.muted))
              .child(cell(30, r.password ? "•••" : "—", t.dim)).child(cell(30, r.sudo ? "yes" : "no", r.sudo ? t.foreground : t.dim))
              .child(cell(70, r.projects.join(", ") || "—", t.muted))
              .child(div().w(112).flex_none().min_w(0).truncate().text_size(T.text.xs).text_color(sc).tooltip(st).child(st));
          })), { grow: false })));
  }

  async resolveSpacedock() {
    const slug = this.values.spacedock || this.p.project;
    if (this.data.project && (!slug || this.data.project.slug === slug)) return this.data.project;
    if (slug) {
      const loaded = await loadProject(slug);
      if (loaded) { this.data.project = loaded; return loaded; }
    }
    return this.data.projects?.[0] ?? null;
  }

  // Returns an error message or null.
  // `input`: the owner input keepWords() kept, carried to fleetctl where it can be (`say`/`answer --input`).
  async save(input = null) {
    const v = this.values, p = this.p, slug = v.spacedock || p.project;
    const s = (k) => String(v[k] ?? "").trim();
    const own = declared(p.kind);
    if (own?.save) return own.save(this, input);
    switch (p.kind) {
      case "project-new": {
        const path = s("path");
        const fleet = v.fleet || "local";
        const before = new Set((await listProjects()).map((x) => x.slug));
        const r = await fleetctlFor(fleet, ["commission", path]);
        if (!r.ok) return r.err;
        // fleetctl commissions the git repository the folder is in. A folder inside a repository that is a
        // spacedock already changes nothing (task 166: the form said "Commissioned" and nothing was made).
        const already = /^no changes: (.+?) is already commissioned\r?$/m.exec(String(r.out ?? ""));
        if (already && !samePath(already[1].trim(), path)) return `Nothing was commissioned: ${path} is inside the repository ${already[1].trim()}, which is a spacedock already. Give the repository's own folder, or make ${path} a git repository first (git init).`;
        clearSpacedockCache();
        const list = await listProjects();
        const mine = list.filter((x) => x.fleet === fleet);
        // The typed path may differ from the registered one (separators, case, trailing slash, relative form):
        // compare normalised, then fall back to the one spacedock that was not there before.
        // Never another spacedock in its place (task 166: the first one in the list, FleetCommand, was opened).
        const match = mine.find((x) => samePath(x.path, path)) ?? mine.find((x) => !before.has(x.slug));
        if (match) selectProject(match.slug, "overview");
        else toast("Commissioned", `${path} is a spacedock now; it shows in the list at the next refresh.`, "success");
        showCenter("mp-view");
        return null;
      }
      case "decision": {
        // The same options the dialog shows (filledDecision tops them up to 2 or more), so an index picks right.
        const d = filledDecision(p.decision ?? {});
        return (await modOf("decisions", () => import("./decisions.js"))).saveDecision(d, this.decisionPick(d), s("text"), input);
      }
      case "project-edit": {
        const sd = await this.resolveSpacedock();
        if (!sd) return "Spacedock not found.";
        const nextName = s("name");
        const r = await fleetctlFor(sd.fleet, ["spacedock", "set", sd.name], {
          name: nextName && nextName !== sd.name ? nextName : undefined,
          desc: s("desc"),
        });
        if (!r.ok) return r.err;
        if (nextName && nextName !== sd.name) {
          clearSpacedockCache();
          renameSelection(sd.slug ?? spacedockSlug(sd.fleet, sd.name), spacedockSlug(sd.fleet, nextName));
        }
        return null;
      }
      case "vm-add": {
        const name = s("name");
        const herdrP = isHerdrSlug(slug);
        const r = await hp(["vm", "add", name], { p: herdrP ? undefined : slug, host: s("host"), user: s("user"), port: s("port") || "22", desc: s("desc") || undefined, sudo: v.sudo ? "on" : "off" }, 90000, v.password);
        if (!r.ok) return r.err;
        // Same slug rules as hp (Polish letters mapped, everything else to "-").
        const map = { ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z" };
        const real = [...name.toLowerCase()].map((c) => map[c] ?? c).join("").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";
        if (herdrP) await setLocalAttach(slug, real, true);
        // No key yet: install it right away in the machine's view (password typed once there).
        if (r.out.includes("needs-trust")) installKey(real);
        else { toast(`Machine ${real} is ready`, "Key-based login works.", "success"); if (!slug) openVm(real); }
        return null;
      }
      case "editor-custom": {
        const command = s("command");
        if (!command) return "Type the command that starts the editor.";
        const ok = await (await modOf("editorpick", () => import("./editorpick.js"))).chooseEditor(p.machine, { command, kind: v.kind === "gui" ? "gui" : "terminal" });
        return ok ? null : "Could not save the editor.";
      }
      case "vm-edit": {
        const r = await hp(["vm", "set", p.machine], { host: s("host"), port: s("port"), user: s("user"), desc: s("desc") });
        return r.ok ? null : r.err;
      }
      case "vm-sudo": {
        const r = await hp(["vm", "sudo", p.machine], { user: s("user") }, 60000, v.password);
        if (r.ok) toast(`Sudo saved for ${p.machine}`, `Agents: hp sudo ${p.machine} "…"`, "success");
        return r.ok ? null : r.err;
      }
      case "secret-answer": {
        const r = await answerWithValue(p.request, String(v.value ?? "").replace(/\r?\n$/, ""));
        return r.ok ? null : r.err;
      }
      case "vm-password": {
        const r = await hp(["vm", "password", p.machine], {}, 60000, v.password);
        return r.ok ? null : r.err;
      }
      case "vm-attach": {
        for (const m of v.machines ?? []) {
          if (String(slug).startsWith("herdr-")) { await (await modOf("lib", () => import("./lib.js"))).setLocalAttach(slug, m, true); continue; }
          const r = await hp(["project", "attach", m], { p: slug });
          if (!r.ok) return r.err;
        }
        return null;
      }
      case "assimilation": {
        // Task P8.SS1.SH1.T65: `fleetctl assimilation new`; no confirmation step and no refusal check (ADR 0001).
        const sp = this.spec.fields.find((f) => f.type === "species");
        const built = newAssimilationArgs({ species: this.speciesValues(sp), understand: v.understand, outcome: v.outcome, project: v.project, newProject: v.newProject });
        if (built.error) return built.error;
        if (assimFixtureOn()) { toast("Sample data", "Nothing was sent: the Assimilations view shows the sample set.", "info"); return null; }
        const r = await fleetctl(built.args, {}, 180000);
        if (!r.ok) return r.err || "The Assimilation could not be started.";
        const made = r.json ?? null;
        toast("Assimilation started", `${built.args.filter((_x, i, a) => a[i - 1] === "--species").length} Species · ${v.project === "__new" ? v.newProject : v.project}`, "success");
        await loadAssimilations({ force: true }).catch(() => {});
        openAssimilations(made?.id && made?.project ? `local:${made.project}:${made.id}` : null);
        return null;
      }
      case "bug-report": {
        if (demo()) { toast("Demo mode", "No bug was reported.", "info"); return null; }
        const sd = await this.resolveSpacedock();
        const problem = reportProblem(sd, v);
        if (problem) return problem;
        const c = reportCall(sd, v);
        const r = await fleetctlFor(c.fleet, c.positional, c.options, 60000);
        if (!r.ok) return r.err || "The bug could not be reported.";
        const b = r.json ?? {};
        toast(`Bug ${b.id ?? ""} reported`.replace("  ", " "), b.task ? `Its Intake is ${b.task}` : sd.name, "success");
        bugsChanged();
        openBugs();
        return null;
      }
      case "task-add": {
        if (this.p.tour || demo()) { toast("Demo mode", "Nothing was created.", "info"); return null; }
        const sd = await this.resolveSpacedock();
        const r = await createTaskInSpacedock(sd, v, { epic: this.p.epic, parent: this.p.parent });
        if (r.ok && r.epic) toast(`${DEFAULT_LABELS.epic} created`, `${r.id} in ${sd.name}`, "success");
        return r.ok ? null : r.err;
      }
      case "task-assign": {
        const r = await hp(["task", "assign", String(p.task)], { p: slug, as: "ty", for: v.for });
        return r.ok ? null : r.err;
      }
      case "agent-new": {
        if (this.p.tour || demo()) { toast("Demo mode", "Nothing was created.", "info"); return null; }
        const sd = await this.resolveSpacedock();
        const r = await createAgentInSpacedock(sd, v, this.teamAgents);
        if (!r.ok) return r.err;
        const project = await loadProject(sd.slug);
        const goal = s("goal");
        if ((v.mode ?? "single") === "team") {
          for (const a of r.joined) startAgent(project ?? sd, a, `${a.prompt || `Your role: ${a.role || "team member"}. ${COMMON_PROMPT}`}${goal ? ` Team goal: ${goal}` : ""} Team: ${r.joined.map((x) => `${x.name} (${x.role})`).join(", ")}.`);
          toast(`${(this.allTeams().find((x) => x.id === this.teamId) ?? {}).name ?? "Team"} launched`, r.joined.map((a) => a.name).join(", "), "success");
        } else if (r.joined[0]) {
          startAgent(project ?? sd, r.joined[0], goal);
        }
        if (sd.local !== false) showCenter("mp-terms");
        return null;
      }
      case "message": {
        const r = await say(slug, v.to, s("text"), p.task, undefined, undefined, undefined, input);
        return r.ok ? null : r.err;
      }
      case "loose-agent": {
        // A loose agent is an engine project of its own (loose: yes, slug agent-<name>) with one agent.
        const name = s("name");
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) return "Name: letters, digits, - and _ (it is also the agent's handle, @name).";
        if (demo()) { toast("Demo mode", "Nothing was created.", "info"); return null; }
        const on = Object.entries(this.access ?? {}).filter(([, a]) => a.on).map(([n]) => n);
        const r = await hp(["project", "new", looseSlug(name)], { loose: "yes", desc: s("role") || undefined, machines: on.length ? on.join(",") : undefined });
        if (!r.ok) return r.err;
        const lslug = r.out.split(/\r?\n/).pop().trim();
        const j = await hp(["agent", "join", name], { p: lslug, role: s("role") || undefined, app: v.app, risk: "balanced", ...accessArgs(this.access) });
        if (!j.ok) return `The agent's project was made (${lslug}) but the agent was not added: ${j.err}`;
        const missed = [];
        for (const c of v.creds ?? []) if (!(await hp(["secret", "share", c], { p: lslug })).ok) missed.push(c);
        selectProject(lslug, "overview");
        showCenter("mp-view");
        toast(`Created ${name}`, missed.length ? `Not shared: ${missed.join(", ")}. Write to it in the chat to start it.` : "Write to it in the chat to start it.", missed.length ? "info" : "success");
        return null;
      }
      case "project-secrets": {
        if (!isEngineProject(slug)) return engineRefusal(slug);
        if (demo()) { toast("Demo mode", "Nothing was changed.", "info"); return null; }
        const want = new Set(v.creds ?? []);
        const fails = [];
        const all = await loadSecrets();
        // fleetctl shares a token with each agent of the spacedock: with no agent nothing would be shared,
        // and Save used to close as if it had been (plan task 156).
        const adding = all.some((x) => want.has(x.name) && !(x.projects ?? []).includes(slug));
        if (adding && !((await this.resolveSpacedock())?.agents ?? []).length) return "This spacedock has no agents yet. A token is shared with its agents: add an agent first, then share the token.";
        for (const x of all) {
          const has = (x.projects ?? []).includes(slug);
          if (want.has(x.name) === has) continue;
          const r = await hp(["secret", want.has(x.name) ? "share" : "unshare", x.name], { p: slug });
          if (!r.ok) fails.push(`${x.name}: ${r.err}`);
        }
        return fails.length ? fails.join("\n") : null;
      }
      case "snippet": {
        const title = s("title"), text = String(v.text ?? "");
        if (!title && !text.trim()) return "Write a title or some content.";
        const { changeClips } = await modOf("clipboard", () => import("./clipboard.js"));
        const now = new Date().toISOString(), e = p.edit;
        const item = { id: e?.id ?? `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind: v.kind ?? "prompt", title, text, pinned: Boolean(e?.pinned), updated: now };
        const ok = await changeClips((all) => (e && all.some((x) => x.id === e.id) ? all.map((x) => (x.id === e.id ? { ...x, ...item } : x)) : [item, ...all]));
        if (!ok) return "Could not save the clipboard file (clipboard.json in the fleet home); try again.";
        setShared("mp.clipsAt", Date.now()); // the Clipboard view reloads on it
        return null;
      }
      case "source-add":
      case "source-edit": {
        const sd = await this.resolveSpacedock();
        const fleetOpts = sd && !isLocalFleet(sd.fleet) ? { fleet: sd.fleet } : {};
        // "machine:/path deployed service" lines -> --vm a,b and --deployed c#service,d
        const plain = [], deployed = [];
        for (const line of s("vms").split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
          const [loc, flag, svc] = line.split(/\s+/);
          if (flag === "deployed") deployed.push(svc ? `${loc}#${svc}` : loc); else plain.push(loc);
        }
        const remote = ["github", "gitlab", "bitbucket", "other-remote"].includes(v.kind);
        const opts = { ...fleetOpts, spacedock: sd?.name ?? slug, kind: v.kind, url: remote ? s("url") : "", branch: s("branch") || "main", secret: remote ? (v.secret ?? "") : "", local: s("local") };
        // fleetctl source takes --vm <machine:/path> only: omitted when no path is given, and a "deployed" mark has no option.
        const vmPaths = [...plain, ...deployed.map((d) => d.split("#")[0])];
        if (vmPaths.length) opts.vm = vmPaths.join(",");
        const r = p.kind === "source-add" ? await hp(["source", "add", s("name")], opts) : await hp(["source", "set", p.source.name], opts);
        return r.ok ? null : r.err;
      }
    }
    return null;
  }

  // ---- task-add: compact layout. 11px dim labels above fields, 8 px label gap, 12 px between fields.
  dropdown(t, f, w) {
    const key = f.key, open = this.menu === key;
    const cur = f.choices.find(([v]) => v === this.values[key]) ?? f.choices[0];
    return Popover.new(`mp-f-dd-${key}`).anchor("top_left").open(open)
      .on_open_change((o, cx) => { this.menu = o ? key : null; cx.notify(); })
      .trigger(h_flex().id(`mp-f-ddt-${key}`).w(w).h(T.h.input).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).cursor_pointer()
        .border_1().border_color(open ? t.accent : t.input).bg(t.background).text_size(T.text.sm)
        .child(div().flex_1().min_w(0).truncate().text_color(this.values[key] ? t.foreground : t.muted).child(cur?.[2] ?? cur?.[1] ?? ""))
        .child(iconEl("chevron-down", t.dim, 11)))
      .content(v_flex().id(`mp-f-ddl-${key}`).w(Math.max(w, 200)).max_h(240).overflow_y_scroll().py(T.sp.xs).mt(T.sp.xs).rounded(T.r.panel).bg(t.popover).border_1().border_color(t.border).shadow_md()
        .children(f.choices.map(([val, text]) => h_flex().id(`mp-f-dd-${key}-${val || "none"}`).h(T.h.rowDense).mx(T.sp.xs).px(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
          .text_size(T.text.sm).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            this.values[key] = val;
            this.menu = null;
            if (key === "spacedock" && val) {
              this.values.parent = "";
              cx.spawn(async (cx) => { this.data.project = await loadProject(val); this.spec = spec(this.p, this.data); cx.notify(); });
            }
            cx.notify();
          })
          .child(div().flex_1().min_w(0).truncate().child(text))
          .child(this.values[key] === val ? iconEl("check", t.accent, 12) : div().w(12)))));
  }
  taskAdd(t, fixed) {
    const F = Object.fromEntries(this.spec.fields.map((f) => [f.key, f]));
    const lab = (text) => div().pb(T.sp.sm).text_size(T.text.xs).font_medium().text_color(t.muted).child(text);
    const block = (text, control) => v_flex().min_w(0).child(lab(text)).child(control);
    const box = (key, el) => el.w_full().px(T.sp.md).rounded(T.r.ctrl).border_1().border_color(this.focusedKey === key ? t.accent : t.input)
      .bg(t.background).text_size(T.text.sm).text_color(t.foreground);
    const seg = (key) => segmented(t, `mp-f-seg-${key}`, F[key].choices, this.values[key], (cx, x) => { this.values[key] = x; cx.notify(); }, { compact: true });
    const more = Boolean(this.moreOpen);
    const extra = [this.values.parent, this.values.machine, String(this.values.after ?? "").trim(), this.values.source].filter(Boolean).length;
    const inEpic = this.p.epic != null ? (this.data.project?.tasks ?? []).find((x) => String(x.id) === String(this.p.epic)) ?? { id: this.p.epic, title: "" } : null;
    const isEpic = !inEpic && this.values.kind === "epic";
    const lead = leadOf(this.data.project);
    return v_flex().id("mp-form-body").px(24).pt(fixed ? 0 : T.sp.lg).gap(T.sp.lg)
      .when(Boolean(F.spacedock?.choices?.length), (el) => el.child(block("Spacedock", this.dropdown(t, F.spacedock, 260))))
      // Task / Planet switch (compact, top)
      .when(!inEpic, (el) => el.child(h_flex().gap(T.sp.md).items_center()
        .child(segmented(t, "mp-f-seg-kind", F.kind.choices, this.values.kind ?? "task", (cx, x) => {
          this.values.kind = x;
          if (x === "epic" && lead && !fixed && this.values.for === "team") { this.forBeforeEpic = this.values.for; this.values.for = "@lead"; }
          if (x === "task" && this.forBeforeEpic) { this.values.for = this.forBeforeEpic; this.forBeforeEpic = null; }
          cx.notify();
        }, { compact: true }))))
      .when(Boolean(inEpic), (el) => el.child(h_flex().gap(T.sp.sm).items_center().text_size(T.text.sm)
        .child(div().flex_none().w(3).h(14).rounded(2).bg(OK))
        .child(div().flex_none().text_size(T.text.xs).font_medium().text_color(OK).child("EPIC"))
        .child(div().min_w(0).truncate().text_color(t.muted).child(`#${inEpic.id} ${inEpic.title}`))))
      // Fixed by the context (Assign Task on an agent): a quiet line instead of a picker.
      .when(Boolean(fixed), (el) => el.child(h_flex().gap(T.sp.xs).text_size(T.text.sm)
        .child(div().text_color(t.dim).child("for")).child(div().text_color(t.muted).font_medium().child(String(fixed)))))
      .child(block("Title", box("title", Input.new(this.inputs.title)).h(T.h.input)))
      .child(block("Description", box("desc", Textarea.new(this.inputs.desc)).py(T.sp.sm)))
      .child(h_flex().gap(T.sp.lg).items_start()
        // A task's agent only where the engine can assign one (fleetctl: a Commander takes a Task by dispatch).
        .when(!fixed && (isEpic || engineHas("task", "assign")), (el) => el.child(block(isEpic ? "Lead" : "Agent", this.dropdown(t, F.for, isEpic ? 200 : 140)).flex_none()))
        .child(block("Priority", seg("priority")).flex_none())
        .when(!isEpic, (el) => el.child(block("Column", seg("status")).flex_none())))
      .when(!isEpic, (el) => el.child(v_flex()
        .child(h_flex().id("mp-f-more").h(T.h.btnSm).gap(T.sp.xs).items_center().cursor_pointer().text_size(T.text.xs).text_color(t.muted)
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { this.moreOpen = !more; cx.notify(); })
          .child(iconEl(more ? "chevron-down" : "chevron-right", t.dim, 11))
          .child("More options")
          .when(!more && extra > 0, (el) => el.child(div().text_color(t.dim).child(`· ${extra} set`))))
        .when(more, (el) => el.child(h_flex().pt(T.sp.md).gap(T.sp.lg).items_start()
          .when(Boolean(F.parent), (e) => e.child(block(DEFAULT_LABELS.sprint, this.dropdown(t, F.parent, 140)).flex_none()))
          .child(block("Waits for", box("after", Input.new(this.inputs.after)).h(T.h.input)).w(120).flex_none())
          .child(block("Source", this.dropdown(t, F.source, 140)).flex_none())))))
      .when(Boolean(this.error), (el) => el.child(div().text_size(T.text.xs).text_color(t.blocked ?? BAD).whitespace_normal().child(this.error)));
  }

  render() {
    if (this.wiz) return this.wiz.render();
    const t = theme();
    const sp = this.spec;
    // Design previews only (dev bridge): shared "mp.devFormMore" = { at } opens "More options" of New Task.
    const dfm = shared("mp.devFormMore");
    if (this.p.kind === "task-add" && dfm && dfm.at !== this.dfmAt && Date.now() - dfm.at < 15000) { this.dfmAt = dfm.at; this.moreOpen = true; }
    // One field rhythm for every dialog (Primer FormControl / Geist): 11px medium label, 6px gap, 28px control.
    // A decision's question and reasons can be selected and copied (task P4.SS1.SH1.T8).
    const deciding = this.p.kind === "decision";
    const where = { root: this.p.decision?.path ?? "", fleet: this.p.decision?.fleet ?? "local" };
    const picks = (part, text, look) => selectable(t, `mp-sel-f-${part}`, text, { ...where, ...look });
    const label = (f) => {
      const text = f.labelFn ? f.labelFn(this.values) : f.label;
      const el = div().pt(T.sp.lg).pb(T.sp.sm).text_size(T.text.xs).font_medium().text_color(t.muted);
      return deciding ? el.child(picks(`label-${f.key}`, text, { size: T.text.xs, color: t.muted, weight: 500 })) : el.child(text);
    };
    // Every choice chip is one control height (26), the Engine chips too (icon + label).
    const chip = (f, val, text, on, onClick, check) => h_flex().id(`mp-ch-${f.key}-${val || "none"}`).h(T.h.btnSm).px(f.big ? T.sp.lg : T.sp.md).gap(6).rounded(T.r.ctrl)
      .items_center().cursor_pointer().text_size(f.big ? T.text.sm : T.text.xs).font_medium()
      .border_1().border_color(on ? t.accent : t.border).bg(on ? t.selected : clear).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { onClick(); cx.notify(); })
      .when(f.big, (el) => el.child(iconEl(f.key === "app" ? engineOf(val).glyph : val === "codex" ? "terminal" : "bot", on ? t.accent : t.dim, T.icon.row)))
      .child(text)
      .when(Boolean(check && on), (el) => el.child(iconEl("check", t.accent, 12)));
    const field = (f) => {
      const type = f.type ?? "text";
      let control;
      if (type === "team") {
        return v_flex().child(label(f)).child(this.teamEditor(t));
      }
      if (type === "species") return v_flex().child(label(f)).child(this.speciesEditor(t, f));
      if (type === "rows") return v_flex().child(label(f)).child(this.rowsEditor(t, f));
      if (type === "custom") return f.draw(this, t);
      // A long note (a decision's Why) scrolls in a box of its own, so the drop-down above it and the text box
      // and buttons below it stay on screen (task P8.SS1.SH1.T70: a long Why pushed Record decision off the dialog).
      if (type === "note") {
        const body = div().max_h(NOTE_MAX_H).pr(T.sp.lg).text_size(T.text.sm).line_height(`${T.lh.base}px`).text_color(t.foreground).whitespace_normal()
          .child(deciding ? picks(`note-${f.key}`, f.text ?? "", { line: T.lh.base }) : f.text ?? "");
        // The paths and links of the question and its reasons, under the box.
        const links = deciding ? refLinks(t, "mp-sel-f", [this.p.decision?.title, f.text], where) : null;
        return v_flex().child(label(f)).child(scrollY(`mp-f-note-${f.key}`, body, { grow: false })).when(Boolean(links), (el) => el.child(links));
      }
      if (type === "import") return this.importPanel(t);
      if (type === "access") {
        return v_flex().child(label(f)).child(accessEditor(t, this.access ?? {}, this.data.machines, "mp-f-acc"));
      }
      if (type === "switch") {
        const on = Boolean(this.values[f.key]);
        return h_flex().pt(12).gap(8).items_center()
          .child(switchEl(t, `mp-f-sw-${f.key}`, on, (cx) => { this.values[f.key] = !this.values[f.key]; cx.notify(); }))
          .child(div().text_size(T.text.sm).text_color(on ? t.foreground : t.muted).child(f.label));
      }
      if (type === "seg") {
        const val = this.values[f.key];
        return v_flex().child(label(f))
          .child(h_flex().child(segmented(t, `mp-f-seg-${f.key}`, f.choices, val, (cx, x) => { this.values[f.key] = x; cx.notify(); }, { dots: f.dots })))
          .when(Boolean(f.hint), (el) => el.child(div().pt(T.sp.xs).text_size(T.text.xs).text_color(t.dim).truncate().child(f.hint(val))));
      }
      if (type === "choice" && f.dropdown) {
        control = this.dropdown(t, f, 430);
      } else if (type === "choice") {
        control = h_flex().flex_wrap().gap(6).children(f.choices.map(([val, text]) => chip(f, val, text, this.values[f.key] === val, () => { this.values[f.key] = val; })));
      } else if (type === "multi") {
        const set = new Set(this.values[f.key] ?? []);
        control = f.choices.length
          ? h_flex().flex_wrap().gap(6).children(f.choices.map(([val, text]) => chip(f, val, text, set.has(val), () => {
            if (set.has(val)) set.delete(val); else set.add(val);
            this.values[f.key] = [...set];
          }, true)))
          : div().text_size(T.text.xs).text_color(t.dim).child("None available");
      } else {
        const focused = this.focusedKey === f.key;
        const el = type === "textarea" ? Textarea.new(this.inputs[f.key]) : Input.new(this.inputs[f.key]);
        control = el.w_full().when(type !== "textarea", (e) => e.h(T.h.input)).px(T.sp.md).py(type === "textarea" ? T.sp.sm : 0).rounded(T.r.ctrl).border_1()
          .border_color(focused ? t.accent : t.input).bg(t.background).text_size(T.text.sm).text_color(t.foreground);
      }
      return v_flex().child(label(f)).child(control);
    };
    // Header and buttons stay put; only the fields scroll when the dialog is tall.
    const tall = this.p.kind === "agent-new" || this.p.kind === "bug-report" || Boolean(declared(this.p.kind)?.tall);
    const compact = this.p.kind === "task-add";
    const fixedFor = compact && this.p.for ? this.p.for : null;
    return v_flex().id("mp-form").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.close(); cx.stop_propagation(); } })
      .when(this.p.kind === "vm-import", (el) => el.on_drop((e, cx) => { const path = e.paths?.[0]; if (path) cx.spawn(async (cx) => this.loadFile(path, cx)); }))
      .w_full().when(tall, (el) => el.h_full()).rounded(T.r.dialog).bg(t.popover).text_color(t.foreground)
      .child(h_flex().flex_none().px(24).pt(16).pb(4).gap(8).items_center()
        .child(div().flex_none().text_size(T.text.lg).font_semibold().child(compact && this.values.kind === "epic" && this.p.epic == null ? `New ${DEFAULT_LABELS.epic}` : compact && this.p.epic != null ? `New Task in ${DEFAULT_LABELS.epic}` : sp.title))
        .child(div().flex_1())
        .when(this.p.kind === "vm-add", (el) => el.child(h_flex().id("mp-f-import").h(24).px(8).gap(4).rounded(T.r.ctrl).items_center().cursor_pointer()
          .text_size(T.text.xs).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => { this.close(); openForm("vm-import", this.p.project ? { project: this.p.project } : {}); })
          .child(iconEl("layers", null, 12)).child("Import from File"))))
      .child(compact ? this.taskAdd(t, fixedFor) : ((body) => (tall ? scrollY("mp-form-body", body) : body.id("mp-form-body")))(v_flex().px(24)
        .children(this.visible().reduce((out, f, i, all) => {
          // `join: width` puts a field next to the previous one (Host + Port).
          if (f.join && i > 0) out[out.length - 1] = h_flex().gap(8).child(field(all[i - 1]).flex_1().min_w(0)).child(field(f).w(f.join).flex_none());
          else out.push(field(f));
          return out;
        }, []))
        .when(Boolean(this.error), (el) => el.child(div().mt(12).pl(T.sp.md).py(T.sp.xs).border_l_2().border_color(t.blocked ?? BAD).text_size(T.text.xs).text_color(t.blocked ?? BAD).whitespace_normal().child(this.error)))))
      // Footer: key hints left (Enter submits from any one-line field, Esc cancels), buttons right.
      .child(h_flex().flex_none().px(24).pt(T.sp.xl).pb(T.sp.xl).gap(T.sp.md).items_center().when(tall, (el) => el.border_t_1().border_color(t.border).mt(12))
        .child(h_flex().flex_1().min_w(0).gap(T.sp.xs).items_center().text_size(T.text.xs).text_color(t.dim)
          .child(kbd(t, "Enter")).child(div().pr(T.sp.md).child("submit")).child(kbd(t, "Esc")).child(div().child("cancel")))
        .child(button(t, "mp-f-cancel", "Cancel", () => this.close()))
        .child(button(t, "mp-f-ok", this.p.kind === "vm-import" ? this.importLabel() : this.busy ? "Working…" : compact && this.values.kind === "epic" && this.p.epic == null ? "Create Epic" : sp.submit, (_e, cx) => this.submit(cx), { primary: true, disabled: sp.ready?.(this.values) === false })));
  }
}

// Machine access editor: per machine "Access" and "Sudo" (sudo only where the machine has it on).
export function accessArgs(access) {
  const names = Object.keys(access ?? {});
  const on = names.filter((n) => access[n].on);
  return { machines: on.length === names.length ? "" : on.join(","), sudo: on.filter((n) => access[n].sudo).join(",") };
}
// Risk levels of an agent (agents.json "risk"; hp enforces them): [value, label, one-line meaning, color].
export const RISKS = [
  ["careful", "Careful", "Asks before pushing to main or running risky commands", OK],
  ["balanced", "Balanced", "Asks only on production machines", "#8aa4c8"],
  ["autonomous", "Autonomous", "Deploys and merges on its own", WARN],
];
export const riskOf = (a) => {
  const r = a?.risk;
  if (r === "low" || r === "careful") return "careful";
  if (r === "high" || r === "autonomous") return "autonomous";
  return "balanced";
};
// Text segmented control, 28 px. choices: [[value, label]]; onPick(cx, value).
// dots: { value: color } puts a status dot before the selected label; tips: { value: tooltip }.
export function segmented(t, id, choices, value, onPick, { dots = null, tips = null, compact = false } = {}) {
  // What was picked since this was drawn: B and then A again, before the next draw, picks A (task P30.SS2.SH1.T14).
  let now = value;
  return h_flex().id(id).flex_none().h(T.h.btn).p(T.sp.xxs).gap(T.sp.xxs).rounded(T.r.ctrl).items_center().bg(t.raised)
    .children(choices.map(([val, text]) => {
      const on = value === val;
      return h_flex().id(`${id}-${val || "none"}`).h(T.h.btn - 2 * T.sp.xxs).px(compact ? T.sp.sm : T.sp.md).gap(T.sp.sm).rounded(T.r.chip).items_center().cursor_pointer()
        .text_size(T.text.xs).font_medium().text_color(on ? t.foreground : t.muted).bg(on ? t.background : clear)
        .when(!on, (el) => el.hover((s) => s.text_color(t.foreground)))
        .when(Boolean(tips?.[val]), (el) => el.tooltip(tips[val]))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { if (on && now === val) return; now = val; onPick(cx, val); })
        .when(Boolean(on && dots?.[val]), (el) => el.child(div().size(T.dot).rounded_full().bg(dots[val])))
        .child(text);
    }));
}
// Risk switch (agent detail header): short labels, the meaning as a tooltip. onPick(cx, value).
export function riskSeg(t, id, value, onPick) {
  return segmented(t, id, RISKS.map((r) => [r[0], r[1]]), value, onPick,
    { dots: Object.fromEntries(RISKS.map((r) => [r[0], r[3]])), tips: Object.fromEntries(RISKS.map((r) => [r[0], r[2]])) });
}
export function switchEl(t, id, on, onToggle, disabled) {
  return h_flex().id(id).flex_none().w(34).h(20).rounded(T.r.panel).p(2).cursor_pointer().items_center()
    .bg(on ? t.accent : t.input).when(Boolean(disabled), (el) => el.opacity(0.4))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { if (!disabled) onToggle(cx); })
    .child(div().size(16).rounded_full().bg(on ? t.accent_foreground : t.surface).when(on, (el) => el.ml(12)));
}
export function accessEditor(t, access, machines, idp, onChange) {
  const names = Object.keys(access);
  if (!names.length) return div().text_size(T.text.xs).text_color(t.dim).child("This project has no machines yet.");
  return v_flex().rounded(T.r.panel).border_1().border_color(t.border).overflow_hidden()
    .child(h_flex().h(28).px(12).gap(8).items_center().bg(t.raised).text_size(T.text.xs).text_color(t.dim)
      .child(div().flex_1().child("Machine")).child(div().w(46).flex_none().child("Access")).child(div().w(36).flex_none().child("Sudo")))
    .children(names.map((n, i) => {
      const a = access[n];
      const m = (machines ?? []).find((x) => x.name === n);
      const sudoAvail = Boolean(m?.sudo);
      return h_flex().id(`${idp}-${i}`).h(36).px(12).gap(8).items_center().border_t_1().border_color(t.border).tooltip(n)
        .child(tile(n, { kind: "vm", size: 18 }))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(a.on ? t.foreground : t.muted).child(n))
        .child(div().w(46).flex_none().child(switchEl(t, `${idp}-on-${i}`, a.on, (cx) => { a.on = !a.on; if (!a.on) a.sudo = false; onChange?.(cx); cx.notify(); })))
        .child(div().w(36).flex_none().tooltip(sudoAvail ? "Let this agent use sudo here" : "Sudo is off for this machine")
          .child(switchEl(t, `${idp}-su-${i}`, a.sudo, (cx) => { a.sudo = !a.sudo; if (a.sudo) a.on = true; onChange?.(cx); cx.notify(); }, !sudoAvail)));
    }));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./form.js";
import { DEFAULT_LABELS } from "./planmodel.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("form", SELF_MOD);
