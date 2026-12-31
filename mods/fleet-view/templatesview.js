// Agents > Templates (task P27.SS3.SH1.T3; mock-up 4, owner decisions D1 and D4, ADR 0013).
// Left: every template the selected project sees (rank, class, model, source), read with
// `fleetctl agent template list --json --root <project>`. Right: the one picked, read with
// `agent template show <slug> --json`: the six fields as controls, the live check result and what a turn sends.
// Save asks "This project" or "Every project" and runs `agent template set <slug> ... --scope project|fleet`;
// fleetctl runs the template check first and refuses a template that fails it, so a refused save changes nothing
// and the page shows the reasons. FleetView never writes the template file itself (spec E1).
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { shared, setShared } from "herdr";
import { scrollY, demo, hp, button, card, cardHeader, empty, iconEl, cachedSpacedock, currentSlug, listProjects, showCenter, OK, WARN, BAD, INFO, liveHandle, pause } from "./lib.js";
import { longBox, longBoxState, segmented, switchEl } from "./form.js";
import { skeleton } from "./ide.js";
import * as M from "./templatesmodel.js";
import { builderView, builderOpen, openBuilder, closeBuilder, devBuilder, setBuilderContext, projectFolder } from "./builderview.js";

const S = (globalThis.__fvTemplates ??= {
  slug: null, root: "", fleet: "local", folderErr: "", rows: [], listErr: "", listAt: 0, busy: false,
  sel: null, show: null, showErr: "", showBusy: false, orig: null, draft: null,
  scope: "project", saving: false, result: null, refusal: null, inputs: {}, filled: {}, ask: 0, first: null, projErr: "",
});

const RELOAD_MS = 30000; // the list is read again this often while the page is open (a change from this page reads it at once)
const PROJECTS_WAIT_MS = 3000; // how long the page waits, once, for the projects after a start
const SAMPLE = [
  { slug: "builder", title: "Builder agent", rank: "commander", class: "claude-code", model: "sonnet", effort: "medium", source: "built-in", check: { ok: true, problems: 0 }, load: { skills: 1, tools: 6, mcp_servers: 0 } },
  { slug: "test-runner", title: "Test runner agent", rank: "lieutenant", class: "claude-code", model: "haiku", effort: "low", source: "built-in", check: { ok: true, problems: 0 }, load: { skills: 0, tools: 3, mcp_servers: 0 } },
];
const sampleShow = (slug) => {
  const r = SAMPLE.find((x) => x.slug === slug) ?? SAMPLE[0];
  return { slug: r.slug, title: r.title, source: r.source, path: `agents/templates/${r.slug}.toml`,
    fields: { slug: r.slug, title: r.title, rank: r.rank, role: `${r.title}: sample.`, class: r.class, model: r.model, effort: r.effort, skills: [], machines: [], tools: { allow: ["Read", "Bash"], mcp: [], read_only: false }, done: { checked_by: "the First Mate", steps: "Sample." } },
    check: { ok: true, problems: [] }, skills: [], load: r.load };
};

const pickedProject = () => shared("mp.view")?.slug ?? currentSlug();
export const templatesProject = () => pickedProject() ?? S.first;
export function openTemplates(slug = null) {
  setShared("mp.view", { kind: "templates", ...(slug ? { slug } : {}), at: Date.now() });
  showCenter("mp-view");
}

// The text boxes, made outside the drawing pass (an InputState made while drawing throws).
async function ensureInputs() {
  await null;
  const make = (k, placeholder) => { S.inputs[k] = liveHandle(S.inputs[k]); if (!S.inputs[k]) { try { S.inputs[k] = InputState.new({ placeholder }); } catch { S.ask = 0; } } };
  const makeLong = (k, placeholder) => { try { S.inputs[k] = longBoxState(liveHandle(S.inputs[k]), placeholder); } catch { S.ask = 0; } };
  makeLong("role", "What this agent does"); make("model", "Model"); makeLong("done", "What done means");
  make("skill", "Add a skill"); make("tool", "Add a tool"); make("why", "Why (goes in the Task)");
  // Boxes made anew (a change of look releases the old ones) take the draft's texts (task P30.SS2.SH4.T16).
  for (const k of TEXT_BOXES) if (!isFilled(k)) fillBox(k);
}
const val = (k) => { try { return String(S.inputs[k]?.value() ?? ""); } catch { return ""; } };
const setVal = (k, v) => { try { S.inputs[k]?.set_value(v); return true; } catch { return false; } };

const TEXT_BOXES = ["role", "model", "done"];
const BOXES = [...TEXT_BOXES, "skill", "tool", "why"];
// A box counts only once the draft's text was put in it: an empty new one is not the user's change.
const isFilled = (k) => Boolean(liveHandle(S.inputs[k])) && S.filled?.[k] === S.inputs[k];
const fillBox = (k) => { if (S.draft && S.inputs[k] && setVal(k, S.draft[k])) (S.filled ??= {})[k] = S.inputs[k]; };

// The boxes hold role, model and done means; the draft takes them each draw and before a save.
function syncDraft() {
  const d = S.draft;
  if (!d) return;
  for (const k of TEXT_BOXES) if (isFilled(k)) d[k] = k === "model" ? val(k).trim() : val(k);
}
function fillInputs() {
  if (!S.draft) return;
  TEXT_BOXES.forEach(fillBox);
  setVal("skill", ""); setVal("tool", ""); setVal("why", "");
}

export async function loadTemplates({ force = false } = {}) {
  if (S.busy) return;
  if (!force && S.slug === templatesProject() && S.listAt && Date.now() - S.listAt < RELOAD_MS) return;
  S.busy = true;
  try {
    await ensureInputs();
    if (!pickedProject()) {
      const first = async () => M.projectFor(null, await listProjects().then((all) => { S.projErr = ""; return all; }, (e) => { S.projErr = String(e?.message ?? e); return []; }));
      S.first = await first();
      // Straight after a start the live values hold no project yet: wait for them once before saying there is none
      // (task P30.SS2.SH4.T1).
      for (const end = Date.now() + PROJECTS_WAIT_MS; !S.first && !S.listAt && !demo() && Date.now() < end; S.first = await first()) await pause(250);
    }
    const slug = templatesProject();
    if (S.slug !== slug) { S.slug = slug; S.sel = null; S.show = null; S.draft = null; S.orig = null; S.result = null; S.refusal = null; }
    const at = slug && !demo() ? await projectFolder(slug) : { root: "", fleet: "local", err: "" };
    S.root = at.root; S.fleet = at.fleet; S.folderErr = at.err;
    if (demo()) { S.rows = M.rowsOf({ templates: SAMPLE }); S.listErr = ""; }
    else {
      const list = M.onMachine({ positional: ["agent", "template", "list"] }, S.fleet);
      const r = await hp(list.positional, { json: true, ...(S.root ? { root: S.root } : {}) }, 30000);
      if (r.ok && r.json) { S.rows = M.rowsOf(r.json); S.listErr = ""; }
      else S.listErr = String(r.err || "fleetctl gave no answer").split(/\r?\n/)[0];
    }
    S.listAt = Date.now();
    if (!S.sel && S.rows.length) await pickTemplate(S.rows[0].slug, null);
    else if (S.sel) await loadShow(S.sel, { keepDraft: true });
  } finally { S.busy = false; }
}

async function loadShow(slug, { keepDraft = false } = {}) {
  S.showBusy = true;
  try {
    let json = null;
    if (demo()) json = sampleShow(slug);
    else {
      const show = M.onMachine({ positional: ["agent", "template", "show", slug] }, S.fleet);
      const r = await hp(show.positional, { json: true, ...(S.root ? { root: S.root } : {}) }, 30000);
      if (r.ok && r.json) { json = r.json; S.showErr = ""; } else S.showErr = String(r.err || "fleetctl gave no answer").split(/\r?\n/)[0];
    }
    if (!json) { S.show = null; return; }
    S.show = json;
    S.orig = M.draftOf(json);
    if (!keepDraft || !S.draft) { S.draft = M.draftOf(json); fillInputs(); }
  } finally { S.showBusy = false; }
}

export async function pickTemplate(slug, cx) {
  S.sel = slug; S.result = null; S.refusal = null; S.draft = null; S.show = null;
  cx?.notify();
  await loadShow(slug);
  cx?.notify();
}

// Palette driver (`templates:<project>|<op>|<arg>`): shows the page without the pointer, so a check can drive the real window.
const until = async (ok, ms = 90000) => { for (let t = 0; !ok() && t < ms; t += 50) await pause(50); return ok(); };
export async function devTemplates(slug, op, arg = "") {
  if (slug) setShared("mp.project", slug);
  const cx = { notify() {}, spawn: (fn) => fn(cx) };
  // A slow machine reads a template after the next command arrives: each op waits for what it needs.
  if (op === "open" || op === "") { S.listAt = 0; closeBuilder(); await until(() => !S.busy, 5000); await loadTemplates({ force: true }); return; }
  // The New agent builder (task P27.SS4.SH1.T3): `new` opens it, then from, kit, name, bset, badd, bdel, bsave and use drive it.
  // They go straight into the builder's own queue, in the order they arrive. Each one opens the builder itself if it is not open, so a
  // slow machine (the PC's window) that reads a command late, or a reload of the mod, cannot leave a later command with no builder.
  if (op === "new") { await devBuilder("new"); return; }
  if (["from", "kit", "name", "bset", "badd", "bdel", "bsave", "use", "way", "step", "next", "back", "job", "draft", "droppedsample"].includes(op)) { await devBuilder(op, arg); return; }
  await until(() => !S.busy && !S.showBusy && S.listAt > 0);
  if (op === "pick" && arg) { await pickTemplate(arg, cx); await until(() => S.draft && S.sel === arg); }
  else if (op === "set" && (await until(() => S.draft))) {
    const [k, ...rest] = arg.split("="); const v = rest.join("=");
    if (k === "effort" || k === "class" || k === "model") { S.draft[k] = v; if (k === "model") setVal("model", v); }
    else if (k === "scope") S.scope = v === "fleet" ? "fleet" : "project";
  } else if (op === "save") await saveTemplate(cx);
}

export async function saveTemplate(cx) {
  if (S.saving || !S.draft || !S.sel) return;
  syncDraft();
  const changes = M.changesOf(S.draft, S.orig);
  if (!Object.keys(changes).length) return;
  S.saving = true; S.result = null; S.refusal = null; cx?.notify();
  const slug = S.sel, scope = S.scope;
  try {
    // "This project" needs that project's folder: without it fleetctl would write in FleetView's own (task P30.SS2.SH4.T1).
    if (scope === "project" && !S.root && !demo()) {
      const f = await projectFolder(S.slug);
      if (!f.root) { S.refusal = [f.err]; S.refusedBy = "folder"; return; }
      S.root = f.root; S.fleet = f.fleet; S.folderErr = "";
    }
    S.refusedBy = "check";
    const made = M.setCall(slug, changes, { scope, why: val("why"), root: S.root });
    const call = scope === "project" ? M.onMachine(made, S.fleet) : made;
    const r = demo() ? { ok: true, out: scope === "fleet" ? "Task P0.T1 created in FleetCommand's plan for the change" : `Template ${slug} updated in demo`, err: "" } : await hp(call.positional, call.options, 60000);
    if (r.ok) {
      S.result = M.savedOf(r.out, scope);
      S.listAt = 0; S.draft = null;
      await loadTemplates({ force: true });
    } else S.refusal = M.refusalOf(r.err || r.out);
  } finally { S.saving = false; cx?.notify(); }
}

// ------------------------------------------------------------ the view

const safe = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_");
const badge = (text, color) => div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${color}22`).text_size(T.text.xs).font_medium().text_color(color).child(text);
const SOURCE_COLOR = { "built-in": INFO, "project-override": WARN, project: OK };

export function templatesView(ws, t, cx) {
  const slug = templatesProject();
  const stale = S.slug !== slug || !S.listAt || Date.now() - S.listAt > RELOAD_MS;
  if (stale && !S.busy) cx.spawn(async (cx) => { await loadTemplates(); cx.notify(); });
  // The list is not due but the boxes are gone: make them again now. Only a box that came back asks for a drawing.
  else if (!S.busy && S.draft && BOXES.some((k) => !liveHandle(S.inputs[k]))) cx.spawn(async (cx) => { await ensureInputs(); if (BOXES.some((k) => liveHandle(S.inputs[k]))) cx.notify(); });
  syncDraft();

  if (!slug && !demo()) return card(t, "mp-tpl-none").child(S.listAt ? empty(t, S.projErr ? "The projects could not be read, so whether there is one is not known. The page tries again by itself." : "There is no project yet. Add one, and this page shows the templates it sees (its own copies and the built-in ones).") :div().px(T.pad.card).py(T.pad.card).child(skeleton(t, 4)));
  const sd = slug ? cachedSpacedock(slug) : null;
  setBuilderContext({ root: S.root, rows: S.rows, fleet: S.fleet, slug }); // the builder starts from what this page has read
  if (builderOpen()) return builderView(t, sd, cx, { rows: S.rows, width: ws?.contentW?.(), onBack: (cx2) => { closeBuilder(); S.listAt = 0; cx2.notify(); } });

  // New agent (the owner's D1: a New agent button on Agents > Templates opens the builder).
  const newBtn = button(t, "mp-tpl-new", "New agent", (_e, cx2) => { openBuilder({ root: S.root, rows: S.rows, fleet: S.fleet, slug: S.slug }); cx2.notify(); }, { small: true, primary: true, iconName: "plus" });
  const { narrow, slim } = M.layoutOf(ws?.contentW?.());
  // Over the template, the list keeps to a few rows and scrolls, so the picked one stays in sight.
  const rowsBox = (el) => (narrow ? scrollY("mp-tpl-rows", el.max_h(260), { grow: false }) : el.id("mp-tpl-rows"));
  const list = (narrow ? card(t, "mp-tpl-list").w_full() : card(t, "mp-tpl-list").w(340)).flex_none()
    .child(cardHeader(t, "Templates", newBtn, S.listAt ? `${S.listErr && !S.rows.length ? "Templates: how many is not known," : M.plural(S.rows.length, "template")} for ${sd?.name ?? slug ?? "this project"}` : "Reading…"))
    .child(S.listErr ? div().px(T.pad.card).pb(T.pad.card).text_size(T.text.sm).text_color(BAD).whitespace_normal().child(`Could not read the templates: ${S.listErr}`)
      : !S.listAt ? div().px(T.pad.card).pb(T.pad.card).child(skeleton(t, 4))
      : S.rows.length ? rowsBox(v_flex().children(S.rows.map((r) => {
        const on = r.slug === S.sel;
        return v_flex().id(`mp-tpl-${safe(r.slug)}`).px(T.pad.card).py(T.sp.md).gap(T.sp.xxs).cursor_pointer().border_t_1().border_color(t.border)
          .bg(on ? t.raised : "#00000000").when(!on, (e) => e.hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => { pickTemplate(r.slug, cx); })
          .child(h_flex().gap(T.sp.md).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).font_semibold().text_color(on ? t.accent : t.foreground).child(r.slug))
            .when(!r.ok, (e) => e.child(badge("check fails", BAD)))
            .child(badge(M.sourceWord(r.source), SOURCE_COLOR[r.source] ?? INFO)))
          .child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(`${r.rank} · ${r.class} · ${r.model} · ${r.effort}`));
      })))
      : empty(t, "No templates."));

  return (narrow ? v_flex().id("mp-tpl-stack").w_full() : h_flex().id("mp-tpl-side").items_start()).gap(T.sp.xl).child(list).child(detail(t, sd, cx, { narrow, slim }));
}

function detail(t, sd, cx, { narrow = false, slim = false } = {}) {
  const d = S.draft, shw = S.show;
  const box = (narrow ? card(t, "mp-tpl-detail").w_full() : card(t, "mp-tpl-detail").flex_1()).min_w(0);
  if (S.showErr && !shw) return box.child(empty(t, `Could not read ${S.sel ?? "the template"}: ${S.showErr}`));
  if (!d || !shw) return box.child(div().px(T.pad.card).py(T.pad.card).child(S.sel ? skeleton(t, 5) : empty(t, "Pick a template.")));
  const changes = M.changesOf(d, S.orig), dirty = Object.keys(changes).length > 0;
  const check = M.checkOf(shw);
  const missing = new Set((shw.skills ?? []).filter((s) => (s.machines ?? []).some((m) => m.found === false)).map((s) => s.name));

  const label = (text) => div().w(110).flex_none().pt(T.sp.sm).text_size(T.text.sm).text_color(t.muted).child(text);
  const rowOf = (text, ...kids) => (slim ? v_flex().w_full().gap(T.sp.xs) : h_flex().w_full().gap(T.sp.lg).items_start()).child(label(text))
    .child((slim ? v_flex().w_full() : v_flex().flex_1()).min_w(0).gap(T.sp.sm).children(kids));
  // Stop the press before workspace.js mp-view steals the keyboard (task P31.SS1.SH1.T29).
  const inputEl = (k, w) => {
    if (!liveHandle(S.inputs[k])) return div();
    const sized = (e) => (w ? e.w(w).flex_none() : e.w_full().min_w(0));
    return sized(h_flex()).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(sized(Input.new(S.inputs[k])).h(T.h.input).px(T.sp.md).rounded(T.r.ctrl).border_1().border_color(t.border).bg(t.background).text_size(T.text.sm).text_color(t.foreground));
  };
  const chip = (id, text, on, onClick, { x = false, color = null, tip = null } = {}) => h_flex().id(id).h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).rounded(T.r.ctrl).items_center().cursor_pointer()
    .border_1().border_color(on ? t.accent : t.border).bg(on ? t.raised : "#00000000").when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .on_click((_e, cx) => { onClick(cx); cx.notify(); })
    .child(div().text_size(T.text.sm).text_color(color ?? (on ? t.foreground : t.muted)).child(text))
    .when(x, (e) => e.child(iconEl("x", t.dim, 10)));
  const wrap = (id, kids) => h_flex().id(id).flex_wrap().gap(T.sp.sm).items_center().children(kids);
  const longEl = (k) => (liveHandle(S.inputs[k]) ?longBox(t, S.inputs[k]) : div());
  const addRow = (k, id, onAdd) => h_flex().gap(T.sp.md).items_center().child(inputEl(k, 220)).child(button(t, id, "Add", (_e, cx) => { onAdd(cx); cx.notify(); }, { small: true, iconName: "plus" }));
  const adder = (k, field) => (cx) => { d[field] = M.withWord(d[field], val(k)); setVal(k, ""); };

  const title = h_flex().px(T.pad.card).pt(T.pad.card).pb(T.sp.md).gap(T.sp.md).items_center()
    .child(v_flex().flex_1().min_w(0)
      .child(div().text_size(T.text.base).font_semibold().child(`${shw.slug}: ${shw.title}`))
      .child(div().text_size(T.text.xs).text_color(t.dim).truncate().child(`${M.sourceWord(shw.source)} · ${shw.path}`)))
    .child(badge(M.sourceWord(shw.source), SOURCE_COLOR[shw.source] ?? INFO));

  const fields = v_flex().px(T.pad.card).pb(T.pad.card).gap(T.sp.lg)
    .child(rowOf("Role", longEl("role")))
    .child(rowOf("Program", wrap("mp-tpl-class", M.CLASSES.map((c) => chip(`mp-tpl-class-${c}`, c, d.class === c, () => { d.class = c; })))))
    .child(rowOf("Model", inputEl("model", 260), wrap("mp-tpl-models", M.MODEL_SUGGESTIONS.map((m) => chip(`mp-tpl-model-${safe(m)}`, m, d.model === m, () => { d.model = m; setVal("model", m); })))))
    .child(rowOf("Effort", segmented(t, "mp-tpl-effort", M.EFFORTS.map((e) => [e, e]), d.effort, (cx, v) => { d.effort = v; cx.notify(); })))
    .child(rowOf("Skills", wrap("mp-tpl-skills", d.skills.length ? d.skills.map((s, i) => chip(`mp-tpl-skill-${i}`, s, true, () => { d.skills = M.without(d.skills, s); }, { x: true, color: missing.has(s) ? BAD : null, tip: missing.has(s) ? "Not found on every machine" : "Remove" })) : [div().text_size(T.text.sm).text_color(t.dim).child("none")]), addRow("skill", "mp-tpl-skill-add", adder("skill", "skills"))))
    .child(rowOf("Tools", wrap("mp-tpl-tools", d.tools.length ? d.tools.map((s, i) => chip(`mp-tpl-tool-${i}`, s, true, () => { d.tools = M.without(d.tools, s); }, { x: true, tip: "Remove" })) : [div().text_size(T.text.sm).text_color(t.dim).child("none")]), addRow("tool", "mp-tpl-tool-add", adder("tool", "tools"))))
    .child(rowOf("MCP servers", wrap("mp-tpl-mcp", [...new Set([...M.MCP_SERVERS, ...d.mcp])].map((s) => chip(`mp-tpl-mcp-${safe(s)}`, s, d.mcp.includes(s), () => { d.mcp = M.toggled(d.mcp, s); }))),
      h_flex().gap(T.sp.md).items_center()
        .child(switchEl(t, "mp-tpl-ro", d.readOnly, (cx) => { if (!S.orig.readOnly) { d.readOnly = !d.readOnly; cx.notify(); } }, S.orig.readOnly))
        .child(div().text_size(T.text.sm).text_color(t.muted).child(S.orig.readOnly ? "Read-only (fleetctl cannot turn this off yet)" : "Read-only: no tool that changes files"))))
    .child(rowOf("Machines", wrap("mp-tpl-machines", M.MACHINES.map((m) => chip(`mp-tpl-machine-${m}`, m, d.machines.includes(m), () => { d.machines = M.toggled(d.machines, m); }))),
      div().text_size(T.text.xs).text_color(t.dim).child(d.machines.length ? "Only on these machines" : "Any machine")))
    .child(rowOf("Done means", longEl("done"), div().text_size(T.text.xs).text_color(t.dim).child(`Checked by ${shw.fields?.done?.checked_by ?? "the First Mate"}`)));

  const checkBox = v_flex().px(T.pad.card).py(T.sp.lg).gap(T.sp.xs).border_t_1().border_color(t.border).id("mp-tpl-check")
    .child(h_flex().gap(T.sp.md).items_start().child(div().flex_none().pt(2).child(iconEl(check.ok ? "check" : "alert", check.ok ? OK : BAD, 14)))
      .child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.sm).font_medium().text_color(check.ok ? OK : BAD).child(check.ok ? "Check passes: every skill found, the model fits the program, the effort is allowed" : "Check fails")))
    .children(check.lines.map((l) => div().pl(22).text_size(T.text.sm).text_color(BAD).whitespace_normal().child(l)))
    .child(div().pl(22).text_size(T.text.sm).text_color(t.muted).child(`Sent each turn: ${M.loadLine(shw.load)}`));

  const save = v_flex().px(T.pad.card).py(T.sp.lg).gap(T.sp.md).border_t_1().border_color(t.border).id("mp-tpl-save")
    .child(h_flex().gap(T.sp.lg).items_center()
      .child(div().text_size(T.text.sm).text_color(t.muted).child("Save for"))
      .child(segmented(t, "mp-tpl-scope", M.SCOPES, S.scope, (cx, v) => { S.scope = v; cx.notify(); }))
      .child(div().flex_1().min_w(0).text_size(T.text.xs).text_color(t.dim).whitespace_normal()
        .child(S.scope === "fleet" ? "Opens a Task that changes FleetCommand's built-in library; reviewed and shipped with the next upgrade." : `Writes ${sd?.name ?? "this project"}'s own copy in its repo now.`)))
    .when(S.scope === "fleet", (e) => e.child(h_flex().gap(T.sp.lg).items_center().child(div().text_size(T.text.sm).text_color(t.muted).child("Why")).child(div().flex_1().min_w(0).child(inputEl("why")))))
    .when(Boolean(S.refusal), (e) => e.child(v_flex().id("mp-tpl-refusal").gap(T.sp.xs).p(T.sp.lg).rounded(T.r.ctrl).bg(`${BAD}18`).border_1().border_color(BAD)
      .child(div().text_size(T.text.sm).font_semibold().text_color(BAD).child(S.refusedBy === "folder" ? "Not saved. Nothing was changed." : "Not saved: the check refused it. Nothing was changed."))
      .children((S.refusal ?? []).map((l) => div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(l)))))
    .when(Boolean(S.result), (e) => e.child(h_flex().id("mp-tpl-saved").gap(T.sp.md).items_start().child(iconEl("check", OK, 14))
      .child(div().flex_1().min_w(0).text_size(T.text.sm).text_color(OK).whitespace_normal().child(S.result.line))))
    .child(h_flex().gap(T.sp.md).items_center()
      .child(button(t, "mp-tpl-save-btn", S.saving ? "Saving…" : "Save", (_e, cx) => { saveTemplate(cx); }, { primary: dirty && !S.saving }))
      .child(button(t, "mp-tpl-revert", "Revert", (_e, cx) => { S.draft = M.draftOf(S.show); S.refusal = null; S.result = null; fillInputs(); cx.notify(); }, { ghost: true }))
      .child(div().text_size(T.text.xs).text_color(t.dim).child(dirty ? `Changed: ${Object.keys(changes).join(", ")}` : "No changes yet")));

  return box.child(title).child(fields).child(checkBox).child(save);
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./templatesview.js";
import { registerMod } from "./modreg.js";
registerMod("templatesview", SELF_MOD);
