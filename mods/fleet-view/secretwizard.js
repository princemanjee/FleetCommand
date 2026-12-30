// Add Secret wizard: 1) service tile grid, 2) token type cards, 3) only the fields that type needs.
// Values go to `fleetctl secret` (the fleet secret store); the screen keeps no secret itself.
import * as fs from "./safefs.js";
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { theme, closeOverlay, exec, appHome, writeTextFile, setShared } from "herdr";
import { scrollY, hp, toast, iconEl, tile, button, BAD, OK, WARN, INFO, clear, loadSecrets, listProjects, listFleets, isLocalFleet, openPath } from "./lib.js";
import { readSecretValue, NO_VALUE_STORED } from "./lib.js";
import { PROVIDERS, SECRET_GROUPS, providerOf, typeOf, typeLabel, daysLeft } from "./secretkinds.js";
import { kbd } from "./ide.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// The name is stored exactly as typed (task P8.SS1.SH1.T10: "T10_WIZ" was saved as "t10-wiz"). fleetctl's rule
// (src/secret-store.ts checkName): letters, digits, "-", "_" and ".", starting with a letter or digit, up to 64.
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
export const secretNameProblem = (name) =>
  !name ? "Required: Name"
    : name.length > 64 || !NAME_RE.test(name) ? `Name: use letters, digits, "-", "_" and "." (start with a letter or digit, up to 64 characters). Nothing was changed.`
      : "";
const isoDay = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const TAG_COLOR = { Recommended: OK, Common: INFO, Retired: BAD };

function typeGlyph(prov, type) {
  const byId = { app: "cpu", deploy: "rocket", trigger: "play", runner: "server", dc: "server", kubeconfig: "wheel", conn: "database", bundle: "file-text" }[type.id];
  if (byId) return byId;
  if (type.secret?.label?.startsWith("Private key")) return "terminal";
  return prov.glyph ?? "key";
}
// Same five columns in every group, so tiles line up across sections.
function rowsN(id, items, n = 5) {
  const out = [];
  for (let r = 0; r * n < items.length; r++) {
    const cells = items.slice(r * n, r * n + n).map((el, i) => v_flex().id(`${id}-c${r}-${i}`).flex_1().flex_basis(0).min_w(0).child(el));
    while (cells.length < n) cells.push(div().id(`${id}-pad${r}-${cells.length}`).flex_1().flex_basis(0));
    out.push(h_flex().id(`${id}-r${r}`).w_full().gap(8).children(cells));
  }
  return v_flex().id(id).w_full().gap(8).children(out);
}
export function openDocs(url) {
  openPath(url).catch(() => toast("Could not open the link", url, "error"));
}

// Secrets are per-fleet (stored in this machine's OS store), so sharing only offers spacedocks on this fleet.
export function localShareProjects(projects) {
  const local = (projects ?? []).filter((q) => isLocalFleet(q?.fleet));
  return [...local.filter((q) => !q.loose), ...local.filter((q) => q.loose)];
}

// Bug B18: a secret is saved on each fleet the owner picks, and the form says which saved it and which refused.
// macOS answers -25308 (errSecInteractionNotAllowed) when the keychain is locked and it may not ask for the
// password from the session fleetctl runs in; the form says so and what to do.
export function refusalHint(err) {
  const e = String(err ?? "");
  if (/-25308|User interaction is not allowed/i.test(e))
    return "The Mac keychain is locked, and macOS will not ask for its password from the session fleetctl runs in (code -25308). At the Mac, unlock the login keychain (open Keychain Access, or run security unlock-keychain in Terminal there), then press Save again: only the fleets that refused are tried.";
  return "";
}
const fleetLabel = (f) => f.local ? f.label ?? "This fleet" : f.displayName ?? f.name;

// Save one value on each fleet. Every fleet gets its own value file (fleetctl reads and deletes it; for another
// fleet this machine's fleetctl carries it over on standard input). Returns one result per fleet, in order.
export async function saveOnFleets(fleets, name, value, kind, io = {}) {
  // Another fleet is named with --fleet: this machine's fleetctl runs the command there (src/fleets.ts).
  const run = io.run ?? ((fleet, file) => hp(["secret", "set", name], { "value-file": file, kind, fleet: isLocalFleet(fleet) ? undefined : fleet }, 60000));
  const write = io.write ?? ((file, text) => writeTextFile(file, text, null));
  const unlink = io.unlink ?? (async (file) => { await fs.unlink(file).catch(() => {}); });
  const tmp = io.tmp ?? (() => `${appHome()}/secret-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
  const out = [];
  for (const f of fleets) {
    const file = tmp();
    try { await write(file, value); } catch (e) { out.push({ fleet: f, ok: false, err: `Could not hand the value to fleetctl: ${e?.message ?? e}` }); continue; }
    let r;
    try {
      r = await run(f.name, file);
    } catch (e) {
      r = { ok: false, err: String(e?.message ?? e) };
    } finally {
      await Promise.resolve().then(() => unlink(file)).catch(() => {});
    }
    // fleetctl answers "set <name>"
    if (r?.ok) out.push({ fleet: f, ok: true, real: String(r.out ?? "").split(/\r?\n/).pop().trim().replace(/^set /, "") || name });
    else out.push({ fleet: f, ok: false, err: String(r?.err ?? "").trim() || "fleetctl gave no reason" });
  }
  return out;
}

// What the form and the toast say after a save: which fleets saved the secret and which refused it, and why.
export function saveReport(results) {
  const saved = results.filter((r) => r.ok).map((r) => fleetLabel(r.fleet));
  const refused = results.filter((r) => !r.ok);
  const lines = [];
  if (saved.length) lines.push(`Saved on ${saved.join(", ")}.`);
  for (const r of refused) {
    lines.push(`Not saved on ${fleetLabel(r.fleet)}: ${r.err}`);
    const hint = refusalHint(r.err);
    if (hint) lines.push(hint);
  }
  return { saved, refused: refused.map((r) => fleetLabel(r.fleet)), text: lines.join("\n") };
}

export class SecretWizard {
  constructor(p) { this.p = p; }

  init(cx) {
    this.handle = cx.focus_handle();
    this.projects = []; this.secrets = [];
    // The fleets this secret is saved on (bug B18): every fleet listed, chosen before Save; an edit stays on this fleet.
    this.fleets = [{ name: "local", label: "This fleet", local: true }];
    this.saveOn = new Set(["local"]); this.savedOn = []; this.fleetsPicked = false;
    this.error = ""; this.busy = false; this.focusedKey = null;
    this.share = new Set(this.p.edit?.projects ?? (this.p.project ? [this.p.project] : []));
    this.step = 1;
    const e = this.p.edit;
    if (e) { const { prov, type } = typeOf(e); this.pick(prov, type, e); this.loadValue(cx); }
    else if (this.p.provider) {
      // Dev / deep link: { provider, type? } opens a later step directly.
      const prov = providerOf(this.p.provider);
      if (prov) { this.prov = prov; this.step = 2; const type = prov.types.find((x) => x.id === this.p.type) ?? (prov.types.length === 1 ? prov.types[0] : null); if (type) this.pick(prov, type); }
    }
    cx.spawn(async (cx) => {
      try { this.projects = await listProjects(); this.projectsRead = true; } catch { this.projectsFailed = true; }
      this.secrets = await loadSecrets();
      if (!e) {
        this.fleets = await listFleets().catch(() => this.fleets);
        if (!this.fleetsPicked) this.saveOn = new Set(this.fleets.map((f) => f.name));
      }
      if (!e && this.step === 3 && !this.nameTouched) this.inputs.name?.set_value(this.suggestName());
      cx.notify();
    });
  }

  close() { closeOverlay(this.p.overlay); }

  // "No projects yet" only of a list that was read (task P30.SS2.SH3.T5).
  noProjects() { return this.projectsFailed ? "Which projects there are is not known" : this.projectsRead ? "No projects yet" : "Reading the projects…"; }

  // Task P10.SS1.SH1.T66: an edit shows the stored value in the value box, masked, with an eye to show it. The
  // value is read through `fleetctl secret get` (the machine that holds it) and lives only in the box; it is
  // saved again only when the owner changed it.
  loadValue(cx) {
    const e = this.p.edit;
    this.valueOrig = null; this.valueNote = ""; this.valueShown = false;
    cx.spawn(async (cx) => {
      const r = await readSecretValue(e.name, e.fleet);
      if (!r.ok) { this.valueNote = r.missing ? NO_VALUE_STORED : `Could not read the value: ${r.err}`; cx.notify(); return; }
      this.valueOrig = r.value;
      // A box that cannot be masked (a key or a certificate) fills in when the eye is first pressed.
      if (!this.type.secret?.multiline) this.fillValue(r.value);
      cx.notify();
    });
  }
  fillValue(text) {
    this.values.value = text;
    this.inputs.value?.set_value(text);
  }
  toggleValue(cx) {
    this.valueShown = !this.valueShown;
    const st = this.inputs.value;
    if (this.type.secret?.multiline) {
      if (this.valueShown && this.valueOrig !== null && !String(this.values.value ?? "")) this.fillValue(this.valueOrig);
      else if (!this.valueShown && this.valueOrig !== null && this.values.value === this.valueOrig) this.fillValue("");
    } else st?.set_masked?.(!this.valueShown);
    cx.notify();
  }

  suggestName() {
    const base = this.prov.types.length > 1 ? `${this.prov.id}-${this.type.id}` : this.prov.id;
    const taken = new Set(this.secrets.map((s) => s.name));
    let n = base, i = 2;
    while (taken.has(n)) n = `${base}-${i++}`;
    return n;
  }

  input(key, value, ph, { masked = false, multiline = false, rows = 5 } = {}) {
    const st = multiline ? TextareaState.new({ value: value ?? "", placeholder: ph ?? "", rows }) : InputState.new({ value: value ?? "", placeholder: ph ?? "" });
    if (masked) st.set_masked(true);
    st.on("change", (_e, cx) => { this.values[key] = st.value(); if (key === "name") this.nameTouched = true; cx.notify(); });
    if (!multiline) st.on("submit", (_e, cx) => this.submit(cx));
    st.on("focus", (_e, cx) => { this.focusedKey = key; cx.notify(); });
    this.inputs[key] = st;
    this.values[key] = value ?? "";
    return st;
  }

  // Step 3 state for one type (edit: prefilled from the stored metadata).
  pick(prov, type, meta) {
    this.prov = prov; this.type = type; this.step = 3; this.error = "";
    this.inputs = {}; this.values = {}; this.nameTouched = false;
    const f0 = meta?.fields ?? {};
    const pre = (f) => {
      if (!meta) return f.def ?? "";
      if (f.key === "user") return meta.user ?? "";
      if (f.key === "host") return meta.host ?? String(meta.url ?? "").replace(/^https?:\/\//, "");
      return f0[f.key] ?? "";
    };
    if (!meta) this.input("name", this.secrets ? this.suggestName() : "", "gitlab-main");
    for (const f of type.fields) {
      if (f.choices) this.values[f.key] = pre(f) || f.def || f.choices[0][0];
      else this.input(f.key, pre(f), f.ph);
    }
    const s = type.secret ?? { label: "Value" };
    this.input("value", "", meta ? "" : (s.ph ?? ""), { masked: !s.multiline, multiline: Boolean(s.multiline), rows: 5 });
    this.input("expires", meta?.expires ?? "", "YYYY-MM-DD");
    this.input("desc", meta?.desc ?? "", "What it is for");
    this.scopes = new Set(meta?.scopes ?? []);
    const first = meta ? this.inputs.value : this.inputs[type.fields.find((f) => !f.choices && !f.def)?.key] ?? this.inputs.value;
    first?.focus();
  }

  visibleFields() {
    return this.type.fields.filter((f) => !f.showIf || Object.entries(f.showIf).every(([k, v]) => this.values[k] === v));
  }

  back(cx) {
    this.error = "";
    if (this.step === 3 && this.prov.types.length > 1) this.step = 2; else this.step = 1;
    cx.notify();
  }

  submit(cx) {
    if (this.step !== 3 || this.busy) return;
    if (this.p.tour) { toast("Tutorial", "Nothing was saved — this was just a demo.", "info"); this.close(); return; }
    const v = (k) => String(this.values[k] ?? "").trim();
    const edit = this.p.edit;
    const name = edit ? edit.name : v("name");
    let err = edit ? "" : secretNameProblem(name);
    if (!err && !edit && !this.savedOn.length && this.secrets.some((s) => s.name === name)) err = `A secret named ${name} already exists.`;
    if (!err && !edit && !this.saveOn.size) err = "Pick at least one fleet to save the secret on.";
    if (!err) {
      // fleetctl keeps no type fields (host, env variable…), so an edit cannot show them filled in: only a new
      // secret has to name them.
      const miss = edit ? null : this.visibleFields().find((f) => !f.optional && !f.choices && !v(f.key));
      if (miss) err = `Required: ${miss.label}`;
      else if (!edit && !String(this.values.value ?? "").trim()) err = `Required: ${this.type.secret?.label ?? "Value"}`;
      else if (v("expires") && !DATE_RE.test(v("expires"))) err = "Expires: use YYYY-MM-DD";
    }
    if (err) { this.error = err; cx.notify(); return; }
    this.busy = true; this.error = ""; cx.notify();
    cx.spawn(async (cx) => {
      const e = await this.save(name, v);
      this.busy = false;
      if (e) { this.error = e; cx.notify(); return; }
      this.close();
    });
  }

  async save(name, v) {
    const fields = {};
    let host = "", user = "";
    for (const f of this.visibleFields()) {
      const val = f.choices ? this.values[f.key] : v(f.key);
      if (f.key === "host") host = val; else if (f.key === "user") user = val; else if (val) fields[f.key] = val;
    }
    const raw = String(this.values.value ?? "");
    const value = this.type.secret?.multiline ? raw.replace(/\r\n/g, "\n").trim() : raw.trim();
    // fleetctl's form: secret set <name> --value-file <path> [--kind <kind>]. Herdr's exec() has no standard
    // input, so the value goes in a file of the app's own (never on a command line), which fleetctl reads and deletes.
    // Editing with the value left as it was read: only the sharing changes, the stored value is not set again.
    let real = name;
    let report = null;
    const norm = (x) => (this.type.secret?.multiline ? String(x).replace(/\r\n/g, "\n").trim() : String(x).trim());
    const untouched = this.p.edit && this.valueOrig !== null && this.valueOrig !== undefined && value === norm(this.valueOrig);
    if (this.p.edit && value && !untouched) {
      const [r] = await saveOnFleets([{ name: "local", local: true }], name, value, this.prov.id);
      if (!r.ok) return [r.err, refusalHint(r.err)].filter(Boolean).join("\n");
      real = r.real;
    } else if (!this.p.edit) {
      const chosen = this.fleets.filter((f) => this.saveOn.has(f.name));
      const results = await saveOnFleets(chosen, name, value, this.prov.id);
      report = saveReport(results);
      for (const r of results) if (r.ok) { this.savedOn.push(r.fleet.name); this.saveOn.delete(r.fleet.name); real = r.real; }
      // Sharing names spacedocks on this fleet only, so it follows the save on this fleet.
      if (!results.some((r) => r.ok && r.fleet.local)) {
        if (report.saved.length) { toast(`Secret ${real} saved on ${report.saved.join(", ")}`, `Not saved on ${report.refused.join(", ")}`, "error"); setShared("mp.secretsAt", Date.now()); }
        return report.text;
      }
    }
    const had = new Set(this.p.edit?.projects ?? []);
    const failed = [];
    for (const s of this.share) if (!had.has(s)) { const x = await hp(["secret", "share", real], { p: s }); if (!x.ok) failed.push(`${s}: ${x.err}`); }
    for (const s of had) if (!this.share.has(s)) { const x = await hp(["secret", "unshare", real], { p: s }); if (!x.ok) failed.push(`${s}: ${x.err}`); }
    const where = report ? ` on ${report.saved.join(", ")}` : "";
    if (failed.length) toast(`Secret ${real} saved${where}, sharing incomplete`, failed.join("\n"), "error");
    const n = this.share.size;
    if (report?.refused.length) toast(`Secret ${real} saved${where}`, `Not saved on ${report.refused.join(", ")}`, "error");
    else if (!failed.length) toast(`Secret ${real} saved${where}`, n ? `Shared with ${n} project${n > 1 ? "s" : ""}` : "Not shared with any project yet", "success");
    setShared("mp.secretsAt", Date.now());
    // A fleet refused: the form stays open saying which, and Save tries only those again.
    return report?.refused.length ? report.text : null;
  }

  // ---------------------------------------------------------------- views
  chip(t, id, text, on, onClick, { check = false } = {}) {
    return h_flex().id(id).h(T.h.btnSm).px(8).gap(4).rounded(T.r.ctrl).items_center().cursor_pointer().text_size(T.text.xs).font_medium()
      .border_1().border_color(on ? t.accent : t.border).bg(on ? t.selected : clear).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.border_color(t.accent))
      .on_click((_e, cx) => { onClick(); cx.notify(); })
      .child(text).when(check && on, (el) => el.child(iconEl("check", t.accent, 11)));
  }
  label(t, text, right) {
    return h_flex().pt(T.sp.lg).pb(T.sp.sm).gap(8).items_center()
      .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child(text))
      .when(Boolean(right), (el) => el.child(div().flex_1()).child(right));
  }
  box(t, key, { multiline = false } = {}) {
    const st = this.inputs[key];
    const el = multiline ? Textarea.new(st) : Input.new(st);
    return el.w_full().when(!multiline, (e) => e.h(T.h.input)).px(T.sp.md).py(multiline ? T.sp.sm : 0).rounded(T.r.ctrl).border_1()
      .border_color(this.focusedKey === key ? t.accent : t.input).bg(t.background).text_size(T.text.sm).text_color(t.foreground)
      .when(multiline, (e) => e.font_family("JetBrains Mono").text_size(T.text.xs));
  }

  providers(t) {
    const tileEl = (p) => v_flex().id(`mp-sw-p-${p.id}`).h(60).px(8).gap(6).items_center().justify_center().rounded(T.r.panel).cursor_pointer()
      .border_1().border_color(t.border).hover((s) => s.border_color(t.input).bg(t.hover))
      .on_click((_e, cx) => {
        this.prov = p; this.error = "";
        if (p.types.length === 1) this.pick(p, p.types[0]); else this.step = 2;
        cx.notify();
      })
      .when(p.types.length > 1, (el) => el.tooltip(p.types.map((x) => x.name).join(" · ")))
      .child(tile(p.name, { size: 22, glyph: p.glyph, color: p.color, radius: 6 }))
      .child(div().max_w_full().text_size(T.text.xs).font_medium().truncate().child(p.name));
    return v_flex().children(SECRET_GROUPS.map(([g, label]) => v_flex()
      .child(div().pt(T.sp.lg).pb(T.sp.sm).text_size(T.text.xs).font_medium().text_color(t.muted).child(label))
      .child(rowsN(`mp-sw-g-${g}`, PROVIDERS.filter((p) => p.group === g).map(tileEl)))));
  }

  types(t) {
    const p = this.prov;
    return v_flex().pt(12).gap(8).children(p.types.map((x) => h_flex().id(`mp-sw-t-${x.id}`).px(12).py(T.sp.md).gap(12).items_center().rounded(T.r.panel).cursor_pointer()
      .border_1().border_color(t.border).hover((s) => s.border_color(t.input).bg(t.hover))
      .when(x.tag === "Retired", (el) => el.opacity(0.7))
      .on_click((_e, cx) => { this.pick(p, x); cx.spawn(async (cx) => { if (!this.nameTouched) this.inputs.name?.set_value(this.suggestName()); cx.notify(); }); cx.notify(); })
      .child(tile(x.name, { size: 22, glyph: typeGlyph(p, x), color: p.color, radius: 6 }))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(8).items_center()
          .child(div().text_size(T.text.sm).font_semibold().child(x.name))
          .when(Boolean(x.tag), (el) => el.child(div().text_size(T.text.xs).text_color(TAG_COLOR[x.tag] ?? t.accent).child(x.tag))))
        .child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(x.desc)))
      .child(iconEl("chevron-right", t.dim, 14))));
  }

  fields(t) {
    const p = this.prov, x = this.type, edit = this.p.edit;
    const s = x.secret ?? { label: "Value" };
    const rows = [];
    const field = (f) => {
      const control = f.choices
        ? h_flex().flex_wrap().gap(6).children(f.choices.map(([val, text]) => this.chip(t, `mp-sw-c-${f.key}-${val}`, text, this.values[f.key] === val, () => { this.values[f.key] = val; })))
        : this.box(t, f.key);
      return v_flex().min_w(0).child(this.label(t, f.optional ? `${f.label} (optional)` : f.label)).child(control);
    };
    // Summary line: provider + type, docs link.
    rows.push(h_flex().pt(6).gap(8).items_center()
      .child(tile(p.name, { size: 22, glyph: typeGlyph(p, x), color: p.color, radius: 6 }))
      .child(div().text_size(T.text.sm).font_medium().truncate().child(typeLabel({ provider: p.id, type: x.id })))
      .child(div().flex_1())
      .when(Boolean(x.docs), (el) => el.child(h_flex().id("mp-sw-docs").h(24).px(8).gap(4).rounded(T.r.ctrl).items_center().cursor_pointer()
        .text_size(T.text.xs).text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground)).tooltip(x.docs)
        .on_click(() => openDocs(x.docs))
        .child(iconEl("external", null, 12)).child("Where do I get this?"))));
    if (!edit) rows.push(v_flex().child(this.label(t, "Name")).child(this.box(t, "name")));
    const vis = this.visibleFields();
    vis.forEach((f, i) => {
      if (f.join && i > 0 && !vis[i - 1].join) rows[rows.length - 1] = h_flex().gap(8).items_start().child(field(vis[i - 1]).flex_1()).child(field(f).w(f.join).flex_none());
      else rows.push(field(f));
    });
    const eye = edit && this.valueOrig != null
      ? h_flex().id("mp-sw-eye").h(22).w(22).rounded(T.r.ctrl).items_center().justify_center().cursor_pointer().text_color(t.muted)
        .hover((st) => st.bg(t.hover).text_color(t.foreground)).tooltip(this.valueShown ? "Hide the value" : "Show the value")
        .on_click((_e, cx) => this.toggleValue(cx)).child(iconEl(this.valueShown ? "eye-off" : "eye", null, 14))
      : null;
    rows.push(v_flex().child(this.label(t, s.label, eye)).child(this.box(t, "value", { multiline: Boolean(s.multiline) }))
      .when(Boolean(edit && this.valueNote), (el) => el.child(div().pt(4).text_size(T.text.xs).text_color(this.valueNote === NO_VALUE_STORED ? WARN : BAD).whitespace_normal().child(this.valueNote))));
    if (x.scopes) {
      rows.push(v_flex().child(this.label(t, `${x.scopes.label} (notes only — not enforced)`))
        .child(h_flex().flex_wrap().gap(4).children(x.scopes.list.map((sc) => this.chip(t, `mp-sw-s-${sc}`, sc, this.scopes.has(sc), () => {
          if (this.scopes.has(sc)) this.scopes.delete(sc); else this.scopes.add(sc);
        }, { check: true })))));
    }
    if (x.expires) {
      const ex = String(this.values.expires ?? "").trim();
      const d = DATE_RE.test(ex) ? daysLeft(ex) : null;
      const quick = (id, text, val) => this.chip(t, `mp-sw-x-${id}`, text, ex === val, () => { this.inputs.expires.set_value(val); this.values.expires = val; });
      rows.push(v_flex().child(this.label(t, "Expires (optional)", d == null ? null
        : div().text_size(T.text.xs).text_color(d < 0 ? BAD : d < 14 ? WARN : t.dim).child(d < 0 ? "already expired" : `in ${d} day${d === 1 ? "" : "s"}`)))
        .child(h_flex().gap(6).items_center()
          .child(div().w(130).flex_none().child(this.box(t, "expires")))
          .child(quick("30", "30 days", isoDay(30))).child(quick("90", "90 days", isoDay(90))).child(quick("365", "1 year", isoDay(365)))
          .child(quick("never", "Never", ""))));
    }
    rows.push(v_flex().child(this.label(t, "Notes (optional)")).child(this.box(t, "desc")));
    if (!edit && (this.fleets.length > 1 || this.savedOn.length)) {
      const fleetChips = this.fleets.filter((f) => !this.savedOn.includes(f.name)).map((f) => this.chip(t, `mp-sw-fl-${f.name}`, fleetLabel(f), this.saveOn.has(f.name), () => {
        this.fleetsPicked = true;
        if (this.saveOn.has(f.name)) this.saveOn.delete(f.name); else this.saveOn.add(f.name);
      }, { check: true }));
      const done = this.fleets.filter((f) => this.savedOn.includes(f.name)).map((f) => div().text_size(T.text.xs).text_color(OK).child(`Saved on ${fleetLabel(f)}`));
      rows.push(v_flex().child(this.label(t, "Save on fleets"))
        .child(h_flex().flex_wrap().gap(6).items_center().children([...fleetChips, ...done])));
    }
    const projs = localShareProjects(this.projects);
    rows.push(v_flex().child(this.label(t, "Shared with"))
      .child(projs.length
        ? h_flex().flex_wrap().gap(6).children(projs.map((q) => this.chip(t, `mp-sw-sh-${q.slug}`, q.loose ? `${q.agents[0]?.name ?? q.name} (agent)` : q.name, this.share.has(q.slug), () => {
          if (this.share.has(q.slug)) this.share.delete(q.slug); else this.share.add(q.slug);
        }, { check: true })))
        : div().text_size(T.text.xs).text_color(t.dim).child(this.noProjects())));
    return v_flex().children(rows);
  }

  render() {
    const t = theme();
    const edit = this.p.edit;
    const title = edit ? `Edit Secret · ${edit.name}` : this.step === 1 ? "New Secret" : this.step === 2 ? this.prov.name : "New Secret";
    const sub = edit ? null : this.step === 1 ? "Pick a service" : this.step === 2 ? "Pick the kind of credential" : null;
    const body = this.step === 1 ? this.providers(t) : this.step === 2 ? this.types(t) : this.fields(t);
    const canBack = !edit && this.step > 1;
    return v_flex().id("mp-form").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.close(); cx.stop_propagation(); } })
      .w_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().flex_none().px(24).pt(16).pb(4).gap(8).items_center()
        .child(this.step === 2 && !edit
          ? tile(this.prov.name, { size: 30, glyph: this.prov.glyph, color: this.prov.color, radius: 8 })
          : div())
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(T.text.lg).font_semibold().child(title))
          .when(Boolean(sub), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child(sub))))
        .when(!edit, (el) => el.child(h_flex().gap(4).items_center().children([1, 2, 3].map((n) => div().w(n === this.step ? 16 : 6).h(6).rounded_full()
          .bg(n <= this.step ? t.accent : t.border))))))
      .child(scrollY("mp-sw-body", v_flex().px(24).max_h(600)
        .child(body), { grow: false }))
      // The error sits outside the scrolling body, next to the buttons, so a long form never hides it.
      .when(Boolean(this.error), (el) => el.child(div().flex_none().mx(24).mt(12).p(8).rounded(T.r.ctrl).bg(t.hover).text_size(T.text.xs).text_color(t.blocked).whitespace_normal().child(this.error)))
      // Footer like every other dialog: key hints left (Enter submits on the last step), buttons right.
      .child(h_flex().flex_none().px(24).pt(T.sp.xl).pb(T.sp.xl).gap(T.sp.md).items_center()
        .child(h_flex().flex_1().min_w(0).gap(T.sp.xs).items_center().text_size(T.text.xs).text_color(t.dim)
          .when(this.step === 3, (el) => el.child(kbd(t, "Enter")).child(div().pr(T.sp.md).child("submit")))
          .child(kbd(t, "Esc")).child(div().child("cancel")))
        .when(canBack, (el) => el.child(button(t, "mp-sw-back", "Back", (_e, cx) => this.back(cx), { iconName: "chevron-left", ghost: true })))
        .child(button(t, "mp-f-cancel", "Cancel", () => this.close()))
        .when(this.step === 3, (el) => el.child(button(t, "mp-f-ok", this.busy ? "Saving…" : "Save", (_e, cx) => this.submit(cx), { primary: true }))));
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./secretwizard.js";
import { registerMod } from "./modreg.js";
registerMod("secretwizard", SELF_MOD);
