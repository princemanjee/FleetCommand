// Agents > Templates > New agent (task P27.SS4.SH1.T3; mock-up 5, owner decisions D1 and D5, ADR 0013).
// The builder's frame and its first way, one page: choices on the left, the agent they make on the right, checked live.
// The agent shown is fleetctl's own `agent template new --dry-run --json` answer for the same choices, so the preview is
// what the command line prints; a choice that fails the check is shown before saving and blocks Save. Save asks "This project"
// or "Every project" and runs the same command without --dry-run (FleetView never writes a template file itself, spec E1).
// "Use on a Task..." runs `plan set <task> --agent <slug>`. The draft is shared by every way of building (step by step and
// describe the job come in P27.SS4.SH1.T5), so a user can switch way without losing a choice.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { demo, hp, button, card, cardHeader, iconEl, OK, WARN, BAD, liveHandle, pause, cachedSpacedock, parseSpacedockSlug, spacedockRootOf, noRootError, isHerdrSlug, LOOSE_PREFIX } from "./lib.js";
import { longBox, longBoxState, segmented, switchEl } from "./form.js";
import { skeleton } from "./ide.js";
import * as TM from "./templatesmodel.js";
import * as B from "./buildermodel.js";

const S = (globalThis.__fvBuilder ??= {
  open: false, way: "page", draft: B.blankDraft(), scope: "project", inputs: {}, ask: 0,
  step: 0, drafting: false, draftErr: "", drafted: null,
  kits: null, kitErr: "", kitBusy: false,
  preview: null, pvKey: "", pvWanted: "", pvBusy: false, pvAt: 0, root: "", rows: [],
  saving: false, saved: null, saveErr: "", usedOn: null, useErr: "", using: false,
  fleet: "local", slug: null,
});

// The folder of the project a page shows, and the machine it is on (task P30.SS2.SH4.T1). Straight after a start the
// projects are not read yet, so the folder is asked of that machine. With none found `err` says why, and a caller must
// send nothing that writes: fleetctl without --root writes in FleetView's own folder.
export async function projectFolder(slug) {
  const none = (err) => ({ root: "", fleet: "local", err });
  if (!slug) return none("Nothing was recorded: no project is picked.");
  const known = cachedSpacedock(slug);
  if (known?.path) return { root: known.path, fleet: known.fleet || "local", err: "" };
  if (isHerdrSlug(slug) || slug.startsWith(LOOSE_PREFIX)) return none("Nothing was recorded: this is a terminal space and has no folder. Open a project, then Templates.");
  const { fleet, name } = parseSpacedockSlug(slug);
  // Two spacedocks of one name carry their folder in the slug (`name@folder`).
  const at = name.indexOf("@");
  const root = at > 0 ? name.slice(at + 1) : await spacedockRootOf(fleet, name);
  return root ? { root, fleet, err: "" } : none(noRootError(name, fleet));
}

export const builderOpen = () => S.open;
export function openBuilder({ root = "", rows = [], fleet = "local", slug = S.slug } = {}) {
  S.open = true; S.root = root; S.rows = rows; S.fleet = fleet; S.slug = slug;
  S.way = "page"; S.step = 0; S.drafting = false; S.draftErr = ""; S.drafted = null;
  S.draft = B.blankDraft(); S.preview = null; S.pvKey = ""; S.pvWanted = ""; S.saved = null; S.saveErr = ""; S.usedOn = null; S.useErr = ""; S.scope = "project";
  for (const k of Object.keys(S.inputs)) { try { S.inputs[k]?.set_value(""); } catch {} }
}
export function closeBuilder() { S.open = false; }
export function setBuilderContext({ root, rows, fleet, slug }) { S.root = root ?? S.root; S.rows = rows ?? S.rows; S.fleet = fleet ?? S.fleet; S.slug = slug ?? S.slug; }

// ------------------------------------------------------------ the sample the demo window shows
const SAMPLE_KITS = [
  { slug: "test-first", title: "Test-first", what: "Write the failing test first, then the code that passes it.", detail: { skills: ["mattpocock-skills:tdd"], tools: ["Bash(bun test:*)"], mcp: [], readOnly: false } },
  { slug: "read-only-review", title: "Read-only review", what: "Read code and its history and report; change nothing.", detail: { skills: [], tools: [], mcp: [], readOnly: true } },
];
function sampleReply(call) {
  const o = call.options;
  const mcp = o.mcp ? String(o.mcp).split(",") : [];
  const bad = mcp.filter((m) => !TM.MCP_SERVERS.includes(m));
  const fields = { slug: call.positional[3], rank: o.rank ?? "commander", role: o.role ?? "Sample agent.", class: o.class ?? "claude-code", model: o.model ?? "sonnet", effort: o.effort ?? "medium", skills: [], machines: [], tools: { allow: ["Read", "Bash"], mcp, read_only: Boolean(o["read-only"]) }, done: { checked_by: "the First Mate", steps: o.done ?? "Sample." } };
  const problems = bad.map((m) => ({ kind: "field", message: `MCP server "${m}" is not one FleetCommand knows (${TM.MCP_SERVERS.join(", ")})` }));
  return { ok: !problems.length, out: "", err: "", json: { slug: call.positional[3], text: "", fields, check: { ok: !problems.length, problems }, dropped_write_tools: [], saved: false } };
}

// ------------------------------------------------------------ boxes and loading

// The text boxes, made outside the drawing pass (an InputState made while drawing throws).
async function ensureInputs() {
  await null;
  const make = (k, placeholder) => {
    S.inputs[k] = liveHandle(S.inputs[k]);
    if (!S.inputs[k]) {
      try {
        const inp = InputState.new({ placeholder });
        // Redraw when typing in "job" so "Type the job first." goes as soon as there is text (task P31.SS1.SH1.T29).
        if (k === "job") try { inp.on("change", (_e, cx) => { cx?.notify?.(); }); } catch {}
        S.inputs[k] = inp;
      } catch { S.ask = 0; }
    }
  };
  const makeLong = (k, placeholder) => { try { S.inputs[k] = longBoxState(liveHandle(S.inputs[k]), placeholder); } catch { S.ask = 0; } };
  make("slug", "Name, lower-case words joined by -"); make("title", "Title (optional)"); makeLong("role", "What this agent does");
  make("model", "Model"); makeLong("done", "What done means"); make("skill", "Add a skill"); make("tool", "Add a tool");
  make("job", "For example: review pull requests for Godot netcode and report, change nothing");
  make("mcp", "Add an MCP server"); make("why", "Why (goes in the Task)"); make("task", "Task id, for example P27.SS4.SH1.T3");
}
const val = (k) => { try { return String(S.inputs[k]?.value() ?? ""); } catch { return ""; } };
const setVal = (k, v) => { try { S.inputs[k]?.set_value(v); } catch {} };
// The boxes hold name, title, role, model and done means; the draft takes them each draw.
function syncDraft() {
  const d = S.draft;
  if (!S.inputs.slug) return;
  d.slug = val("slug").trim(); d.title = val("title"); d.role = val("role"); d.model = val("model").trim(); d.done = val("done");
}

export async function loadBuilder() {
  await ensureInputs();
  if (S.kits || S.kitBusy) return;
  S.kitBusy = true;
  try {
    if (demo()) { S.kits = SAMPLE_KITS; return; }
    const list = TM.onMachine({ positional: ["agent", "kit", "list"] }, S.fleet);
    const r = await hp(list.positional, S.root ? { root: S.root } : {}, 30000);
    if (!r.ok) { S.kitErr = String(r.err || "fleetctl gave no answer").split(/\r?\n/)[0]; S.kits = []; return; }
    const kits = B.kitsOfList(r.out);
    for (const k of kits) {
      const show = TM.onMachine({ positional: ["agent", "kit", "show", k.slug] }, S.fleet);
      const s = await hp(show.positional, S.root ? { root: S.root } : {}, 30000);
      k.detail = B.kitDetailOf(s.out);
    }
    S.kits = kits; S.kitErr = "";
  } finally { S.kitBusy = false; }
}

// The live preview: fleetctl's dry run for the draft as it is now, after the user pauses (a typed name is not asked once a letter).
const PAUSE_MS = 350;
const callKey = (d) => JSON.stringify(B.newCall(d, { dryRun: true, root: S.root }));
// The check's answer, only when it is for the draft as it is now: an older answer never lets a changed draft be saved.
const checked = () => (S.preview && S.pvKey === callKey(S.draft) ? S.preview : null);
async function runPreview(cx) {
  if (S.pvBusy) return;
  S.pvBusy = true;
  try {
    for (let guard = 0; guard < 6; guard++) {
      const key = callKey(S.draft);
      S.pvWanted = key;
      const call = TM.onMachine(B.newCall(S.draft, { dryRun: true, root: S.root }), S.fleet);
      const r = demo() ? sampleReply(call) : await hp(call.positional, call.options, 60000);
      S.preview = B.previewOf(r); S.pvKey = key; S.pvAt = Date.now();
      cx?.notify();
      if (callKey(S.draft) === key) break; // nothing changed while it ran
    }
  } finally { S.pvBusy = false; }
}
function wantPreview(cx) {
  if (S.pvBusy || !S.inputs.slug) return;
  const key = callKey(S.draft);
  if (key === S.pvKey || key === S.pvWanted) return;
  S.pvWanted = key;
  // Mods have no setTimeout: the pause is the view's own timer.
  const go = async (cx2) => {
    if (callKey(S.draft) !== key) { if (S.pvWanted === key) S.pvWanted = ""; return; } // still typing; the next draw asks again
    try { await runPreview(cx2); } catch (e) { S.preview = B.previewOf({ ok: false, err: `The check could not run: ${String(e?.message ?? e)}` }); S.pvKey = key; }
    cx2.notify();
  };
  if (cx.timer?.after) cx.timer.after(PAUSE_MS, (cx2) => { go(cx2); });
  else go(cx);
}

// ------------------------------------------------------------ describe the job

// The sample the demo window shows: a fixed draft with one name dropped, so the dropped list can be seen.
const SAMPLE_DRAFT = { draft: { slug: "godot-netcode-reviewer", from: "", kits: ["read-only-review"], role: "Review Godot netcode changes and report what is wrong; change nothing.", model: "opus", effort: "high", skills: [], tools: [], mcp: [], read_only: true, done: "A written review the First Mate can read." }, dropped: [{ kind: "skill", name: "godot-netcode" }], check: { ok: true, problems: [] } };

// `fleetctl agent template draft "<job>"`: fills the one draft; saves nothing (spec feature 4).
export async function draftIt(cx) {
  syncDraft();
  const job = val("job").trim();
  if (S.drafting || !job) return;
  S.drafting = true; S.draftErr = ""; cx?.notify();
  try {
    const call = TM.onMachine(B.draftCall(job, { from: S.draft.from, root: S.root }), S.fleet);
    const r = demo() ? { ok: true, out: "", err: "", json: SAMPLE_DRAFT } : await hp(call.positional, call.options, 180000);
    const x = B.draftOf(r);
    if (!x.ok) { S.draftErr = x.refused; return; }
    S.draft = B.applyDraft(S.draft, x.draft);
    setVal("slug", S.draft.slug); setVal("role", S.draft.role); setVal("model", S.draft.model); setVal("done", S.draft.done);
    S.drafted = { dropped: x.dropped, check: x.check };
    S.pvKey = ""; S.pvWanted = ""; // the preview is asked again for the filled draft
  } catch (e) { S.draftErr = String(e?.message ?? e); } finally { S.drafting = false; cx?.notify(); }
}

// ------------------------------------------------------------ save and use

export async function saveAgent(cx) {
  syncDraft();
  if (S.saving || B.saveBlockers(S.draft, checked()).length) return;
  S.saving = true; S.saved = null; S.saveErr = ""; cx?.notify();
  try {
    let { root, fleet } = S;
    if (S.scope === "project" && !root && !demo()) {
      const f = await projectFolder(S.slug);
      if (!f.root) { S.saveErr = f.err; return; }
      ({ root, fleet } = f);
    }
    const made = B.newCall(S.draft, { dryRun: false, scope: S.scope, why: val("why"), root });
    const call = S.scope === "project" ? TM.onMachine(made, fleet) : made;
    const r = demo() ? { ...sampleReply(call), json: { ...sampleReply(call).json, saved: true, path: `.fleet/agents/${S.draft.slug}.toml`, task: "P0.T1" } } : await hp(call.positional, call.options, 60000);
    const p = B.previewOf(r);
    if (p.saved) S.saved = { slug: S.draft.slug, scope: S.scope, line: B.savedLine(p, S.scope), path: p.path, task: p.task };
    else S.saveErr = p.error || p.refused || (p.problems[0] ?? "fleetctl did not save it");
  } finally { S.saving = false; cx?.notify(); }
}
export async function useOnTask(cx) {
  const id = val("task").trim();
  if (S.using || !S.saved || !id) return;
  S.using = true; S.useErr = ""; S.usedOn = null; cx?.notify();
  try {
    const call = TM.onMachine(B.useOnTaskCall(id, S.saved.slug, S.root), S.fleet);
    const r = demo() ? { ok: true, out: `Task ${id} updated`, err: "" } : await hp(call.positional, call.options, 60000);
    if (r.ok) S.usedOn = { task: id, slug: S.saved.slug }; else S.useErr = String(r.err || r.out || "fleetctl gave no reason").split(/\r?\n/)[0].replace(/^fleetctl plan set:\s*/, "");
  } finally { S.using = false; cx?.notify(); }
}

// Palette driver (`templates:<project>|<op>|<arg>`): lets a check drive the real window without the pointer.
const until = async (ok, ms = 60000) => { for (let t = 0; !ok() && t < ms; t += 50) await pause(50); return ok(); }; // the window's runtime has no setTimeout
// One at a time, in the order they arrive: a slow machine (the PC's window) reads each command later than the next one is sent.
// The queue lives in this module, not in the shared state: a reload of the mod strands the commands waiting in the old copy, and a
// queue kept across it would wait for them forever. Every command opens the builder itself if it is not open (the page's list
// gives the project and the templates to start from), so the first command to run in the new copy is enough.
let QUEUE = Promise.resolve();
export function devBuilder(op, arg = "") {
  QUEUE = QUEUE.then(() => devBuilderNow(op, arg)).catch(() => {});
  return QUEUE;
}
async function devBuilderNow(op, arg) {
  const cx = { notify() {}, spawn: (fn) => fn(cx) };
  // Open first: waiting for the project's folder before opening left the builder shut for up to 90 s (task P30.SS2.SH4.T3).
  if (!S.open || op === "new") openBuilder({ root: S.root, rows: S.rows, fleet: S.fleet }); // `new` always starts a blank draft
  if (!demo()) await until(() => S.root, 90000); // the project's folder, given by the page once its list is read
  await loadBuilder();
  await until(() => S.inputs.slug);
  const d = S.draft;
  const [k, ...rest] = arg.split("="); const v = rest.join("=");
  if (op === "from") d.from = arg === "blank" ? "" : arg;
  else if (op === "way") { if (B.WAYS.some((w) => w.id === arg)) S.way = arg; }
  else if (op === "step") S.step = Math.min(Math.max(Number(arg) - 1 || 0, 0), B.STEPS.length - 1);
  else if (op === "next") { if (!B.stepProblems(S.step, S.draft, S.preview && S.pvKey === callKey(S.draft) ? S.preview : null).length) S.step = Math.min(S.step + 1, B.STEPS.length - 1); }
  else if (op === "back") S.step = Math.max(S.step - 1, 0);
  else if (op === "job") setVal("job", arg);
  else if (op === "draft") await draftIt(cx);
  // Layout only, for a proof frame: shows the dropped list the way a draft that named things FleetCommand lacks would. It changes no choice.
  else if (op === "droppedsample") S.drafted = { dropped: [{ kind: "skill", name: "zzz-netcode-wizard" }, { kind: "kit", name: "zzz-netcode-kit" }], check: true };
  else if (op === "kit") d.kits = B.toggled(d.kits, arg);
  else if (op === "name") { setVal("slug", arg); d.slug = arg; }
  else if (op === "bset") {
    if (["rank", "class", "effort"].includes(k)) d[k] = v;
    else if (k === "model") { setVal("model", v); d.model = v; }
    else if (k === "role") { setVal("role", v); d.role = v; }
    else if (k === "done") { setVal("done", v); d.done = v; }
    else if (k === "scope") S.scope = v === "fleet" ? "fleet" : "project";
  } else if (op === "badd") {
    if (k === "mcp") d.mcp = B.addTo(d, "mcp", S.preview, v);
    else if (k === "skill") d.skills = B.addTo(d, "skills", S.preview, v);
    else if (k === "tool") d.tools = B.addTo(d, "tools", S.preview, v);
  } else if (op === "bdel") {
    if (k === "mcp") d.mcp = B.removeFrom(d, "mcp", S.preview, v);
    else if (k === "skill") d.skills = B.removeFrom(d, "skills", S.preview, v);
    else if (k === "tool") d.tools = B.removeFrom(d, "tools", S.preview, v);
  } else if (op === "bsave") { await until(() => !S.pvBusy && S.pvKey === callKey(S.draft)); await saveAgent(cx); }
  else if (op === "use") { setVal("task", arg); await useOnTask(cx); }
}

// ------------------------------------------------------------ the view

const badge = (text, color) => div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${color}22`).text_size(T.text.xs).font_medium().text_color(color).child(text);
const safe = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_");

/** Under this width the two cards stand one under the other: side by side the choices ran over the card on the right. */
export const SIDE_BY_SIDE = 1040;
export function builderView(t, sd, cx, { onBack, rows, width }) {
  const narrow = Number.isFinite(width) && width < SIDE_BY_SIDE;
  if (!S.inputs.slug && !S.kitBusy) cx.spawn(async (cx2) => { await loadBuilder(); cx2.notify(); });
  else if (!S.kits && !S.kitBusy) cx.spawn(async (cx2) => { await loadBuilder(); cx2.notify(); });
  syncDraft();
  wantPreview(cx);
  const d = S.draft, p = S.preview, f = p?.fields ?? null;
  const eff = (k) => d[k] || f?.[k] || "";
  const blockers = B.saveBlockers(d, checked());
  const stale = !checked();

  const label = (text) => div().w(110).flex_none().pt(T.sp.sm).text_size(T.text.sm).text_color(t.muted).child(text);
  // In a very narrow window the label stands over its choices.
  const slim = narrow && width < 560;
  const rowOf = (text, ...kids) => (slim ? v_flex().w_full().gap(T.sp.xs) : h_flex().w_full().gap(T.sp.lg).items_start()).child(label(text)).child((slim ? v_flex().w_full() : v_flex().flex_1()).min_w(0).gap(T.sp.sm).children(kids));
  // Stop the press before workspace.js mp-view steals the keyboard (task P31.SS1.SH1.T29).
  const inputEl = (k, w) => {
    if (!S.inputs[k]) return div();
    const sized = (e) => (w ? e.w(w).flex_none() : e.w_full().min_w(0));
    return sized(h_flex()).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(sized(Input.new(S.inputs[k])).h(T.h.input).px(T.sp.md).rounded(T.r.ctrl).border_1().border_color(t.border).bg(t.background).text_size(T.text.sm).text_color(t.foreground));
  };
  const longEl = (k) => (S.inputs[k] ? longBox(t, S.inputs[k]) : div());
  const chip = (id, text, on, onClick, { x = false, color = null, tip = null } = {}) => h_flex().id(id).h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).rounded(T.r.ctrl).items_center().cursor_pointer()
    .border_1().border_color(on ? t.accent : t.border).bg(on ? t.raised : "#00000000").when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .on_click((_e, cx2) => { onClick(cx2); cx2.notify(); })
    .child(div().text_size(T.text.sm).text_color(color ?? (on ? t.foreground : t.muted)).child(text))
    .when(x, (e) => e.child(iconEl("x", t.dim, 10)));
  const wrap = (id, kids) => h_flex().id(id).flex_wrap().gap(T.sp.sm).items_center().children(kids);
  const none = () => div().text_size(T.text.sm).text_color(t.dim).child("none");
  const addRow = (k, id, onAdd) => h_flex().gap(T.sp.md).items_center().child(inputEl(k, 220)).child(button(t, id, "Add", (_e, cx2) => { onAdd(); setVal(k, ""); cx2.notify(); }, { small: true, iconName: "plus" }));

  // Way tabs: every way edits the one draft; the other ways arrive in the next Task.
  const ways = h_flex().id("mp-bld-ways").flex_wrap().gap(T.sp.sm).items_center().children(B.WAYS.map((w) => chip(`mp-bld-way-${w.id}`, w.title, S.way === w.id, () => { if (w.ready) S.way = w.id; }, { tip: w.ready ? null : w.note, color: w.ready ? null : t.dim })));

  const mcpKnown = TM.MCP_SERVERS;
  const mcpNow = B.listOf(d, "mcp", p), skillsNow = B.listOf(d, "skills", p), toolsNow = B.listOf(d, "tools", p);
  const machinesNow = d.machines ?? (f?.machines ?? []);
  const kitRows = S.kitErr ? [div().text_size(T.text.sm).text_color(BAD).child(`Could not read the kits: ${S.kitErr}`)]
    : !S.kits ? [skeleton(t, 2)]
    : S.kits.map((k) => {
      const on = d.kits.includes(k.slug);
      return h_flex().id(`mp-bld-kit-${safe(k.slug)}`).gap(T.sp.md).items_center().cursor_pointer().py(T.sp.xs)
        .on_click((_e, cx2) => { d.kits = B.toggled(d.kits, k.slug); cx2.notify(); })
        .child(switchEl(t, `mp-bld-kit-sw-${safe(k.slug)}`, on, (cx2) => { d.kits = B.toggled(d.kits, k.slug); cx2.notify(); }, false))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(T.text.sm).font_medium().text_color(on ? t.foreground : t.muted).child(k.title))
          .child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(k.detail ? (B.kitSummary(k.detail) || k.what) : k.what)));
    });

  const startFrom = [["", "Blank"], ...(rows ?? S.rows).map((r) => [r.slug, r.slug])];
  // The choices, in four sections: the one page shows them all, step by step shows one at a time (steps one to four).
  const sect = () => v_flex().gap(T.sp.lg);
  const secFrom = sect()
    .child(rowOf("Start from", wrap("mp-bld-from", startFrom.map(([slug, text]) => chip(`mp-bld-from-${safe(slug || "blank")}`, text, d.from === slug, () => { d.from = slug; })))))
    .child(rowOf("Name", inputEl("slug"), B.slugProblem(d.slug) && d.slug ? div().text_size(T.text.xs).text_color(BAD).child(B.slugProblem(d.slug)) : div().text_size(T.text.xs).text_color(t.dim).child("Used on the command line and in a Task's agent field")))
    .child(rowOf("Title", inputEl("title")));
  const rankFrom = B.rankStart(eff("rank"), d.from, checked());
  const secRole = sect()
    .child(rowOf("Rank", wrap("mp-bld-rank", B.RANKS.map(([r, text]) => chip(`mp-bld-rank-${r}`, text, B.rankId(eff("rank")) === r, () => { d.rank = r; }))),
      div().id("mp-bld-rank-rule").text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(B.rankRule(eff("rank"))),
      ...(rankFrom ? [h_flex().child(button(t, "mp-bld-rank-from", `Start from ${rankFrom}, whose tools fit this rank`, (_e, cx2) => { d.from = rankFrom; cx2.notify(); }, { small: true }))] : [])))
    .child(rowOf("Role", longEl("role"), div().text_size(T.text.xs).text_color(t.dim).child(d.role ? "" : `From ${d.from || "a blank template"} until you type one; {task} stands for the Task`)))
    .child(rowOf("Program", wrap("mp-bld-class", TM.CLASSES.map((c) => chip(`mp-bld-class-${c}`, c, eff("class") === c, () => { d.class = c; })))))
    .child(rowOf("Model", inputEl("model", 260), wrap("mp-bld-models", TM.MODEL_SUGGESTIONS.map((m) => chip(`mp-bld-model-${safe(m)}`, m, eff("model") === m, () => { d.model = m; setVal("model", m); })))))
    .child(rowOf("Effort", segmented(t, "mp-bld-effort", TM.EFFORTS.map((e) => [e, e]), eff("effort"), (cx2, v) => { d.effort = v; cx2.notify(); })))
;
  const secKits = sect()
    .child(rowOf("Kits", ...kitRows))
    .child(rowOf("Skills", wrap("mp-bld-skills", skillsNow.length ? skillsNow.map((s, i) => chip(`mp-bld-skill-${i}`, s, true, () => { d.skills = B.removeFrom(d, "skills", p, s); }, { x: true, tip: "Remove" })) : [none()]), addRow("skill", "mp-bld-skill-add", () => { d.skills = B.addTo(d, "skills", p, val("skill")); })))
    .child(rowOf("Tools", wrap("mp-bld-tools", toolsNow.length ? toolsNow.map((s, i) => chip(`mp-bld-tool-${i}`, s, true, () => { d.tools = B.removeFrom(d, "tools", p, s); }, { x: true, tip: "Remove" })) : [none()]), addRow("tool", "mp-bld-tool-add", () => { d.tools = B.addTo(d, "tools", p, val("tool")); })))
    .child(rowOf("MCP servers", wrap("mp-bld-mcp", [...new Set([...mcpKnown, ...mcpNow])].map((s) => chip(`mp-bld-mcp-${safe(s)}`, s, mcpNow.includes(s), () => { d.mcp = B.toggled(mcpNow, s); }, { color: mcpKnown.includes(s) ? null : BAD, tip: mcpKnown.includes(s) ? null : "FleetCommand does not know this server" }))),
      addRow("mcp", "mp-bld-mcp-add", () => { d.mcp = B.addTo(d, "mcp", p, val("mcp")); }),
      h_flex().gap(T.sp.md).items_center()
        .child(switchEl(t, "mp-bld-ro", d.readOnly || Boolean(f?.tools?.read_only), (cx2) => { d.readOnly = !d.readOnly; cx2.notify(); }, false))
        .child(div().text_size(T.text.sm).text_color(t.muted).child("Read-only: no tool that changes files"))));
  const secMachines = sect()
    .child(rowOf("Machines", wrap("mp-bld-machines", TM.MACHINES.map((m) => chip(`mp-bld-machine-${m}`, m, machinesNow.includes(m), () => { d.machines = B.toggled(machinesNow, m); }))),
      div().text_size(T.text.xs).text_color(t.dim).child(machinesNow.length ? "Only on these machines" : "Any machine")))
    .child(rowOf("Done means", longEl("done"), div().text_size(T.text.xs).text_color(t.dim).child(d.done ? "" : "From the template until you type one")));

  // ---- Describe the job: a box and Draft it. The answer fills the one draft, so it can be adjusted on any way.
  const jobText = val("job").trim();
  const describeBox = v_flex().id("mp-bld-describe").gap(T.sp.md)
    .child(div().text_size(T.text.sm).font_semibold().text_color(t.foreground).child("What should this agent do?"))
    .child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child("Say it in a sentence or two. One short call to a cheap model drafts a template from it; nothing is saved until you press Save."))
    .child(inputEl("job"))
    .child(h_flex().gap(T.sp.md).items_center()
      .child(button(t, "mp-bld-draft", S.drafting ? "Drafting…" : "Draft it", (_e, cx2) => { draftIt(cx2); }, { primary: Boolean(jobText) && !S.drafting, iconName: "zap" }))
      .child(div().flex_1().min_w(0).text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(S.drafting ? "Asking the model; this takes a few seconds." : jobText ? "Replaces the choices the draft covers; your title, rank, program and machines stay." : "Type the job first.")))
    .when(Boolean(S.draftErr), (e) => e.child(div().id("mp-bld-drafterr").text_size(T.text.sm).text_color(BAD).whitespace_normal().child(`Nothing was drafted: ${S.draftErr}`)))
    .when(Boolean(S.drafted), (e) => e.child(v_flex().id("mp-bld-drafted").gap(T.sp.sm).p(T.sp.lg).rounded(T.r.ctrl).border_1().border_color(S.drafted.dropped.length ? WARN : OK)
      .child(h_flex().gap(T.sp.md).items_start().child(div().flex_none().pt(2).child(iconEl("check", OK, 14)))
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.sm).text_color(t.foreground).child(`Draft filled in${S.drafted.check ? "" : ", but its check fails (see the right)"}. Adjust it on one page or step by step, or draft again.`)))
      .child(S.drafted.dropped.length
        ? div().id("mp-bld-dropped").whitespace_normal().text_size(T.text.sm).text_color(WARN).child(`Dropped, because FleetCommand does not have them: ${B.droppedLine(S.drafted.dropped)}`)
        : div().id("mp-bld-dropped").text_size(T.text.sm).text_color(t.muted).child("Nothing was dropped."))
      .child(h_flex().gap(T.sp.md).child(button(t, "mp-bld-adjust-page", "Adjust on one page", (_e, cx2) => { S.way = "page"; cx2.notify(); }, { small: true }))
        .child(button(t, "mp-bld-adjust-steps", "Adjust step by step", (_e, cx2) => { S.way = "steps"; S.step = 0; cx2.notify(); }, { small: true })))));

  // ---- Step by step: one section at a time; Next is allowed once the step's check passes.
  const stepNo = Math.min(Math.max(S.step, 0), B.STEPS.length - 1);
  const lastStep = stepNo === B.STEPS.length - 1;
  const sp = B.stepProblems(stepNo, d, stale ? null : p);
  const stepBar = h_flex().id("mp-bld-stepbar").flex_wrap().gap(T.sp.sm).items_center().children(B.STEPS.map((s, i) => {
    const here = i === stepNo, done = i < stepNo;
    return chip(`mp-bld-step-${s.id}`, `${i + 1}  ${s.title}`, here, () => { if (i <= stepNo) S.step = i; }, { color: here ? null : done ? OK : t.dim, tip: i > stepNo ? "Reach this step with Next" : null });
  }));
  const stepBody = () => [secFrom, secRole, secKits, secMachines][stepNo]
    ?? v_flex().id("mp-bld-review").gap(T.sp.sm)
      .child(div().text_size(T.text.sm).text_color(t.muted).whitespace_normal().child("This is the agent your choices make, checked by fleetctl. Save is on the right. Go Back to change anything; every choice is kept."));
  // Back and Next sit above the step's choices, so a tall step (Kits and tools) never hides them below the fold.
  const stepNav = v_flex().id("mp-bld-stepnav").gap(T.sp.sm).pb(T.sp.md).border_b_1().border_color(t.border)
    .when(sp.length > 0 && !lastStep, (e) => e.child(v_flex().id("mp-bld-stepblock").gap(T.sp.xs).children(sp.map((l) => div().text_size(T.text.sm).text_color(l === "Checking…" ? t.muted : BAD).whitespace_normal().child(l)))))
    .child(h_flex().gap(T.sp.md).items_center()
      .child(button(t, "mp-bld-back-step", "Back", (_e, cx2) => { if (stepNo > 0) S.step = stepNo - 1; cx2.notify(); }, { small: true, iconName: "chevron-left", ghost: stepNo === 0 }))
      .when(!lastStep, (e) => e.child(button(t, "mp-bld-next-step", "Next", (_e, cx2) => { if (!B.stepProblems(S.step, S.draft, S.preview && S.pvKey === callKey(S.draft) ? S.preview : null).length) S.step = Math.min(S.step + 1, B.STEPS.length - 1); cx2.notify(); }, { small: true, primary: sp.length === 0 })))
      .child(div().flex_1().min_w(0).text_size(T.text.xs).text_color(t.dim).child(`Step ${stepNo + 1} of ${B.STEPS.length}`)));
  const stepsBox = () => v_flex().id("mp-bld-steps").gap(T.sp.lg)
    .child(stepBar)
    .child(v_flex().gap(T.sp.xs).child(div().text_size(T.text.base).font_semibold().child(B.STEPS[stepNo].title)).child(div().text_size(T.text.xs).text_color(t.dim).child(B.STEPS[stepNo].hint)))
    .child(stepNav).child(stepBody());

  const left = v_flex().px(T.pad.card).pb(T.pad.card).gap(T.sp.lg)
    .child(S.way === "describe" ? describeBox : S.way === "steps" ? stepsBox() : v_flex().gap(T.sp.lg).child(secFrom).child(secRole).child(secKits).child(secMachines));
  // Step by step shows Save and Use only on its last step; the other ways always show them.
  const showSave = S.way !== "steps" || lastStep;

  // ---- the right side: the agent this makes, its checks, save, use
  const line = (k, v) => h_flex().gap(T.sp.md).items_start().child(div().w(64).flex_none().text_size(T.text.sm).text_color(t.dim).child(k)).child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.sm).text_color(t.foreground).child(v));
  const listText = (xs) => (xs.length ? xs.join(", ") : "none");
  const made = !f ? v_flex().px(T.pad.card).pb(T.pad.card).child(p?.refused ? div().text_size(T.text.sm).text_color(BAD).whitespace_normal().child(p.refused) : skeleton(t, 5))
    : v_flex().id("mp-bld-made").px(T.pad.card).pb(T.sp.lg).gap(T.sp.xs).opacity(stale ? 0.6 : 1)
      .child(line("slug", `${d.slug || B.PREVIEW_SLUG}${d.slug ? "" : " (until you name it)"}`))
      .child(line("rank", f.rank ?? "")).child(line("role", f.role ?? ""))
      .child(line("class", f.class ?? "")).child(line("model", `${f.model}   effort ${f.effort}`))
      .child(line("kits", listText(d.kits)))
      .child(line("skills", listText(f.skills ?? []))).child(line("tools", listText(f.tools?.allow ?? [])))
      .child(line("mcp", listText(f.tools?.mcp ?? []))).child(line("machines", listText(f.machines ?? []) === "none" ? "any" : listText(f.machines)))
      .child(line("done", f.done?.steps ?? ""))
      .when(Boolean(p.dropped.length), (e) => e.child(div().pl(72).text_size(T.text.xs).text_color(WARN).whitespace_normal().child(`The agent is read-only, so these write tools were dropped: ${p.dropped.join(", ")}`)));

  const lines = B.checkLines(p);
  const checkBox = v_flex().id("mp-bld-check").px(T.pad.card).py(T.sp.lg).gap(T.sp.xs).border_t_1().border_color(t.border)
    .child(div().text_size(T.text.sm).font_semibold().text_color(!p ? t.muted : p.ok ? OK : BAD).child(!p ? "Checking…" : p.ok ? "Check passes" : "Check fails: Save is blocked"))
    .children(lines.map((l) => h_flex().gap(T.sp.md).items_start().child(div().flex_none().pt(2).child(iconEl(l.ok ? "check" : "alert", l.ok ? OK : BAD, 13)))
      .child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.sm).text_color(l.ok ? t.muted : BAD).child(l.text))))
    .child(div().pl(21).text_size(T.text.sm).text_color(t.muted).child(f ? `Sent each turn: ${B.loadLine(B.loadOf(f))}` : ""));

  // Why Save is off, beside the button; the check just above lists every problem in fleetctl's words.
  const whyNot = S.saving ? "" : B.whyNotSaved(d, checked());
  const save = v_flex().id("mp-bld-save").px(T.pad.card).py(T.sp.lg).gap(T.sp.md).border_t_1().border_color(t.border)
    .child(h_flex().gap(T.sp.lg).items_center()
      .child(div().text_size(T.text.sm).text_color(t.muted).child("Save for"))
      .child(segmented(t, "mp-bld-scope", TM.SCOPES, S.scope, (cx2, v) => { S.scope = v; cx2.notify(); }))
      .child(div().flex_1().min_w(0).text_size(T.text.xs).text_color(t.dim).whitespace_normal()
        .child(S.scope === "fleet" ? "Opens a Task that adds it to FleetCommand's built-in library; reviewed and shipped with the next upgrade." : `Writes ${sd?.name ?? "this project"}'s own copy in its repo now.`)))
    .when(S.scope === "fleet", (e) => e.child(h_flex().gap(T.sp.lg).items_center().child(div().text_size(T.text.sm).text_color(t.muted).child("Why")).child(div().flex_1().min_w(0).child(inputEl("why")))))
    .when(Boolean(S.saveErr), (e) => e.child(div().id("mp-bld-saveerr").text_size(T.text.sm).text_color(BAD).whitespace_normal().child(`Not saved: ${S.saveErr}`)))
    .when(Boolean(S.saved), (e) => e.child(h_flex().id("mp-bld-saved").gap(T.sp.md).items_start().child(iconEl("check", OK, 14))
      .child(div().flex_1().min_w(0).text_size(T.text.sm).text_color(OK).whitespace_normal().child(S.saved.line))))
    .child(h_flex().gap(T.sp.md).items_start()
      .child(button(t, "mp-bld-save-btn", S.saving ? "Saving…" : "Save template", (_e, cx2) => { saveAgent(cx2); }, { primary: !S.saved, disabled: S.saving || blockers.length > 0 }))
      .child(div().id("mp-bld-save-why").flex_1().min_w(0).pt(T.sp.xs).text_size(T.text.sm).text_color(whyNot === "Checking…" ? t.muted : WARN).whitespace_normal().child(whyNot))
      .child(button(t, "mp-bld-reset", "Start over", (_e, cx2) => { openBuilder({ root: S.root, rows: S.rows, fleet: S.fleet }); cx2.notify(); }, { ghost: true })));

  // "Use on a Task...": after a save for this project the template exists, so a Task can name it as its agent.
  const useBox = v_flex().id("mp-bld-use").px(T.pad.card).py(T.sp.lg).gap(T.sp.sm).border_t_1().border_color(t.border)
    .child(div().text_size(T.text.sm).font_semibold().child("Use on a Task…"))
    .child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(S.saved?.scope === "project" ? `Sets the Task's agent to ${S.saved.slug}; the Director starts it like any other.` : S.saved ? "Available once the built-in template has shipped: the Task that adds it must be reviewed first." : "Save the template first; then name a Task to use it on."))
    .when(S.saved?.scope === "project", (e) => e.child(h_flex().gap(T.sp.md).items_center().child(inputEl("task", 300)).child(button(t, "mp-bld-use-btn", S.using ? "Setting…" : "Set agent", (_e, cx2) => { useOnTask(cx2); }, { small: true, primary: true }))))
    .when(Boolean(S.usedOn), (e) => e.child(h_flex().id("mp-bld-used").gap(T.sp.md).items_start().child(iconEl("check", OK, 14))
      .child(div().flex_1().min_w(0).text_size(T.text.sm).text_color(OK).whitespace_normal().child(`Task ${S.usedOn.task} now uses ${S.usedOn.slug}.`))))
    .when(Boolean(S.useErr), (e) => e.child(div().id("mp-bld-usererr").text_size(T.text.sm).text_color(BAD).whitespace_normal().child(`Not set: ${S.useErr}`)));

  // The title row and the way tabs are two rows, so a narrow window never squeezes the title (the PC's window did).
  const head = v_flex().px(T.pad.card).pt(T.pad.card).pb(T.sp.md).gap(T.sp.md)
    .child(h_flex().gap(T.sp.lg).items_center()
      .child(button(t, "mp-bld-back", "Templates", (_e, cx2) => { onBack(cx2); }, { small: true, ghost: true, iconName: "chevron-left" }))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(T.text.base).font_semibold().whitespace_nowrap().child("New agent"))
        .child(div().text_size(T.text.xs).text_color(t.dim).truncate().child("Every way fills one draft"))))
    .child(ways);

  const leftCard = (narrow ? card(t, "mp-bld-left").w_full() : card(t, "mp-bld-left").flex_1()).min_w(0).child(head).child(left);
  const rightCard = (narrow ? card(t, "mp-bld-right").w_full().min_w(0) : card(t, "mp-bld-right").w(460).flex_none())
    .child(cardHeader(t, "The agent this makes", p ? badge(p.ok ? "check passes" : "check fails", p.ok ? OK : BAD) : null, "What fleetctl agent template new --dry-run prints for these choices"))
    .child(made).child(checkBox).when(showSave, (e) => e.child(save).child(useBox));
  return (narrow ? v_flex().id("mp-bld-stack").w_full() : h_flex().id("mp-bld-side").items_start()).gap(T.sp.xl).child(leftCard).child(rightCard);
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./builderview.js";
import { registerMod } from "./modreg.js";
registerMod("builderview", SELF_MOD);
