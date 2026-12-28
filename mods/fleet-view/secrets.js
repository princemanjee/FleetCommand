// Tokens & Access (global secrets, usable by every agent) and global Settings.
import { cardHead as cardHeader, colHead, emptyLine, relTime, relShort, trackHover, hovered } from "./ide.js";
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, layout, run, settings, shared, setShared } from "herdr";
import {
  iconEl, button, card, empty, ago, tile, fleetHome, hpCmd, hp, toast, pill, iconButton, BAD, WARN,
  splitRow, sideCol, clear, FLEET_EVERY, keepCenter, secretsNow,
} from "./lib.js";
import { openForm } from "./form.js";
import { typeOf, typeLabel, daysLeft } from "./secretkinds.js";
import {
  BRIDGE_COLOUR_OPTIONS, colourFromThemeName, layoutWithColour, normalizeBridgeColour, themeActionsFor,
} from "./bridgecolours.js";
import { isLcarsFrameOn, setLcarsFrame, lcarsLayoutName } from "./lcars.js";
import { showSecret, copySecret, hide as hideSecret, shownValue, hasNoValue, problemOf, NO_VALUE_STORED, SHOW_MS, CLIP_MS } from "./secretreveal.js";
import { requestsCard } from "./secretrequests.js";
import { editorsCard } from "./editorpick.js";
import { sandboxCard } from "./sandboxpick.js";

// Expiry cell: date, amber under 14 days, red when expired.
function expiryEl(t, s) {
  const d = daysLeft(s.expires);
  if (d == null) return div().text_size(T.text.xs).text_color(t.dim).child("No expiry");
  const date = String(s.expires).slice(0, 10);
  if (d < 0) return pill(t, "Expired", BAD);
  if (d < 14) return pill(t, d === 0 ? "Expires today" : `${d} day${d === 1 ? "" : "s"} left`, WARN);
  return div().text_size(T.text.xs).text_color(t.muted).truncate().child(date);
}

// Show / Copy (task P10.SS1.SH1.T66): the value goes to the row or the clipboard and nowhere else; the messages
// name the secret, never its value.
// A cx is only valid in the call that received it: the read is awaited inside cx.spawn and uses the cx that hands over.
function doShow(s, cx) {
  cx.spawn(async (cx) => {
    const r = await showSecret(s, cx);
    if (!r.ok && !r.missing && r.err !== "busy") toast(`Could not read ${s.name}`, r.err, "error");
  });
}
function doCopy(s, cx) {
  cx.spawn(async (cx) => {
    const r = await copySecret(s, cx);
    if (r.ok) toast(`Copied ${s.name}`, `It leaves the clipboard after ${CLIP_MS / 1000} seconds if nothing else was copied.`, "success");
    else if (!r.missing && r.err !== "busy") toast(`Could not copy ${s.name}`, r.err, "error");
  });
}

// A scripted press of a secret's button (palette.js: secret-show:<name> and the like), taken once. Shared state
// outlives a mod reload and an app restart, so it is cleared as it is read, and one left behind is not run: a view
// made later opened the Edit Secret form again by itself (task P10.SS1.SH1.T76).
const SECRET_CMD_MS = 15000;
export function takeSecretCommand(now = Date.now()) {
  const sc = shared("mp.secretCmd");
  if (!sc) return null;
  setShared("mp.secretCmd", null);
  return now - Number(sc.at) < SECRET_CMD_MS ? sc : null;
}
export function runSecretCommand(sc, secrets, cx) {
  const s = (secrets ?? []).find((x) => x.name === sc.name) ?? { name: sc.name };
  if (sc.op === "show") doShow(s, cx);
  else if (sc.op === "copy") doCopy(s, cx);
  else if (sc.op === "hide") { hideSecret(s); cx.notify(); }
  else if (sc.op === "edit") openForm("secret-add", { edit: s });
}

/** The page's line in the header, from the same list as the page: a count only when the list was read. */
export function secretsHeader() {
  const { list, state } = secretsNow();
  return state === "read" ? `${list.length} secret${list.length === 1 ? "" : "s"}` : state === "failed" ? "not read" : "reading the list";
}
const placeOfSecret = (s) => [String(s.host || s.url || "").replace(/^https?:\/\//, ""), s.user].filter(Boolean).join(" · ");
export function secretsView(ws, t) {
  const read = secretsNow();
  const list = read.list.slice().sort((a, b) => a.name.localeCompare(b.name));
  const lastUse = {}, count = {};
  for (const u of ws.uses) { lastUse[u.secret] = u; count[u.secret] = (count[u.secret] ?? 0) + 1; }
  const projName = (slug) => {
    const p = ws.projects.find((x) => x.slug === slug);
    return p ? (p.loose ? p.agents[0]?.name ?? p.name : p.name) : slug;
  };

  // IDE list (VS Code / Zed panels): one 32px line per secret, columns aligned under a quiet header,
  // row actions as icon buttons that appear on hover (keyboard: Enter edits, → actions).
  // A column that no row has a value for is left out: fleetctl's records hold no address and no use (task P30.SS2.SH4.T6).
  const W = ws.width, showWhere = W > 980 && list.some(placeOfSecret), showUse = W > 820 && list.some((s) => lastUse[s.name]);
  const COLS = [["Name", "grow"], ...(showWhere ? [["Where", 200]] : []), ["Shared with", 180], ["Expires", 110], ...(showUse ? [["Last used", 156]] : []), ["", 108]];
  const row = (s) => {
    const { prov } = typeOf(s);
    const kind = typeLabel(s), color = s.kind === "sudo" ? WARN : prov.color, glyph = s.kind === "sudo" ? "shield" : prov.glyph;
    const where = placeOfSecret(s);
    const u = lastUse[s.name], n = count[s.name] ?? 0;
    // fleetctl shares with agents (shared_with), not spacedocks: name them when no spacedock is listed.
    const shared = s.projects.length ? s.projects.map(projName).join(", ") : s.agents.join(", ");
    const rm = `mp-sec-rm-${s.name}`;
    const hot = hovered("sec", s.name) || ws.confirm === rm;
    const shown = shownValue(s) !== null;
    // The value in place of the kind label while shown; "no value stored" with a Remove when the store has none.
    const valueCell = (s, kind) => {
      const v = shownValue(s);
      if (v !== null) return div().id(`mp-sec-val-${s.name}`).min_w(0).truncate().text_size(T.text.xs).text_color(t.foreground).font_family("JetBrains Mono").child(v.includes("\n") ? `${v.split("\n")[0]} …` : v);
      if (hasNoValue(s)) return h_flex().min_w(0).gap(8).items_center()
        .child(div().flex_none().text_size(T.text.xs).text_color(WARN).child(NO_VALUE_STORED))
        .child(ws.confirm === rm
          ? button(t, `${rm}-gone`, "Click again to remove", (_e, cx) => { ws.confirm = null; ws.act(cx, ["secret", "rm", s.name], {}, `Removed ${s.name}`); }, { small: true, danger: true })
          : button(t, `${rm}-gone`, "Remove", (_e, cx) => { ws.confirm = rm; cx.notify(); cx.timer.after(3000, (cx) => { if (ws.confirm === rm) { ws.confirm = null; cx.notify(); } }); }, { small: true, danger: true }));
      const problem = problemOf(s);
      if (problem) return div().min_w(0).truncate().text_size(T.text.xs).text_color(BAD).tooltip(problem).child(problem);
      return div().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(kind);
    };
    return trackHover(h_flex().id(`mp-sec-${s.name}`).h(T.h.row).px(12).gap(12).items_center().border_t_1().border_color(t.border).hover((st) => st.bg(t.hover)), "sec", s.name)
      .child(h_flex().flex_1().min_w(0).gap(8).items_center()
        .child(tile(s.name, { size: 16, glyph, color, radius: 4 }))
        .child(div().flex_none().max_w(260).truncate().text_size(T.text.sm).font_medium().child(s.name))
        .child(valueCell(s, kind)))
      .when(showWhere, (el) => el.child(div().w(200).flex_none().min_w(0).truncate().text_size(T.text.xs).text_color(t.muted).child(where || "—")))
      .child(h_flex().id(`mp-sec-sh-${s.name}`).w(180).flex_none().min_w(0).when(Boolean(shared), (el) => el.tooltip(shared))
        .child(div().min_w(0).truncate().text_size(T.text.xs).text_color(shared ? t.muted : t.dim).child(shared || "Not shared")))
      .child(h_flex().id(`mp-sec-ex-${s.name}`).w(110).flex_none().min_w(0).when(Boolean(s.expires), (el) => el.tooltip(`Expires ${String(s.expires).slice(0, 10)}`)).child(expiryEl(t, s)))
      .when(showUse, (el) => el.child(h_flex().w(156).flex_none().min_w(0).gap(6).items_center()
        .child(div().min_w(0).truncate().text_size(T.text.xs).text_color(u ? t.muted : t.dim).child(u ? (u.by === "ty" ? "You" : u.by) : "Never"))
        .when(Boolean(u), (el) => el.child(relTime(t, `mp-sec-u-${s.name}`, u.ts, { text: `${relShort(u.ts)} · ${n}×` })))))
      .child(h_flex().w(108).flex_none().gap(4).justify_end()
        // Show and Copy are always there (task P10.SS1.SH1.T66); Edit and Revoke appear on hover as before.
        .child(shown
          ? iconButton(t, `mp-sec-hide-${s.name}`, "eye-off", (_e, cx) => { hideSecret(s); cx.notify(); }, "Hide the value")
          : iconButton(t, `mp-sec-show-${s.name}`, "eye", (_e, cx) => doShow(s, cx), `Show the value (hides again after ${SHOW_MS / 1000} seconds)`))
        .child(iconButton(t, `mp-sec-copy-${s.name}`, "copy", (_e, cx) => doCopy(s, cx), `Copy the value (clears from the clipboard after ${CLIP_MS / 1000} seconds)`))
        .when(hot, (el) => el
          .child(iconButton(t, `mp-sec-edit-${s.name}`, "pencil", () => openForm("secret-add", { edit: s }), "Edit (Enter)"))
          .child(ws.confirm === rm
            ? iconButton(t, `${rm}-sure`, "x", (_e, cx) => { ws.confirm = null; ws.act(cx, ["secret", "rm", s.name], {}, `Revoked ${s.name}`); }, "Click again to revoke", { color: BAD })
            : iconButton(t, rm, "x", (_e, cx) => { ws.confirm = rm; cx.notify(); cx.timer.after(3000, (cx) => { if (ws.confirm === rm) { ws.confirm = null; cx.notify(); } }); }, "Revoke"))));
  };

  return v_flex().gap(16)
    .when(Boolean(ws.requests?.length), (el) => el.child(requestsCard(ws, t)))
    .child(card(t, "mp-sec-list").overflow_hidden()
      .when(read.state === "reading", (el) => el.child(emptyLine(t, "mp-sec-reading", "Reading the list of secrets…")))
      .when(read.state === "failed", (el) => el.child(emptyLine(t, "mp-sec-failed", "The list of secrets could not be read. It is read again by itself.")))
      .when(read.state === "read" && list.length === 0, (el) => el.child(emptyLine(t, "mp-sec-empty", "No secrets yet.", ["Add a secret", () => openForm("secret-add")])))
      .when(list.length > 0, (el) => el.child(colHead(t, COLS, { pl: 12, pr: 12 })))
      // Keyboard (workspace.js navMark): Enter edits, → actions (share, copy name, remove).
      .children(list.map((s, i) => ws.navMark(i === 0 ? row(s).border_t_0() : row(s), { key: `sec:${s.name}`, open: () => openForm("secret-add", { edit: s }), ref: { kind: "secret", name: s.name } }))));
}

function code(t, text) {
  return div().px(12).py(8).rounded(T.r.panel).bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(T.text.sm).font_family("JetBrains Mono").whitespace_normal().child(text);
}

// How long a pick is shown before the window has applied it (the layout rebuild takes a few seconds).
const BRIDGE_PICK_MS = 20000;
export function currentBridgeColour(now = Date.now()) {
  const saved = shared("mp.bridgeColors");
  const has = saved !== undefined && saved !== null;
  if (has && now - Number(shared("mp.bridgeColorsAt") ?? 0) < BRIDGE_PICK_MS) return normalizeBridgeColour(saved);
  // Otherwise what the window really uses: an upgrade or a layout reset puts the shipped theme back without
  // touching the saved choice (task P8.SS1.SH1.T10: Settings said LCARS on the plain light theme).
  try {
    const l = layout();
    if (l && typeof l === "object" && l.theme !== undefined && l.theme !== null) return colourFromThemeName(l.theme);
  } catch {}
  if (has) return normalizeBridgeColour(saved);
  try { return colourFromThemeName(settings()?.theme); } catch { return "none"; }
}

export function applyBridgeColour(colour, opts = {}) {
  const id = normalizeBridgeColour(colour);
  setShared("mp.bridgeColors", id);
  setShared("mp.bridgeColorsAt", Date.now());
  const appearance = shared("mp.themePick") ?? "system";
  let cur = null;
  try { cur = layout(); } catch {}
  const updated = cur && typeof cur === "object" && cur.id ? layoutWithColour(cur, id, appearance) : null;
  const actions = updated
    ? [{ name: "layout.set", args: { layout: keepCenter(JSON.parse(JSON.stringify(updated))) } }]
    : themeActionsFor(id, appearance);
  // A mod's run("layout.set") leaves the window unchanged; the CLI applies it (as lib.js bindBlocks does).
  for (const a of actions) {
    if (a.name === "layout.set") exec("herdr-app", ["do", "layout.set", "--layout", JSON.stringify(a.args.layout)], { timeout: 20000 }).catch(() => run(a.name, a.args));
    else run(a.name, a.args);
  }
  if (opts.persist !== false) {
    try { hp(["colors", id], { "no-apply": true }).catch(() => {}); } catch {}
  }
  return { color: id, actions };
}

export function settingsView(ws, t) {
  // Segmented control (same as Board / By agent).
  const opt = (id, label, on, onClick) => h_flex().id(id).h(22).px(T.sp.md).rounded(T.r.chip).items_center().cursor_pointer().text_size(T.text.sm).font_medium()
    .bg(on ? t.surface : clear).text_color(on ? t.foreground : t.muted).hover((st) => st.text_color(t.foreground))
    .on_click(onClick).child(label);
  const theme = shared("mp.themePick") ?? "system";
  const bridgeColour = currentBridgeColour();
  const lcarsOn = isLcarsFrameOn();
  const pickTheme = (k) => () => {
    setShared("mp.themePick", k);
    applyBridgeColour("none");
  };
  return v_flex().gap(16)
    .child(card(t, "mp-set-look").child(cardHeader(t, "Appearance"))
      .child(h_flex().px(12).pb(12).child(h_flex().p(2).gap(2).rounded(T.r.ctrl).bg(t.raised).border_1().border_color(t.border)
        .child(opt("mp-set-t-sys", "System", theme === "system" && bridgeColour === "none", pickTheme("system")))
        .child(opt("mp-set-t-light", "Light", theme === "light" && bridgeColour === "none", pickTheme("light")))
        .child(opt("mp-set-t-dark", "Dark", theme === "dark" && bridgeColour === "none", pickTheme("dark"))))))
    .child(card(t, "mp-set-colors").child(cardHeader(t, "Bridge colours"))
      .child(v_flex().px(12).pb(12).gap(8)
        .child(h_flex().child(h_flex().p(2).gap(2).rounded(T.r.ctrl).bg(t.raised).border_1().border_color(t.border)
          .children(BRIDGE_COLOUR_OPTIONS.map((c) => opt(`mp-set-c-${c.id}`, c.label, bridgeColour === c.id, () => applyBridgeColour(c.id))))))
        .child(div().text_size(T.text.xs).text_color(t.dim).child("Optional colour palette for the tactical bridge; every panel works with any choice."))))
    .child(card(t, "mp-set-lcars").child(cardHeader(t, "LCARS frame"))
      .child(h_flex().px(12).pb(12).child(h_flex().p(2).gap(2).rounded(T.r.ctrl).bg(t.raised).border_1().border_color(t.border)
        .child(opt("mp-set-lcars-off", "Off", !lcarsOn, () => setLcarsFrame(false)))
        .child(opt("mp-set-lcars-on", "On", lcarsOn, () => setLcarsFrame(true))))))
    .child(editorsCard(ws, t))
    .child(sandboxCard(t))
    .child(card(t, "mp-set-hp").child(cardHeader(t, "Agent command (fleetctl)"))
      .child(v_flex().px(12).pb(12)
        .child(ws.metaRow(t, "Command", hpCmd()))
        .child(ws.metaRow(t, "Data", fleetHome()))
        .child(ws.metaRow(t, "Secret list", `${fleetHome()}/secrets.json`))
        .child(ws.metaRow(t, "Secret values", "The operating system's secret store (never in a file)"))))
    .child(card(t, "mp-set-refresh").child(cardHeader(t, "Monitoring"))
      .child(v_flex().px(12).pb(12)
        .child(ws.metaRow(t, "This computer", `about every ${FLEET_EVERY / 1000} s`))
        .child(ws.metaRow(t, "Virtual machines", "every 15 s over SSH"))
        .child(ws.metaRow(t, "Projects & chat", "live (file watch)"))))
    .child(card(t, "mp-set-layout").child(cardHeader(t, "Layout"))
      .child(h_flex().px(12).pb(12).gap(8)
        .child(button(t, "mp-set-switch", "Switch Layout", () => run("layout.switch", {}), { small: true, iconName: "layout" }))
        .child(button(t, "mp-set-reset", "Reset Panels", () => { setShared("mp.leftCollapsed", false); setShared("mp.rightCollapsed", false); run("layout.reset", { name: lcarsLayoutName(isLcarsFrameOn()) }); }, { small: true }))));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./secrets.js";
import { registerMod } from "./modreg.js";
registerMod("secrets", SELF_MOD);
