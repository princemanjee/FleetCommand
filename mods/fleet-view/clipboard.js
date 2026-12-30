// Clipboard: your own notes, prompts and snippets. Stored in <fleet home>/clipboard.json
// (outside the layout folder, so sharing the layout never shares your notes).
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { readTextFile, writeTextFile } from "herdr";
import { DEMO_CLIPS } from "./demo.js";
import { relTime, emptyLine, trackHover, hovered, kbd } from "./ide.js";
import { demo, fleetHome, primeFleetHome, button, iconButton, card, grid, toast, fmtDate, iconEl } from "./lib.js";

const file = () => `${fleetHome()}/clipboard.json`;

export async function loadClips(real = false) {
  if (demo() && !real) return { text: null, items: DEMO_CLIPS };
  await primeFleetHome();
  // A file that is there and cannot be read holds the owner's snippets: `unread`, and `shut` when not even its text came.
  let text;
  try { text = await readTextFile(file()); } catch { return { text: null, items: Object.assign([], { unread: true, shut: true }) }; }
  try {
    if (!text) return { text, items: [] };
    const { items } = JSON.parse(text.replace(/^﻿/, ""));
    if (Array.isArray(items)) return { text, items };
  } catch {}
  return { text, items: Object.assign([], { unread: true }) };
}

// Where the last file that could not be read was put, said on the page.
let setAside = null;

// Read-modify-write with the snapshot check writeTextFile gives us.
export async function changeClips(fn) {
  for (let i = 0; i < 3; i++) {
    const { text, items } = await loadClips(true); // always the real file, also in demo mode
    if (items.shut) return false;
    const next = fn(items.slice());
    try {
      // Never written over: its text is put under a dated name first (null: only where no file is).
      let aside = null;
      if (items.unread) {
        aside = `${fleetHome()}/clipboard.unreadable-${new Date().toISOString().replace(/[:.Z]/g, "-").slice(0, -1)}.json`;
        await writeTextFile(aside, text, null);
      }
      await writeTextFile(file(), JSON.stringify({ items: next }, null, 2), text ?? null);
      if (aside) setAside = aside;
      return true;
    } catch {}
  }
  return false;
}

// Herdr's own clipboard: `write_to_clipboard` on a view's context. A view hands its context over
// once (rememberCx); callers that have one of their own pass it.
let lastCx = null;
export const rememberCx = (cx) => { if (cx) lastCx = cx; };
export async function copyText(text, cx) {
  try {
    (cx ?? lastCx).write_to_clipboard(String(text));
    return true;
  } catch { return false; }
}

const KIND_STYLE = { prompt: ["#8aa4c8", "bot"], note: ["#d4a35a", "list"], command: ["#79b8b0", "terminal"], link: ["#6f9fd0", "globe"] };

export function clipboardView(ws, t, openForm) {
  const items = ws.clips ?? [];
  const q = (ws.clipQ ?? "").toLowerCase();
  const shown = items.filter((c) => !q || `${c.title} ${c.text}`.toLowerCase().includes(q)).sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || String(b.updated).localeCompare(String(a.updated)));
  const cardFor = (c) => {
    const glyph = (KIND_STYLE[c.kind] ?? KIND_STYLE.note)[1];
    const rmId = `mp-clip-rm-${c.id}`;
    // One flat card: title row (muted kind icon inline, meta as " · " text), a clipped text preview
    // (no inner box), then Copy on the left and the quiet Edit / Delete on the right.
    // Shown on the marked card too: with the keys there is no pointer over it, and a missed hover hid them (task P30.SS2.SH2.T1).
    const hot = hovered("clip", c.id) || ws.confirm === rmId || ws.navSelKey?.() === `clip:${c.id}`;
    return trackHover(card(t, `mp-clip-${c.id}`).w_full().px(T.pad.card).py(T.sp.md).gap(T.sp.sm), "clip", c.id)
      .child(h_flex().h(T.h.icon).gap(T.sp.md).items_center()
        .child(iconEl(glyph, t.dim, T.icon.row))
        .child(div().flex_1().min_w(0).text_size(T.text.sm).font_medium().truncate().child(c.title || "Untitled"))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(c.kind ?? "note"))
        .child(relTime(t, `mp-clip-ts-${c.id}`, c.updated))
        .child(iconButton(t, `mp-clip-pin-${c.id}`, "pin", (_e, cx) => ws.clipChange(cx, (all) => all.map((x) => (x.id === c.id ? { ...x, pinned: !x.pinned } : x))),
          c.pinned ? "Unpin" : "Pin to top", { color: c.pinned ? t.accent : t.dim })))
      .child(div().h(T.lh.sm * 3).overflow_hidden()
        .text_size(T.text.sm).line_height(`${T.lh.sm}px`).whitespace_normal().text_color(t.muted)
        .when(c.kind === "command", (el) => el.font_family("JetBrains Mono").text_size(T.text.xs))
        .child(c.text))
      // Copy is the primary action (Enter); Edit / Delete are icon buttons shown on hover.
      .child(h_flex().h(T.h.btnSm).gap(T.sp.xs).items_center()
        .child(button(t, `mp-clip-copy-${c.id}`, "Copy", (_e, cx) => cx.spawn(async (cx) => { const ok = await copyText(c.text, cx); toast(ok ? "Copied" : "Copy failed", c.title, ok ? "success" : "error"); }), { small: true, iconName: "copy" }))
        .when(hot, (el) => el.child(kbd(t, "Enter")))
        .child(div().flex_1())
        .when(hot, (el) => el
          .child(iconButton(t, `mp-clip-edit-${c.id}`, "pencil", () => openForm("snippet", { edit: c }), "Edit (E)"))
          .child(ws.confirm === rmId
            ? ws.confirmButton(t, rmId, "Delete", (_e, cx) => ws.clipChange(cx, (all) => all.filter((x) => x.id !== c.id)), { small: true, ghost: true })
            : iconButton(t, rmId, "x", (_e, cx) => { ws.confirm = rmId; cx.notify(); cx.timer.after(3000, (cx) => { if (ws.confirm === rmId) { ws.confirm = null; cx.notify(); } }); }, "Delete"))));
  };
  return v_flex().gap(T.sp.xl)
    // "Nothing saved" only of a file that was read (task P30.SS2.SH3.T5).
    .when(!ws.clips || Boolean(items.unread), (el) => el.child(emptyLine(t, "mp-clip-unread", !ws.clips ? "Reading the clipboard…" : items.shut ? "The clipboard file could not be read. It is left as it is." : "The clipboard file could not be read. A new snippet keeps it under a dated name and starts a new one.", items.unread && !items.shut ? ["New snippet", () => openForm("snippet", {})] : undefined)))
    .when(Boolean(setAside), (el) => el.child(div().id("mp-clip-aside").text_size(T.text.sm).text_color(t.muted).whitespace_normal().child(`A clipboard file could not be read. It is kept as ${setAside}, and a new one was started.`)))
    .when(Boolean(ws.clips) && !items.unread && items.length === 0, (el) => el.child(emptyLine(t, "mp-clip-new", "Nothing saved yet.", ["New snippet", () => openForm("snippet", {})])))
    .when(items.length > 0 && shown.length === 0, (el) => el.child(emptyLine(t, "mp-clip-none", "No matches.")))
    // Keyboard (workspace.js navMark): Enter copies, E edits, P pins.
    .when(shown.length > 0, (el) => el.child(grid("mp-clip-grid", shown.map((c) => ws.navMark(cardFor(c), {
      key: `clip:${c.id}`,
      open: () => copyText(c.text).then((ok) => toast(ok ? "Copied" : "Copy failed", c.title, ok ? "success" : "error")),
      keys: { e: () => openForm("snippet", { edit: c }), p: (cx) => ws.clipChange(cx, (all) => all.map((x) => (x.id === c.id ? { ...x, pinned: !x.pinned } : x))) },
    }, true)), ws.contentW(), { min: 320, gap: T.sp.md })));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./clipboard.js";
import { registerMod } from "./modreg.js";
registerMod("clipboard", SELF_MOD);
