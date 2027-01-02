// The Register a project form (spec part 4.3; task P36.SS12.SH1.T1): the machines' list, the GitHub list with its age
// and Read again, and a box for a folder or a GitHub address; Quick or Deep with its estimate; the machine to clone to.
// form.js imports this file and draws it (declareForm). The window only calls `fleetctl project` and draws what it says.
// Rows are worked out after a read, never in the draw (projectsview.js keeps the same rule).
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { T } from "./tokens.js";
import { declareForm } from "./form.js";
import { BAD, button, clear, clearSpacedockCache, fleetctlNow, freeTask, iconEl, pause, repeat, samePath, scrollY, toast } from "./lib.js";

/** How long a read of the lists may take: a machine that is off is waited for up to a minute by fleetctl. */
const LISTS_MS = 150_000;
const ESTIMATE_MS = 120_000;
/** A register run holds its scan, which for a deep one may take an hour (src/project-register.ts). */
const REGISTER_MS = 85 * 60_000;
/** How long the dialog waits for a refusal before it closes and lets the run go on. */
export const REFUSAL_MS = 4000;
/** The most rows a list draws; the box takes anything past them. */
const SHOWN = 300;

const baseName = (folder) => String(folder).replace(/[\\/]+$/, "").split(/[\\/]/).pop();
const keyOf = (machine, folder) => `${machine}|${folder}`;
const isAddress = (text) => /^(?:(?:https?|ssh):\/\/)?(?:[\w.-]+@)?(?:www\.)?github\.com[/:]/i.test(text);

/**
 * The two lists as the form draws them. `local` is `project candidates --json`, `github` its `github` part, `projects`
 * the window's own list (a registered project outside the projects folder is on no machine's row).
 */
export function listRows(local, github, projects = []) {
  const here = local?.machines?.[0]?.machine ?? "";
  const repositories = local?.repositories ?? [];
  const listed = (machine, folder) =>
    repositories.some((r) => r.registered && r.machine === machine && samePath(r.folder, folder)) ||
    projects.some((p) => p?.path && samePath(p.path, folder) && (p.fleet === machine || (machine === here && (!p.fleet || p.fleet === "local"))));
  const account = github?.repositories ?? [];
  const visibility = (machine, folder) =>
    account.find((g) => g.clones?.some((c) => c.machine === machine && samePath(c.folder, folder)))?.visibility;

  const machineRows = repositories.map((r) => ({
    key: keyOf(r.machine, r.folder),
    title: baseName(r.folder),
    sub: `${r.machine} · ${r.folder}`,
    machine: r.machine,
    folder: r.folder,
    registered: Boolean(r.registered),
    wasRegistered: Boolean(r.wasRegistered),
    public: visibility(r.machine, r.folder) === "public",
  }));
  const githubRows = account.map((g) => {
    const clones = g.clones ?? [];
    // A clone is registered as the folder it is; this machine's comes first.
    const clone = clones.find((c) => c.machine === here) ?? clones[0];
    return {
      key: `github|${g.name}`,
      title: g.name,
      sub: clone ? `cloned on ${clone.machine} · ${clone.folder}` : g.notKnownOn ? `no clone seen · not known on ${g.notKnownOn.join(", ")}` : "not cloned yet",
      ...(clone ? { machine: clone.machine, folder: clone.folder } : { address: g.url }),
      registered: clones.some((c) => listed(c.machine, c.folder)),
      wasRegistered: false,
      public: g.visibility === "public",
    };
  });
  // What can be picked stands first; the registered ones follow, greyed.
  const order = (rows) => [...rows].sort((a, b) => Number(a.registered) - Number(b.registered) || a.title.localeCompare(b.title));
  return { here, machineRows: order(machineRows), githubRows: order(githubRows), away: (local?.machines ?? []).filter((m) => m.state !== "read") };
}

/**
 * What Register would be given: { target, machine, folder? } or null. The box wins over a picked row. `folder` is set
 * when the repository is on a machine already, so its estimate can be read; `clone` when it is still to be cloned.
 */
export function chosen(values, view, cloneTo) {
  const typed = String(values?.address ?? "").trim();
  const to = cloneTo || view?.here || "";
  if (typed)
    return isAddress(typed)
      ? { target: typed, machine: to, clone: true }
      : { target: typed, machine: to, folder: typed };
  const row = [...(view?.machineRows ?? []), ...(view?.githubRows ?? [])].find((r) => r.key === values?.picked);
  if (!row || row.registered) return null;
  return row.folder
    ? { target: row.folder, machine: row.machine, folder: row.folder }
    : { target: row.address, machine: to, clone: true };
}

/** The arguments of `fleetctl` for a choice. */
export function registerArgs(choice, depth, here) {
  const args = ["project", "register", choice.target, "--scan", depth === "deep" ? "deep" : "quick"];
  if (choice.machine && choice.machine !== here) args.push("--machine", choice.machine);
  return args;
}

/** The line of `project scan --estimate` for a depth. */
export function estimateText(out, depth) {
  const name = depth === "deep" ? "Deep" : "Quick";
  return String(out ?? "").split(/\r?\n/).find((l) => l.startsWith(name)) ?? "";
}

export function ageText(readAt, now = Date.now()) {
  const s = Math.max(0, Math.round((now - Date.parse(readAt)) / 1000));
  if (Number.isNaN(s)) return "";
  if (s < 60) return "read just now";
  if (s < 3600) return `read ${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `read ${Math.floor(s / 3600)} h ago`;
  return `read ${Math.floor(s / 86_400)} days ago`;
}

const plain = (err) => String(err ?? "").replace(/^fleetctl project \S+: /, "").trim();
// The estimate of a folder that is none is refused by the project's name, which the owner never typed.
export const estimateRefusal = (err) => (/^no spacedock named /.test(err) ? "no git repository in that folder" : err);

// ---- reads -----------------------------------------------------------------

/** The form's own state, kept on the Form. */
export function stateOf(form) {
  return (form.register ??= { local: null, github: null, error: "", reading: false, cloneTo: "", estimates: new Map(), memo: null });
}

export function viewOf(form) {
  const s = stateOf(form);
  const projects = form.data?.projects;
  if (!s.memo || s.memo.local !== s.local || s.memo.github !== s.github || s.memo.projects !== projects)
    s.memo = { local: s.local, github: s.github, projects, view: listRows(s.local, s.github, projects ?? []) };
  return s.memo.view;
}

const take = (s, json) => {
  s.local = { repositories: json.repositories ?? [], machines: json.machines ?? [] };
  if (json.github) s.github = json.github;
};

/** Both lists. `kept` gives the last GitHub answer at once; then GitHub is asked anew. */
export async function readLists(form, redraw, { kept = true } = {}) {
  const s = stateOf(form);
  if (s.reading) return;
  s.reading = true;
  s.error = "";
  redraw();
  for (const flags of kept ? [["--github", "--kept"], ["--github"]] : [["--github"]]) {
    const r = await fleetctlNow("local", ["project", "candidates", ...flags], { json: true }, LISTS_MS);
    if (r.ok && r.json) take(s, r.json);
    else s.error = plain(r.err) || "The lists could not be read.";
    redraw();
  }
  s.reading = false;
  redraw();
}

const estimateKey = (c) => (c?.folder ? keyOf(c.machine, c.folder) : "");

/** Reads the estimate of the chosen folder, once; nothing for a repository that is still to be cloned. */
export async function readEstimate(form, redraw) {
  const s = stateOf(form);
  const view = viewOf(form);
  const c = chosen(form.values, view, s.cloneTo);
  const key = estimateKey(c);
  if (!key || s.estimates.has(key)) return;
  s.estimates.set(key, { reading: true });
  redraw();
  const fleet = c.machine && c.machine !== view.here ? c.machine : "local";
  const r = await fleetctlNow(fleet, ["project", "scan", c.folder, "--estimate"], {}, ESTIMATE_MS);
  s.estimates.set(key, r.ok ? { out: r.out } : { error: estimateRefusal(plain(r.err)) });
  redraw();
}

function load(form, cx, redraw) {
  cx.spawn(async () => readLists(form, redraw));
  // The estimate follows the choice. A typed folder is read once it has stood still for one tick.
  let seen = "";
  stateOf(form).timer = repeat(cx, 600, (cx) => {
    const s = stateOf(form);
    const key = estimateKey(chosen(form.values, viewOf(form), s.cloneTo));
    const still = key === seen;
    seen = key;
    if (still && key && !s.estimates.has(key)) cx.spawn(async () => readEstimate(form, redraw));
  });
}

/** The dialog has gone, whatever closed it: its timer stops. */
function gone(form) {
  try { stateOf(form).timer?.cancel(); } catch {}
}

// ---- save ------------------------------------------------------------------

/** Starts the run. A refusal that comes at once stays in the dialog; else the dialog closes and the run goes on. */
export async function save(form) {
  const s = stateOf(form);
  const view = viewOf(form);
  const choice = chosen(form.values, view, s.cloneTo);
  if (!choice) return "Pick a repository, or type a folder or a GitHub address.";
  const name = baseName(choice.target).replace(/\.git$/, "");
  const run = freeTask(() => fleetctlNow("local", registerArgs(choice, form.values.depth, view.here), {}, REGISTER_MS));
  const done = (r) => {
    clearSpacedockCache();
    if (r.ok) toast(`${name}: the proposal waits for you`, "Open the project to read it.", "success");
    else toast(`${name} was not registered`, plain(r.err), "error");
  };
  const soon = await Promise.race([run, pause(REFUSAL_MS).then(() => null)]);
  if (soon) {
    if (!soon.ok) return plain(soon.err) || "It was not registered.";
    done(soon);
    return null;
  }
  clearSpacedockCache();
  toast(`Registering ${name}`, "The scan can take a while.", "info");
  run.then(done, (e) => done({ ok: false, err: String(e?.message ?? e) }));
  return null;
}

// ---- draw ------------------------------------------------------------------

const note = (t, text, color) => div().text_size(T.text.xs).text_color(color ?? t.dim).whitespace_normal().child(text);
const tag = (t, text) => div().flex_none().h(T.h.chip).px(T.sp.sm).rounded(T.r.chip).border_1().border_color(t.border).text_size(T.text.xs).text_color(t.muted).child(text);

function rowEl(form, t, r, index, list) {
  const on = !String(form.values.address ?? "").trim() && form.values.picked === r.key;
  const el = h_flex().id(`mp-reg-${list}-${index}`).w_full().min_w(0).h(T.h.rowTall).flex_none().px(T.sp.md).gap(T.sp.md).items_center()
    .rounded(T.r.ctrl).border_1().border_color(on ? t.accent : clear).bg(on ? t.selected : clear).tooltip(r.sub)
    .child(v_flex().flex_1().min_w(0)
      .child(div().truncate().text_size(T.text.sm).font_medium().text_color(r.registered ? t.dim : t.foreground).child(r.title))
      .child(div().truncate().text_size(T.text.xs).text_color(t.dim).child(r.sub)))
    .when(r.public, (e) => e.child(tag(t, "public")))
    .when(r.registered, (e) => e.child(tag(t, "registered")))
    .when(r.wasRegistered, (e) => e.child(tag(t, "was registered")))
    .when(on, (e) => e.child(iconEl("check", t.accent, T.icon.sm)));
  if (r.registered) return el.cursor_not_allowed();
  return el.cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => {
      form.inputs?.address?.set_value("");
      form.values.address = "";
      form.values.picked = r.key;
      form.error = "";
      cx.notify();
    });
}

function listEl(form, t, id, rows, empty) {
  if (!rows.length) return note(t, empty);
  const body = v_flex().max_h(172).gap(T.sp.xxs).pr(T.sp.md)
    .children(rows.slice(0, SHOWN).map((r, i) => rowEl(form, t, r, i, id)));
  return v_flex().rounded(T.r.panel).border_1().border_color(t.border).p(T.sp.xs)
    .child(scrollY(`mp-reg-${id}-list`, body, { grow: false }))
    .when(rows.length > SHOWN, (e) => e.child(note(t, `${rows.length - SHOWN} more are not shown; type one in the box below.`)));
}

const heading = (t, text) => div().flex_none().text_size(T.text.xs).font_medium().text_color(t.muted).child(text);

function lists(form, t) {
  const s = stateOf(form);
  const view = viewOf(form);
  const github = s.github;
  const age = github?.readAt ? ageText(github.readAt) : "";
  return v_flex().pt(T.sp.lg).gap(T.sp.sm)
    .child(heading(t, "On a machine, not registered yet"))
    .child(listEl(form, t, "machines", view.machineRows, s.local ? "No git repository in any projects folder." : s.reading ? "Reading the machines…" : "Not read."))
    .children(view.away.map((m) => note(t, `${m.machine}: ${m.state}${m.reason ? ` · ${m.reason}` : ""}`)))
    .child(h_flex().pt(T.sp.md).gap(T.sp.md).items_center()
      .child(heading(t, "On your GitHub account"))
      .child(div().flex_1())
      .when(Boolean(age), (e) => e.child(note(t, s.reading ? `${age} · reading again…` : age)))
      .child(button(t, "mp-reg-again", "Read again", (_e, cx) => cx.spawn(async (cx) => readLists(form, () => cx.notify(), { kept: false })), { small: true, disabled: s.reading })))
    .when(Boolean(github?.problem), (e) => e.child(note(t, `GitHub: ${github.problem}`, BAD)))
    .child(listEl(form, t, "github", view.githubRows, github ? "No repository to show." : s.reading ? "Reading GitHub…" : "Not read."))
    .when(Boolean(github?.cutShort), (e) => e.child(note(t, "GitHub's list may be cut short; type an address for one that is missing.")))
    .when(Boolean(s.error), (e) => e.child(note(t, s.error, BAD)));
}

/** The machine to clone to (or where a typed folder is), asked only when the choice needs one. */
function where(form, t) {
  const s = stateOf(form);
  const view = viewOf(form);
  const typed = String(form.values.address ?? "").trim();
  const c = chosen(form.values, view, s.cloneTo);
  if (!c || !(c.clone || typed)) return div();
  const machines = (s.local?.machines ?? []).filter((m) => m.state === "read" || m.machine === view.here);
  const on = s.cloneTo || view.here;
  return v_flex().pt(T.sp.lg).gap(T.sp.sm)
    .child(heading(t, c.clone ? "Clone to" : "The folder is on"))
    .child(h_flex().flex_wrap().gap(T.sp.sm).children(machines.map((m) =>
      h_flex().id(`mp-reg-to-${m.machine}`).h(T.h.btnSm).px(T.sp.md).rounded(T.r.ctrl).items_center().cursor_pointer().text_size(T.text.xs).font_medium()
        .border_1().border_color(m.machine === on ? t.accent : t.border).bg(m.machine === on ? t.selected : clear)
        .text_color(m.machine === on ? t.foreground : t.muted).hover((x) => x.bg(t.hover))
        .on_click((_e, cx) => { s.cloneTo = m.machine; cx.notify(); })
        .child(m.machine === view.here ? `${m.machine} (this one)` : m.machine))));
}

function estimate(form, t) {
  const s = stateOf(form);
  const c = chosen(form.values, viewOf(form), s.cloneTo);
  if (!c) return div().pt(T.sp.sm).child(note(t, "Pick a repository to see what its scan will cost."));
  if (c.clone) return div().pt(T.sp.sm).child(note(t, "The estimate is known once it is cloned."));
  const got = s.estimates.get(estimateKey(c));
  const text = got?.out ? estimateText(got.out, form.values.depth) : got?.error ? `No estimate: ${got.error}` : "Working out the estimate…";
  return div().pt(T.sp.sm).child(note(t, text, got?.error ? BAD : t.muted));
}

export const declaration = {
  width: 640,
  tall: true,
  load,
  gone,
  spec: () => ({
    title: "Register a project",
    submit: "Register",
    icon: "plus",
    // Register is grey until something is chosen.
    ready: (values) => Boolean(values?.picked || String(values?.address ?? "").trim()),
    fields: [
      { key: "lists", type: "custom", optional: true, draw: lists },
      { key: "address", label: "Or a folder path or a GitHub address", optional: true, ph: "/path/to/repo or https://github.com/owner/name" },
      { key: "where", type: "custom", optional: true, draw: where },
      { key: "depth", label: "Scan", type: "seg", value: "quick", choices: [["quick", "Quick"], ["deep", "Deep"]] },
      { key: "estimate", type: "custom", optional: true, draw: estimate },
    ],
  }),
  save,
};
declareForm("project-register", declaration);

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectregisterform.js";
import { registerMod } from "./modreg.js";
registerMod("projectregisterform", SELF_MOD);
