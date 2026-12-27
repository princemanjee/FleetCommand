// Fleet-View's notifications (layouts/fleet-view.json root "toast": "fleet-view";
// main.js gives this part to an overlay that carries toast props and no role).
// Why: clicking a toast ran its action (Herdr's own "X needs you / X finished" focuses that agent), but the
// Fleet-View window kept showing its page in the centre stack instead of the terminal area, so the click
// looked dead. Here the click runs the action, then, when the toast is about a terminal, shows the terminal
// area and puts the keyboard on that terminal. A terminal that is not a tab of this window (a worker on
// another machine, or one firstmate started with hc) opens as a peek. Look and copy-login button as the
// shipped toast mod.
import { div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, openOverlay, run, theme, agents, setShared, shared, settings, terminals, notify } from "herdr";
import { openTermPeek } from "./termpeek.js";
import { tourSizes } from "./lib.js";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const TERMINAL_ACTIONS = new Set(["agent.focus", "terminal.show", "pane.focus", "terminal.peek", "tab.select", "space.select", "agent.next", "agent.prev"]);

export const isToastProps = (p) => Boolean(p && !p.role && p.overlay && typeof p.title === "string");

// What a click does; exported for testing. Returns the list of commands run, in order.
// A terminal that is not a pane of this window opens look-only at its own size (peekFn, termpeek.js): Herdr's
// terminal.peek resized it under the window that shows it, and both garbled (P1.SS2.SH1.T17).
export function toastClick(p, runFn = run, liveAgents = null, peekFn = openTermPeek) {
  const done = [];
  const go = (name, args) => { done.push([name, args]); try { runFn(name, args); } catch {} };
  const a = p?.action;
  if (!a?.name) return done;
  const term = a.args?.terminal ?? null;
  if (!TERMINAL_ACTIONS.has(a.name)) { go(a.name, a.args ?? {}); return done; }
  let inWindow = true;
  if (term) {
    let list = liveAgents;
    if (!list) { try { list = agents() ?? []; } catch { list = []; } }
    // a terminal that is not a tab of this window (hc-started worker, here or elsewhere) cannot be focused: peek
    inWindow = list.some((x) => x.address === term);
  }
  if (term && !inWindow) {
    // Peek only a terminal the app lists live right now; otherwise say so, and open nothing else.
    let seen = true;
    try { seen = (terminals() ?? []).some((x) => x.address === term && x.state === "live"); } catch {}
    if (!seen) { done.push(["unreachable", { terminal: term }]); try { notify({ title: "Cannot show that terminal", body: `${term} is not reachable now (its machine is offline or restarting, or it has ended). Nothing else was opened.`, level: "error", timeout: 6000 }); } catch {} return done; }
    done.push(["termpeek", { terminal: term }]);
    try { peekFn(term); } catch {}
    return done;
  }
  go(a.name, a.args ?? {});
  if (a.name === "terminal.peek") return done;
  go("layout.select", { stack: "mp-center", child: "mp-terms" });
  if (term) go("pane.focus", { terminal: term });
  return done;
}

// Task P30.SS2.SH4.T7: Herdr puts every notice in the window's bottom right corner, which is where the chat's box is, and a mod
// cannot tell it another place. So while the chat is open a notice closes there and opens again as a small window clear of
// the box: left of the chat, or, when the chat fills the window, at the top right under its header.
const SIZE = { w: 340, h: 70, gap: 8 };
const FULL_RIGHT = 96; // room kept free at the right of a notice over the full chat (task P30.SS2.SH4.T8: it covered the strip's names)
const SHOWN_MS = 8000; // for a notice that does not say how long it stays
const SLOTS = (globalThis.__fvToastSlots ??= new Map()); // overlay id -> its place in the pile

/** Where the chat stands: "side", "full", or null when it is closed (its strip has no box to cover). */
export function chatPlace() {
  if (shared("mp.chatHidden") || shared("mp.rightCollapsed")) return null;
  return shared("mp.chatFull") ? "full" : "side";
}
/** The top left corner, in the window's own px, of the notice at `slot` in the pile. `chatW` is the chat's measured width. */
export function noticeSpot({ place, slot = 0, w, h, zoom = 1, lcars = false, chatW = 0 }) {
  const u = (n) => n * zoom, step = u(SIZE.h + SIZE.gap);
  // The full chat's strip, its margin and the LCARS frame's edge take 79 units at the right; the notice stands left of them.
  if (place === "full") return { x: Math.round(w - u(SIZE.w + FULL_RIGHT)), y: Math.round(u(lcars ? 160 : 100) + slot * step) };
  // A width measured before the chat went back from full is not the side column's.
  const column = chatW > 0 && chatW < w * 0.6 ? Math.max(chatW, u(380)) : u(380);
  return { x: Math.max(0, Math.round(w - column - u(SIZE.w + 48))), y: Math.round(h - u(lcars ? 72 : 36) - (slot + 1) * step) };
}
function windowNow() {
  const v = globalThis.window?.viewport_size?.() ?? {};
  let zoom = 1;
  try { zoom = Number(settings()?.zoom) || 1; } catch {}
  return { w: Number(v.width) || 0, h: Number(v.height) || 0, zoom, lcars: String(shared("layout") ?? "").includes("lcars"), chatW: Number(tourSizes().chat?.w) || 0 };
}
/** Opens the notice `p` again, clear of the chat's box, and closes the one there is. Null when it can stay where it is. */
export function moveNotice(p, place = chatPlace(), at = windowNow()) {
  if (!place || p.place === place || !(at.w > 0 && at.h > 0)) return null;
  const now = Date.now(), until = p.until ?? now + (Number(p.timeout) > 0 ? Number(p.timeout) : SHOWN_MS);
  if (until <= now) return null;
  const { overlay, role: _role, ...words } = p;
  const taken = new Set([...SLOTS].filter(([id]) => id !== overlay).map(([, s]) => s));
  let slot = 0;
  while (taken.has(slot)) slot++;
  const id = openOverlay({ mod: "fleet-view", props: { ...words, role: "toast", place, until }, kind: "window", width: SIZE.w, height: SIZE.h, at: noticeSpot({ ...at, place, slot }) });
  SLOTS.delete(overlay);
  SLOTS.set(id, slot);
  closeOverlay(overlay);
  return id;
}

export class HvToast {
  init(cx) {
    this.copied = false;
    const p = props() ?? {};
    // The window it was opened in again has no time of its own: it goes when the notice's time is over.
    if (p.until) cx?.timer?.after?.(Math.max(0, p.until - Date.now()), () => closeOverlay(p.overlay));
  }
  gone() { SLOTS.delete(props()?.overlay); }
  render(cx) {
    const t = theme();
    const p = props() ?? {};
    const place = chatPlace();
    if (place && p.place !== place && !this.moving) {
      this.moving = true;
      cx?.timer?.after?.(1, () => { try { moveNotice(p); } catch {} });
    }
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    return h_flex().id("toast").size_full().px(18).gap(12).items_center().bg(t.popover).cursor_pointer().hover((s) => s.bg(t.hover))
      .when(Boolean(p.until), (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation())) // a press is a click, not a drag
      .on_click(() => {
        const ran = toastClick(p);
        // the centre stack choice is also kept in shared "mp.center" (lib.showCenter), which the views read
        if (ran.some(([n, x]) => n === "layout.select" && x.child === "mp-terms")) { try { setShared("mp.center", "mp-terms"); } catch {} }
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(v_flex().flex_1().overflow_hidden()
        .child(div().truncate().font_semibold().text_size(13).text_color(t.foreground).child(login ? `${login[1]} needs a login: run` : p.title ?? ""))
        .when(!login && Boolean(p.body), (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(p.body ?? "")))
        .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
          .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
            .text_size(12).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
            .child(this.copied ? "Copied" : "Copy")))));
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./toast.js";
import { registerMod } from "./modreg.js";
registerMod("toast", SELF_MOD);
