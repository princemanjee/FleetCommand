// Text that can be selected and copied (task P4.SS1.SH1.T8: nothing on the Decisions page could be). A plain
// element's text cannot be selected in Herdr; a TextView's can (drag, double click, Ctrl+C / Cmd+C), so the
// words go through one. It has no right-click menu of its own, so this adds Copy. Paths and links in the words
// open on click, and `refLinks` lists each with a copy button.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, TextView, Popup } from "gpui-base";
import { exec, home } from "herdr";
import * as fs from "./safefs.js";
import { markdownOf, pathTarget, openArgs, allRefs, isFullPath, filesMarkdown, holdFiles, fileLinks } from "./textrefs.js";
import { hostOs, openerFor, iconButton, toast } from "./lib.js";
import { wordText } from "./words.js";
import { answerParts, CELL_PX } from "./answershape.js";

// What is selected in each text, and the one open right-click menu. Kept across redraws and reloads.
const S = (globalThis.__fvSelect ??= { sel: new Map(), menu: null });

function copy(cx, text, what = "Copied") {
  try {
    cx.write_to_clipboard(String(text));
    toast(what, String(text).length > 120 ? `${String(text).slice(0, 117)}...` : String(text), "success");
  } catch {
    toast("Could not copy", "The clipboard could not be reached.", "error");
  }
}

/** A click on a link or a path. `where`: {root, fleet} of the decision the words belong to. */
export async function openRef(ref, where, cx) {
  if (!ref) return;
  if (ref.kind === "url") {
    try { cx.open_url(ref.text); } catch { copy(cx, ref.text, "Could not open the link; it is copied"); }
    return;
  }
  const os = hostOs();
  const target = pathTarget(ref.text, { root: where?.root, fleet: where?.fleet, os, home: home() });
  if (target.action === "none") return copy(cx, ref.text, `${target.why} Its path is copied`);
  // `exists` refuses a path outside the folders the app lets a mod read; then the system's opener says.
  const there = await fs.exists(target.path).catch(() => true);
  if (!there) return toast("Not found on this computer", target.path, "warning");
  try {
    const r = await exec(openerFor(os), openArgs(target, os));
    // Windows Explorer exits 1 even when it opened the file.
    if (r?.code && os !== "windows") throw new Error(String(r.stderr || `exit ${r.code}`));
  } catch (e) {
    toast("Could not open it", String(e?.message ?? e), "error");
  }
}

const close = (cx) => { S.menu = null; cx.notify(); };

function copyMenu(t, id, text) {
  const picked = S.menu.picked;
  const item = (key, label, value) => div().id(`${id}-m-${key}`).h(T.h.rowDense).mx(T.sp.xs).px(T.sp.md).flex().items_center().rounded(T.r.ctrl).cursor_pointer()
    .text_size(T.text.sm).text_color(t.foreground).hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { copy(cx, value); close(cx); }).child(label);
  return v_flex().id(`${id}-menu`).w(160).py(T.sp.xs).rounded(T.r.panel).bg(t.popover).border_1().border_color(t.border).shadow_md()
    .on_mouse_down_out((_e, cx) => close(cx))
    .child(item("copy", "Copy", picked || text))
    .when(Boolean(picked) && picked !== text, (el) => el.child(item("all", "Copy all of it", text)));
}

/**
 * `text` as selectable text. `id` must be the same on every redraw (the selection is kept by it).
 * opts: size, color, weight, line (px), root and fleet (for the paths in it).
 */
export function selectable(t, id, text, { size = T.text.sm, color = null, weight = null, line = null, root = "", fleet = "local" } = {}) {
  const raw = String(text ?? "");
  // Worked out once per text, not on every draw (task P4.SS1.SH1.T10).
  const { refs, md } = markdownOf(raw);
  return shown(t, id, raw, md, { size, color, weight, line }, (url) => refs[Number(/^fc:(\d+)$/.exec(url)?.[1] ?? -1)], { root, fleet });
}

/**
 * An agent's answer, read as in its terminal (task P30.SS2.SH4.T10): its lists, bold, code and tables, in a column of `cols`
 * characters. Its words are data: a link or a path opens on a click alone, as in `selectable`, and nothing else in it acts.
 */
export function answerView(t, id, text, { cols, size = T.text.sm, color = null, line = null, root = "", fleet = "local", onFile = null }) {
  const raw = String(text ?? "");
  // `onFile(path, cx)`: every full path in the words is a link too, and a click on one goes there (task P31.SS1.SH1.T36).
  const files = onFile ? holdFiles(raw) : null;
  const linked = (md) => (files ? fileLinks(md, files.paths) : md);
  const ref = (url) => {
    const n = files && /^fc:(\d+)$/.exec(url)?.[1];
    if (n) return { kind: "path", text: files.paths[Number(n)] };
    return /^https?:\/\//i.test(url) ? { kind: "url", text: url } : /^[a-z][\w+.-]+:/i.test(url) ? null : { kind: "path", text: url };
  };
  const parts = answerParts(files?.text ?? raw, cols);
  return shown(t, id, raw, parts.length === 1 && parts[0].md ? linked(parts[0].md) : (textOf) => v_flex().w_full().min_w(0).gap(T.sp.md)
    .children(parts.map((part, n) => (part.md ? textOf(`${id}-${n}`, linked(part.md)) : tableOf(t, `${id}-${n}`, part, (cell, md) => textOf(cell, linked(md)))))), { size, color, line }, ref, { root, fleet, onFile });
}

/** Words shown as they were typed, with only the full paths in them clickable; null when there is none in them. */
export function filesText(t, id, text, { size = T.text.sm, color = null, line = null, onFile }) {
  const raw = String(text ?? ""), found = filesMarkdown(raw);
  return found && shown(t, id, raw, found.md, { size, color, line }, (url) => found.refs[Number(/^fc:(\d+)$/.exec(url)?.[1] ?? -1)], { onFile });
}

// A table with the widths of its columns; the last one takes the room that is left. Each cell is a text of its own.
const tableOf = (t, id, { rows, widths }, textOf) => v_flex().id(id).w_full().min_w(0).border_1().border_color(t.border)
  .children(rows.map((cells, r) => h_flex().id(`${id}-${r}`).w_full().items_stretch()
    .when(r === 0, (el) => el.bg(t.raised ?? t.hover))
    .when(r > 0, (el) => el.border_t_1().border_color(t.border))
    .children(widths.map((w, c) => div().px(CELL_PX / 2).py(T.sp.xs).min_w(0)
      .when(c < widths.length - 1, (el) => el.flex_none().w(w))
      .when(c === widths.length - 1, (el) => el.flex_1())
      .when(c > 0, (el) => el.border_l_1().border_color(t.border))
      .child(textOf(`${id}-${r}-${c}`, cells[c] ?? ""))))));

// `md` in a TextView, with the right-click menu that copies `raw`. `refOf`: what a clicked link's address stands for.
// `md` as a function draws more than one text: it is given what makes a TextView of an id and its Markdown.
function shown(t, id, raw, md, { size, color = null, weight = null, line = null }, refOf, where) {
  wordText(raw); // a check's own window keeps the words it draws (words.js); nothing elsewhere
  const textOf = (textId, words) => TextView.markdown(textId, words).selectable(true).raw_html(false)
    .w_full().text_size(size).text_color(color ?? t.foreground)
    .when(Boolean(weight), (el) => el.font_weight(weight))
    .when(Boolean(line), (el) => el.line_height(`${line}px`))
    .on_link_click((url, cx) => {
      const ref = refOf(String(url));
      if (where.onFile && ref?.kind === "path" && isFullPath(ref.text)) where.onFile(ref.text, cx);
      else openRef(ref, where, cx);
    })
    .on_selection_change((sel) => { if (sel?.text) S.sel.set(id, sel.text); else S.sel.delete(id); });
  const wrap = div().id(`${id}-w`).relative().w_full().min_w(0)
    .on_mouse_down("right", (e, cx) => {
      S.menu = { id, x: e.local_position?.x ?? 0, y: e.local_position?.y ?? 0, picked: S.sel.get(id) ?? "" };
      cx.stop_propagation();
      cx.notify();
    })
    .child(typeof md === "function" ? md(textOf) : textOf(id, md));
  if (S.menu?.id !== id) return wrap;
  // The menu hangs from a point where the pointer was, in the layer above the page. The point is placed by an
  // element of its own: a Popup pins to its trigger's box and takes no offset from the trigger itself.
  const point = Popup.new(`${id}-pop`, div().w(1).h(1)).anchor("top_left").content(copyMenu(t, id, raw));
  return wrap.child(div().absolute().left(S.menu.x).top(S.menu.y).child(point));
}

/** Every path and link named in `texts`, each with a copy button; a click opens it. null when there is none. */
export function refLinks(t, id, texts, { root = "", fleet = "local" } = {}) {
  const refs = allRefs(texts);
  if (!refs.length) return null;
  return v_flex().id(`${id}-refs`).gap(T.sp.xxs).min_w(0)
    .children(refs.map((r, n) => h_flex().id(`${id}-ref${n}`).gap(T.sp.sm).items_center().min_w(0)
      .child(iconButton(t, `${id}-ref${n}-copy`, "copy", (_e, cx) => { cx.stop_propagation(); copy(cx, r.text); }, r.kind === "url" ? "Copy the link" : "Copy the path"))
      .child(div().id(`${id}-ref${n}-open`).min_w(0).truncate().cursor_pointer().text_size(T.text.sm).text_color(t.accent)
        .hover((s) => s.text_color(t.foreground)).tooltip(r.kind === "url" ? "Open the link" : "Open the file or its folder")
        .on_click((_e, cx) => { cx.stop_propagation(); openRef(r, { root, fleet }, cx); }).child(r.text))));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./selectable.js";
import { registerMod } from "./modreg.js";
registerMod("selectable", SELF_MOD);
