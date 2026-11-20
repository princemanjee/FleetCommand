// Decisions. What waits on you, by project, from each firstmate home in firstmate-homes.json.
// Sources per project:
//   data/project-decisions/<Project>.json   { project, task, source, decisions: [{ key, title, options: [...],
//                                             recommended (the first option), blocking, note }] }  (firstmate keeps it)
//   the home's work queue                   every item held for the owner (a free-text decision)
//   blocked plan tasks                      every blocked task of lib.taskSets that no decision covers ("From the plan")
// Your answers are appended to data/project-decisions/<Project>.answers.jsonl ({ key, choice, text, at };
// the newest line per key counts).
// Alert (shared "mp.decisions", drawn on the activity bar icon): yellow = decisions wait and the project
// still has an agent working; red = decisions wait and nothing of that project is working.
import * as fs from "fs/promises";
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { setShared, shared } from "herdr";
import { demo, arr, b64, button, card, empty, toast, iconEl, fmHomes, fmExec, fmBacklog, listAllProjects, liveAgent, projectBase, taskSets, selectProject, showCenter, OK, WARN, BAD, INFO } from "./lib.js";

const G = (globalThis.__fvDec3 ??= { at: 0, busy: 0, raw: [], projects: [], filter: null, lastSlug: undefined });
const EVERY = 60000;
const safe = (s) => String(s ?? "").replace(/[^A-Za-z0-9._-]/g, "");
const where = (h) => h.machine ?? "this computer";
const sameHome = (a, b) => (a.machine ?? null) === (b.machine ?? null) && a.home === b.home;
function unb64(s) {
  try {
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const bytes = [];
    let buf = 0, bits = 0;
    for (const c of String(s).replace(/[^A-Za-z0-9+/]/g, "")) { buf = (buf << 6) | A.indexOf(c); bits += 6; if (bits >= 8) { bits -= 8; bytes.push((buf >> bits) & 255); } }
    return decodeURIComponent(bytes.map((b) => `%${b.toString(16).padStart(2, "0")}`).join(""));
  } catch { return ""; }
}
const blocks = (text) => {
  const out = {};
  for (const part of String(text ?? "").split(/^@@ /m)) { const nl = part.indexOf("\n"); if (nl > 0) out[part.slice(0, nl).trim()] = part.slice(nl + 1); }
  return out;
};

// One home: its decision files (with their answers) and its held work-queue items, per project.
async function loadHome(h) {
  const local = async (d) => {
    const dir = `${d}/data/project-decisions`;
    const names = (await fs.readdir(dir).catch(() => [])).sort();
    const decs = [], ans = [];
    for (const f of names) {
      if (f.endsWith(".json")) decs.push(`@@ ${f.slice(0, -5)}\n${await fs.readFile(`${dir}/${f}`, "utf8").catch(() => "")}`);
      else if (f.endsWith(".answers.jsonl")) ans.push(`@@ ${f.slice(0, -14)}\n${await fs.readFile(`${dir}/${f}`, "utf8").catch(() => "")}`);
    }
    const bl = await fs.readFile(`${d}/data/backlog.md`, "utf8").catch(() => "");
    return `${decs.join("\n")}\n@@ANS\n${ans.join("\n")}\n@@BACKLOG\n${bl}`;
  };
  const sh = `for f in "$d"/data/project-decisions/*.json; do [ -f "$f" ] && { echo "@@ $(basename "$f" .json)"; cat "$f"; echo; }; done; echo @@ANS; for f in "$d"/data/project-decisions/*.answers.jsonl; do [ -f "$f" ] && { echo "@@ $(basename "$f" .answers.jsonl)"; cat "$f"; echo; }; done; echo @@BACKLOG; cat "$d/data/backlog.md" 2>/dev/null; true`;
  const out = await fmExec(h, local, sh, 20000);
  const [filesPart, rest = ""] = out.split(/^@@ANS\n/m);
  const [ansPart, backlog = ""] = rest.split(/^@@BACKLOG\n/m);
  const files = blocks(filesPart), answers = blocks(ansPart);
  const answered = (proj) => {
    const m = new Map();
    for (const line of String(answers[proj] ?? "").split("\n")) { try { const j = JSON.parse(line.replace(/^\uFEFF/, "")); if (j?.key) m.set(String(j.key), j); } catch {} }
    return m;
  };
  const groups = new Map();
  const group = (proj) => groups.get(proj) ?? groups.set(proj, { project: proj, h, source: "", tasks: [], items: [] }).get(proj);
  const covered = new Set();
  for (const [proj, text] of Object.entries(files)) {
    let j = null;
    try { j = JSON.parse(text.replace(/^\uFEFF/, "")); } catch {}
    if (!j) continue;
    const g = group(proj), ans = answered(proj);
    g.source = j.source ?? "";
    if (j.task) { covered.add(String(j.task)); g.tasks.push(String(j.task)); }
    for (const x of arr(j.decisions)) {
      if (!x?.key || !x.title) continue;
      g.items.push({ project: proj, key: String(x.key), title: x.title, options: arr(x.options).map(String), recommended: x.recommended !== false, blocking: Boolean(x.blocking), note: x.note ?? "", why: x.why ?? "", answer: ans.get(String(x.key)) ?? null,
        links: arr(x.tasks ?? x.task ?? x.plan).map(String) });
    }
  }
  // Items held for the owner in the work queue that no decisions file covers: one free-text decision each.
  for (const row of fmBacklog(backlog)) {
    if (row.status !== "blocked" || covered.has(row.id) || !row.repo) continue;
    const g = group(row.repo), ans = answered(row.repo);
    g.items.push({ project: row.repo, key: row.id, title: row.title, options: [], recommended: false, blocking: true, note: unb64(String(row.hold ?? "").replace(/^fm-hold-v1:/, "")) || row.desc || "", answer: ans.get(row.id) ?? null, held: true, links: [] });
  }
  return [...groups.values()].filter((g) => g.items.length || g.tasks.length);
}

// Does a plan task ask the same thing as a decision? Explicit links win; otherwise the task's
// own words (minus filler and the project's name) must mostly appear in the decision's title and options.
const FILLER = new Set("the and for with your you our are was not yet now this that what which where when how from into about choice choose call calls captain decision decisions decide owner waiting".split(" "));
const words = (s, drop) => new Set(String(s ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !FILLER.has(w) && w !== drop));
export function coveringDecision(g, x) {
  const byLink = g.items.find((d) => d.key === x.id || d.links.includes(x.id));
  if (byLink) return byLink;
  const tw = words(x.title, g.project.toLowerCase());
  if (!tw.size) return null;
  let best = null, bestN = 0;
  for (const d of g.items) {
    if (d.held) continue;
    const dw = (d._w ??= words([d.title, ...d.options].join(" "), g.project.toLowerCase()));
    let n = 0;
    for (const w of tw) if (dw.has(w)) n++;
    const ok = tw.size === 1 ? n === 1 : n >= 2 && n * 2 >= tw.size;
    if (ok && n / tw.size > bestN) { best = d; bestN = n / tw.size; }
  }
  return best;
}

// The page's whole content, from the loaded homes and the projects (listAllProjects): one group
// per project, decisions merged across homes (newest answer wins; every home that holds a decision gets the answer),
// then every blocked task (lib.taskSets, deduped across homes, epics skipped) that is not a decision itself.
export function build(projects) {
  const groups = new Map();
  const groupOf = (key, name) => groups.get(key) ?? groups.set(key, { key, project: name, homes: [], items: [], plan: [], tasks: new Set(), ps: [] }).get(key);
  for (const r of G.raw ?? []) {
    const g = groupOf(`fm:${r.project}`, r.project);
    if (!g.homes.some((h) => sameHome(h, r.h))) g.homes.push(r.h);
    for (const id of r.tasks) g.tasks.add(id);
    for (const it of r.items) {
      let m = g.items.find((x) => x.key === it.key);
      if (!m) { m = { ...it, homes: [], answer: null, also: [] }; g.items.push(m); }
      if (!m.homes.some((h) => sameHome(h, r.h))) m.homes.push(r.h);
      if (it.answer && (!m.answer || String(it.answer.at ?? "") > String(m.answer.at ?? ""))) m.answer = it.answer;
    }
  }
  for (const g of groups.values()) g.items.sort((a, b) => Number(Boolean(a.held)) - Number(Boolean(b.held)));
  for (const p of projects ?? []) {
    if (p.loose) continue;
    const key = projectBase(p);
    const name = p.fm ? String(p.dir ?? p.name ?? "").split("/").pop() : p.name;
    if (groups.has(key) || arr(p.tasks).some((x) => x.status === "blocked")) groupOf(key, name).ps.push(p);
  }
  for (const it of taskSets(projects ?? []).blocked) {
    const key = projectBase(it.p);
    const g = groupOf(key, it.p.fm ? String(it.p.dir ?? it.p.name ?? "").split("/").pop() : it.p.name);
    if (g.tasks.has(it.x.id) || g.items.some((d) => d.held && d.key === it.x.id)) continue;
    const d = coveringDecision(g, it.x);
    if (d) d.also.push(it); else g.plan.push(it);
  }
  const out = [...groups.values()].filter((g) => g.items.length || g.plan.length);
  for (const g of out) {
    g.working = g.ps.some((p) => arr(p.agents).some((a) => liveAgent(p, a.name)?.status === "working"));
    g.waiting = g.items.filter((x) => !x.answer).length + g.plan.length;
    g.level = !g.waiting ? null : g.working ? "yellow" : "red";
    if (!g.homes.length) for (const p of g.ps) if (p.fm && !g.homes.some((h) => (h.machine ?? null) === (p.fmMachine ?? null))) g.homes.push({ machine: p.fmMachine ?? null, home: "" });
  }
  return out.sort((a, b) => (b.waiting ? 1 : 0) - (a.waiting ? 1 : 0) || a.project.localeCompare(b.project));
}
// What waits on the owner, exactly as the Decisions page counts it (all projects): open decisions
// plus plan tasks no decision covers.
export function openDecisionCount(projects) {
  return build(Array.isArray(projects) ? projects : G.projects).reduce((s, g) => s + g.waiting, 0);
}

export async function loadDecisions(force = false) {
  if (demo()) { G.raw = []; G.at = Date.now(); return; }
  if (!force && Date.now() - G.at < EVERY) return;
  if (G.busy && Date.now() - G.busy < 30000) return;
  G.busy = Date.now();
  try {
    const homes = await fmHomes();
    const res = await Promise.all(homes.map((h) => loadHome(h).then((r) => ({ h, r })).catch(() => ({ h, r: null }))));
    const raw = [];
    for (const { h, r } of res) raw.push(...(r ?? (G.raw ?? []).filter((x) => sameHome(x.h, h))));
    G.raw = raw;
    G.projects = await listAllProjects().catch(() => G.projects ?? []);
    const all = build(G.projects);
    const n = all.reduce((s, g) => s + g.waiting, 0);
    setShared("mp.decisions", { n, level: all.some((g) => g.level === "red") ? "red" : n ? "yellow" : null });
  } catch {}
  G.at = Date.now(); G.busy = 0;
}
// Called by the decision dialog (form.js). Returns an error message or null.
export async function saveDecision(d, choice, text) {
  const holders = (G.raw ?? []).filter((r) => r.project === d.project && r.items.some((x) => x.key === d.key));
  if (!holders.length) return "This project's decisions are no longer loaded; reopen Decisions.";
  const custom = choice === "__custom" || !choice;
  if (custom && !text) return "Choose an option or write your decision.";
  const rec = { key: d.key, choice: custom ? "" : choice, text: text || "", at: new Date().toISOString() };
  const line = b64(JSON.stringify(rec)), proj = safe(d.project);
  const local = async (dir) => {
    const f = `${dir}/data/project-decisions/${proj}.answers.jsonl`;
    await fs.mkdir(`${dir}/data/project-decisions`, { recursive: true });
    const cur = await fs.readFile(f, "utf8").catch(() => "");
    await fs.writeFile(f, `${cur}${cur && !cur.endsWith("\n") ? "\n" : ""}${JSON.stringify(rec)}\n`);
    return "ok";
  };
  const sh = `mkdir -p "$d/data/project-decisions" && echo '${line}' | base64 -d >> "$d/data/project-decisions/${proj}.answers.jsonl" && echo >> "$d/data/project-decisions/${proj}.answers.jsonl" && echo ok`;
  const failed = [];
  for (const g of holders) {
    try { await fmExec(g.h, local, sh, 15000); } catch (e) { failed.push([g, String(e?.message ?? e)]); continue; }
    const item = g.items.find((x) => x.key === d.key);
    if (item) item.answer = rec;
  }
  if (failed.length === holders.length) return failed.map(([g, e]) => `${where(g.h)}: ${e}`).join("\n");
  if (failed.length) toast(`Decision ${d.key} saved, but not everywhere`, `Could not write it on ${failed.map(([g, e]) => `${where(g.h)} (${e})`).join(", ")}. Decide again when that machine is back.`, "error");
  G.at = 0;
  return null;
}

// ------------------------------------------------------------ view
const ALERT = { red: ["Red alert · work is stopped waiting on you", BAD], yellow: ["Yellow alert · work continues while these wait", WARN] };
const openTask = ({ x, p }) => (_e, cx) => {
  selectProject(p.slug, "tasks"); showCenter("mp-view");
  import("./taskpanel.js").then((m) => m.openTaskPanel(p.slug, x.id)).catch(() => {});
  cx?.stop_propagation?.();
};
const homesText = (g) => (g.homes.length ? g.homes.map(where).join(" · ") : "");
export function decisionsView(ws, t, cx, openForm) {
  if (!G.at && !G.busy) cx.spawn(async (cx) => { await loadDecisions(); cx.notify(); });
  const projects = Array.isArray(ws?.projects) && ws.projects.length ? ws.projects : G.projects;
  const groups = build(projects);
  const v = shared("mp.view") ?? {};
  if (v.slug !== G.lastSlug) {
    G.lastSlug = v.slug;
    const p = v.slug ? (projects ?? []).find((x) => x.slug === v.slug) : null;
    G.filter = p ? projectBase(p) : null;
  }
  if (!groups.length) return empty(t, G.at ? "Nothing waits on you." : "Loading decisions…");
  const total = groups.reduce((s, g) => s + g.waiting, 0);
  const chip = (id, label, n, on, color, pick) => h_flex().id(id).h(T.h.btn).px(T.sp.md).gap(T.sp.sm).rounded(T.r.ctrl).items_center().cursor_pointer()
    .bg(on ? t.raised : "#00000000").when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .on_click((_e, cx) => { G.filter = pick; cx.notify(); })
    .when(Boolean(color), (e) => e.child(div().size(T.dot).rounded_full().bg(color)))
    .child(div().text_size(T.text.sm).font_medium().text_color(on ? t.foreground : t.muted).child(label))
    .child(div().text_size(T.text.xs).text_color(t.dim).child(String(n)));
  const chips = h_flex().id("mp-dec-chips").flex_wrap().gap(T.sp.xxs).items_center()
    .child(chip("mp-dec-c-all", "All projects", total, !G.filter, null, null))
    .children(groups.map((g) => chip(`mp-dec-c-${safe(g.key)}`, g.project, g.waiting, G.filter === g.key, g.level ? ALERT[g.level][1] : null, g.key)));
  const row = (g, d) => {
    const a = d.answer;
    const said = a ? [a.choice, a.text].filter(Boolean).join(" · ") : null;
    const open = (_e, cx) => { openForm("decision", { decision: { project: d.project, key: d.key, title: d.title, options: d.options, recommended: d.recommended, blocking: d.blocking, note: d.note, why: d.why, answer: d.answer, where: d.homes.map(where).join(" · ") } }); cx.stop_propagation(); };
    return h_flex().id(`mp-dec-${safe(g.key)}-${safe(d.key)}`).px(T.pad.card).py(T.sp.md).gap(T.sp.lg).items_start()
      .child(div().flex_none().w(40).pt(T.sp.xxs).text_size(T.text.sm).font_medium().text_color(a ? t.dim : t.foreground).child(d.key.length <= 4 ? d.key : ""))
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xs)
        .child(h_flex().gap(T.sp.md).items_center()
          .child(div().min_w(0).text_size(T.text.base).font_medium().whitespace_normal().child(d.title))
          .when(d.blocking && !a, (el) => el.child(div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${BAD}22`).text_size(T.text.xs).font_medium().text_color(BAD).child("Blocks work"))))
        .when(d.options.length > 0 && d.recommended, (el) => el.child(h_flex().gap(T.sp.md).items_start()
          .child(div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${OK}22`).text_size(T.text.xs).font_medium().text_color(OK).child("Recommended"))
          .child(div().flex_1().min_w(0).text_size(T.text.base).font_medium().whitespace_normal().child(d.options[0]))))
        .when(Boolean(d.why), (el) => el.child(h_flex().gap(T.sp.md).items_start()
          .child(div().flex_none().w(84).text_size(T.text.xs).font_medium().text_color(t.muted).child("Why"))
          .child(div().flex_1().min_w(0).text_size(T.text.base).line_height(`${T.lh.base}px`).text_color(t.foreground).whitespace_normal().child(d.why))))
        .when(Boolean(d.note), (el) => el.child(div().text_size(T.text.base).line_height(`${T.lh.base}px`).text_color(t.foreground).whitespace_normal().child(d.note)))
        .when(d.options.length > 1, (el) => el.child(h_flex().gap(T.sp.md).items_start()
          .child(div().flex_none().w(84).text_size(T.text.xs).font_medium().text_color(t.muted).child(d.recommended ? "Other options" : "Options"))
          .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs).children((d.recommended ? d.options.slice(1) : d.options).map((o) => div().text_size(T.text.sm).line_height(`${T.lh.sm}px`).text_color(t.muted).whitespace_normal().child(`• ${o}`))))))
        .when(d.also.length > 0, (el) => el.child(h_flex().gap(T.sp.md).items_start()
          .child(div().flex_none().w(84).text_size(T.text.xs).font_medium().text_color(t.muted).child("In the plan"))
          .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs).children(d.also.map((it) => div().id(`mp-dec-a-${safe(g.key)}-${safe(d.key)}-${safe(it.x.id)}`)
            .text_size(T.text.sm).text_color(t.accent).cursor_pointer().whitespace_normal().hover((s) => s.text_color(t.foreground))
            .tooltip("Open the task").on_click(openTask(it)).child(`#${it.x.id} ${it.x.title}`))))))
        .when(Boolean(a), (el) => el.child(h_flex().gap(T.sp.sm).items_start().text_size(T.text.sm).text_color(OK)
          .child(div().flex_none().pt(T.sp.xxs).child(iconEl("check-circle", OK, T.icon.row))).child(div().min_w(0).whitespace_normal().child(`Decided ${String(a.at).slice(0, 10)}: ${said}`)))))
      .child(div().flex_none().child(button(t, `mp-dec-b-${safe(g.key)}-${safe(d.key)}`, a ? "Change" : "Decide", open, { primary: !a, small: true, ghost: Boolean(a) })));
  };
  const planRow = (g, it) => {
    const { x, p } = it;
    const why = [x.blocked_reason, String(x.desc ?? "").split("\n")[0]].filter(Boolean).join(" · ");
    return h_flex().id(`mp-dec-p-${safe(g.key)}-${safe(x.id)}`).px(T.pad.card).py(T.sp.md).gap(T.sp.lg).items_start()
      .child(div().flex_none().w(40).pt(T.sp.xxs).text_size(T.text.sm).font_medium().text_color(t.foreground).child(String(x.id).length <= 6 ? String(x.id) : ""))
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xs)
        .child(h_flex().gap(T.sp.md).items_center()
          .child(div().min_w(0).text_size(T.text.base).font_medium().whitespace_normal().child(x.title))
          .child(div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${INFO}22`).text_size(T.text.xs).font_medium().text_color(INFO).child("From the plan")))
        .when(Boolean(why), (el) => el.child(div().text_size(T.text.sm).line_height(`${T.lh.sm}px`).text_color(t.muted).whitespace_normal().child(why)))
        .child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal()
          .child(`Blocked in ${p.name}${p.fm ? "; no decision file asks this yet: answer it in firstmate's space or in the task." : "."}`)))
      .child(div().flex_none().child(button(t, `mp-dec-pb-${safe(g.key)}-${safe(x.id)}`, "Open task", openTask(it), { small: true })));
  };
  const group = (g) => {
    const [label, color] = g.level ? ALERT[g.level] : ["All decided", OK];
    const decided = g.items.filter((x) => x.answer).length;
    const rows = [...g.items.map((d) => row(g, d)), ...g.plan.map((it) => planRow(g, it))];
    return v_flex().gap(T.sp.md)
      .child(h_flex().gap(T.sp.md).items_center().flex_wrap()
        .child(div().text_size(T.text.lg).font_semibold().child(g.project))
        .child(div().text_size(T.text.xs).text_color(t.dim).child([homesText(g), `${g.waiting} waiting`, `${decided} decided`, g.plan.length ? `${g.plan.length} from the plan` : ""].filter(Boolean).join(" · ")))
        .child(h_flex().gap(T.sp.sm).items_center().text_size(T.text.xs).font_medium().text_color(color).child(div().size(T.dot).rounded_full().bg(color)).child(label)))
      .child(card(t, `mp-dec-g-${safe(g.key)}`).children(rows.flatMap((r, i) => (i ? [div().h(1).bg(t.border), r] : [r]))));
  };
  const shown = G.filter ? groups.filter((g) => g.key === G.filter) : groups;
  const fname = G.filter ? (groups.find((g) => g.key === G.filter)?.project ?? (projects ?? []).find((p) => projectBase(p) === G.filter)?.name ?? "this project") : "";
  return v_flex().gap(T.sp.xxl)
    .child(chips)
    .when(shown.length === 0, (el) => el.child(empty(t, `Nothing waits on you in ${fname}.`)))
    .children(shown.map(group));
}
