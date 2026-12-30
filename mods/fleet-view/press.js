// Presses a control of the window without a pointer, for `fleetctl window check` (task P30.SS2.SH1.T2, ticket G2).
//
// A hidden window has no pointer. So while a part draws, each control it draws gets a name: what is pressed (a button, a
// menu item, a tab, a link), a field, the keys a part listens to. The command `fleet-view.words:press:<json>` then runs
// the handlers the page itself put on that control, in the order a click runs them: the press on the control and on
// what lies around it, then the click, each until one stops it. No page knows of it.
//
// Only a check's own window loads this file (words.js: the kept value mp.windowCheck, written before the window
// starts). In the owner's window it is never loaded and the command is refused there (words.js).
//
// What a press would hand to the runtime for outside the window (a link, a text for this computer's clipboard) is
// written down and not done. The check says so beside the button. A page that runs the system's own opener cannot be
// kept from it, so such a control is not pressed: one whose handler says so is refused here, the others are marked in
// the check's lines (src/window-check-buttons.ts).
//
// Of the mod this module imports nothing; words.js hands it its own state.

const NONE = { shift: false, control: false, alt: false, platform: false, function: false };
const AT = { x: 400, y: 300 };
/** How often a part looks whether something is to be pressed on it. */
export const LOOK_MS = 100;
/** How long typed text has to reach the page by itself. */
const TYPED_MS = 200;
/** How long a press waits for what it started. */
const WAIT_MS = 1500;
/** How long after a press its answer is written. */
const ANSWER_MS = 150;
/** Waits that are over at a time. Any part's clock ends them: the pressed part may have closed itself, clock and all. */
const LATER = [];
const later = (ms) => new Promise((ok) => { LATER.push({ at: Date.now() + ms, ok }); });
function endWaits() {
  for (let i = LATER.length - 1; i >= 0; i--) if (LATER[i].at <= Date.now()) LATER.splice(i, 1)[0].ok();
}

/** What is known of an element: kept on the element itself, so it goes when the draw's elements go. */
const rec = (el) => (el.__press ??= { kids: [] });
const isEl = (x) => x !== null && typeof x === "object" && typeof x.child === "function";

/** A handler that runs this computer's opener: the browser or the Finder would come up on the person's screen. */
const OPENS = /\b(openPath|openDocs|openLink|openUrl)\(/;

/** Everything a press did that leaves the window, since it was last asked. */
const OUT = [];

let W = null; // words.js's state: W.cur is the draw that is open
/** This element can be pressed or typed in: the open draw holds it. */
function mark(el) {
  const r = rec(el);
  if (r.marked || !W?.cur) return r;
  r.marked = true;
  (W.cur.els ??= []).push(el);
  return r;
}

function link(parent, x, slot) {
  if (isEl(x)) { const r = rec(x); r.up = parent; if (slot) r.slot = slot; rec(parent).kids.push(x); }
  else if (typeof x === "string" || typeof x === "number") rec(parent).kids.push(String(x));
}

/** The colours an element was given last: a choice that is made is often only told by them. */
const paint = (el, what, x) => { (rec(el).paint ??= {})[what] = typeof x === "string" ? x : JSON.stringify(x) ?? ""; };

/** A handler that only keeps the press from the page around it is no control. */
const onlyStops = (f) => /^[^{]*(=>\s*[\w$]+\.stop_propagation\(\)\s*|\{\s*[\w$]+\.stop_propagation\(\);?\s*\})$/.test(String(f).trim());

/**
 * A part of a page that scrolls sideways (the Plan's board) is shown to its end for one picture, and let go again. The page
 * gives it no handle and knows nothing of this: the area gets one here, while a check asks for it. `left` is where a mark
 * of one pixel lies in it, which is then brought on the screen.
 */
const SIDE = { Handle: null, box: null, id: null, handle: null, left: null };
function trackSide(el) {
  if (SIDE.id === null || el.__press?.id !== SIDE.id) return;
  try {
    el.track_scroll(SIDE.handle);
    if (SIDE.left !== null) el.relative().child(SIDE.box().absolute().top(0).left(SIDE.left).w(1).h(1));
  } catch {} // a handle of a view that is gone
}
/** "hold" gives the area its handle, whose sizes are known after the next draw; "end" shows its right end; "off" lets it go. */
function sideways({ name, side }) {
  if (side === "hold" || side === "off") {
    try { SIDE.handle?.release(); } catch {}
    Object.assign(SIDE, { id: null, handle: null, left: null });
    if (side === "hold") Object.assign(SIDE, { id: name, handle: SIDE.Handle.new() });
    return;
  }
  if (SIDE.id !== name) throw new Error(`"${name}" was not held before it is scrolled`);
  const all = SIDE.handle.content_size().width, seen = SIDE.handle.viewport_size().width;
  if (!(seen > 0)) throw new Error(`"${name}" was not drawn, so it cannot be scrolled`);
  if (all <= seen + 1) throw new Error(`"${name}" ${WHOLE_WIDTH}`);
  SIDE.left = Math.floor(all) - 1;
  SIDE.handle.scroll_to_item(0); // the mark is the area's first child: it is put in before the page's own
}
/** Said of a part that needs no sideways scroll (dev/window-check.ts asks for these words). */
export const WHOLE_WIDTH = "is on the screen in its whole width";

const HOOKS = {
  child: (el, x) => link(el, x),
  children: (el, xs) => { for (const x of [xs].flat(2)) link(el, x); },
  content: (el, x) => link(el, x, "content"),
  trigger: (el, x) => { link(el, x, "trigger"); rec(el).trigger = x; },
  id: (el, x) => { rec(el).id = String(x); },
  tooltip: (el, x) => { if (typeof x === "string") rec(el).tip = x; },
  open: (el, x) => { rec(el).open = Boolean(x); },
  cursor_not_allowed: (el) => { mark(el).off = true; },
  overflow_x_scrollbar: (el) => trackSide(el),
  track_focus: (el, x) => { rec(el).focus = x; },
  bg: (el, x) => paint(el, "bg", x),
  border_color: (el, x) => paint(el, "border", x),
  text_color: (el, x) => paint(el, "text", x),
  key_context: (el, x) => { rec(el).context = String(x); },
  on_click: (el, f) => { mark(el).click = f; },
  on_mouse_down: (el, button, f) => { const r = rec(el); if (!onlyStops(f)) mark(el); (r.down ??= {})[button] = f; },
  on_mouse_up: (el, button, f) => { (rec(el).upOn ??= {})[button] = f; },
  on_hover: (el, f) => { rec(el).hover = f; },
  on_mouse_down_out: (el, f) => { mark(el).outside = f; },
  on_open_change: (el, f) => { mark(el).change = f; },
  on_item_click: (el, f) => { mark(el).item = f; },
  on_key_down: (el, f) => { mark(el).key = f; },
  on_action: (el, name, f) => { (mark(el).actions ??= {})[name] = f; },
};

/** Put the names in place on one kind of element (its prototype). `undo` collects the ways back. */
export function hookElements(proto, undo) {
  for (const [name, note] of Object.entries(HOOKS)) {
    if (!Object.prototype.hasOwnProperty.call(proto, name) || typeof proto[name] !== "function") continue;
    const was = proto[name];
    proto[name] = function (...a) { note(this, ...a); return was.apply(this, a); };
    undo.push(() => { proto[name] = was; });
  }
}

/**
 * The makers a page calls by name: a Popover's id, and a field with its text state. A state's handlers are given to it
 * once, when it is made, so they are kept from then on (Enter in a field runs the ones for "submit").
 */
export function hookMakers({ Popover, Input, Textarea, InputState, TextareaState, ScrollHandle, h_flex }, undo) {
  Object.assign(SIDE, { Handle: ScrollHandle ?? null, box: h_flex ?? null, id: null, handle: null, left: null });
  const wrap = (O, f) => {
    if (typeof O?.new !== "function") return;
    const was = O.new;
    O.new = function (...a) { return f(was.apply(this, a), ...a); };
    undo.push(() => { O.new = was; });
  };
  wrap(Popover, (el, id) => { rec(el).id = String(id); return el; });
  for (const I of [Input, Textarea]) wrap(I, (el, st) => { mark(el).field = st; return el; });
  for (const S of [InputState, TextareaState]) wrap(S, (st, o) => {
    try {
      const on = st.on;
      const kept = { hint: String(o?.placeholder ?? ""), many: S === TextareaState, submit: [], change: [], heard: 0 };
      Object.defineProperty(st, "__press", { value: kept, enumerable: false });
      st.on = function (event, f) {
        if (event === "submit") kept.submit.push(f);
        if (event !== "change") return on.call(this, event, f);
        kept.change.push(f);
        return on.call(this, event, function (...a) { kept.heard++; return f.apply(this, a); });
      };
    } catch {}
    return st;
  });
}

/** What stands on a control, in the order drawn. */
function label(el, most = 120) {
  const out = [];
  const walk = function walk(x) { if (typeof x === "string") out.push(x.trim()); else for (const k of x.__press?.kids ?? []) walk(k); };
  walk(el);
  return out.filter(Boolean).join(" ").slice(0, most);
}

/** The colours of a control and of what stands on it. The check holds them against the same control before the press. */
function look(el) {
  const out = [];
  const walk = function walk(x) { if (!isEl(x)) return; const p = x.__press?.paint; if (p) out.push([p.bg, p.border, p.text].map((c) => c ?? "").join(",")); for (const k of x.__press?.kids ?? []) walk(k); };
  walk(el);
  return out.join("|").slice(0, 400);
}

/** Whether the element is on the screen: it is part of what the draw gave back, and in no menu that is closed. */
function drawn(el, root) {
  for (let x = el; ; x = x.__press.up) {
    const up = x.__press?.up;
    if (!up) return root === undefined || x === root;
    if (x.__press.slot === "content" && up.__press.open === false) return false;
  }
}
const inMenu = (el) => { for (let x = el; x; x = x.__press?.up) if (x.__press?.slot === "content") return true; return false; };

/** What stands in a field, so that the check sees what it typed. The fleet of a check is made up: nothing in it is private. */
const valueOf = (st) => { try { const v = st.value(); return v ? { value: String(v).slice(0, 200) } : {}; } catch { return {}; } };

/** Every control a part's last finished draw put on the screen: [{ name, kind, label, tip }] with its element. */
export function controlsOf(e) {
  const out = [];
  const seen = new Map();
  const add = (el, kind, base, more = {}) => {
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.push({ el, kind, name: n === 1 ? base : `${base}#${n}`, ...more });
  };
  for (const el of e?.els ?? []) {
    const r = el.__press;
    if (!drawn(el, e.root)) continue;
    const text = label(el);
    const press = r.down?.left && !onlyStops(r.down.left) ? r.down.left : null;
    const said = { ...(text ? { label: text } : {}), ...(r.tip ? { tip: r.tip } : {}), ...((r.click || press) && look(el) ? { look: look(el) } : {}) };
    const base = r.id ?? r.tip ?? text ?? "";
    if (r.field) {
      const st = r.field.__press;
      add(el, "field", r.id ?? `field:${st?.hint || (st?.many ? "long text" : "text")}`, { ...(st?.hint ? { label: st.hint } : {}), ...valueOf(r.field) });
    }
    if (r.click) add(el, inMenu(el) ? "menu item" : "button", base || "no name", said);
    else if (press) add(el, "press", base || "no name", said);
    // A menu's own trigger. One that also has a click of its own is in the list by that.
    if (r.change && r.trigger && !r.trigger.__press?.click) add(r.trigger, "menu", `${r.id ?? "menu"}`, { ...(label(r.trigger) ? { label: label(r.trigger) } : {}) });
    if (r.down?.right && !onlyStops(r.down.right)) add(el, "right press", `right:${base || "no name"}`, said);
    if (r.off && !r.click) add(el, "off", base || "no name", said);
    if (r.item) add(el, "list", `list:${r.id ?? "rows"}`);
    if (r.key) add(el, "keys", `keys:${r.context ?? r.id ?? e.part}`);
    for (const name of Object.keys(r.actions ?? {})) add(el, "key", `key:${name}`);
  }
  return out;
}

/** The controls as the check reads them: no element in it. */
export const sayControls = (e) => controlsOf(e).map(({ el: _el, ...x }) => x);

/** A context for a handler: what would leave the window is written down and not done, also in the work it starts. */
export function insideOnly(cx, stopped = {}) {
  if (!cx) return cx;
  const over = {
    write_to_clipboard: (text) => { OUT.push({ clipboard: String(text).slice(0, 200) }); },
    open_url: (url) => { OUT.push({ url: String(url) }); },
    stop_propagation: () => { stopped.yes = true; },
    propagate: () => { stopped.yes = false; },
  };
  if (typeof cx.spawn === "function") over.spawn = (body, o) => cx.spawn((c) => body(insideOnly(c)), o);
  const timer = cx.timer;
  if (timer) over.timer = {
    after: (ms, f, o) => timer.after(ms, (c) => f(insideOnly(c)), o),
    every: (ms, f, o) => timer.every(ms, (c) => f(insideOnly(c)), o),
  };
  return Object.create(cx, Object.fromEntries(Object.entries(over).map(([k, value]) => [k, { value }])));
}
/** The same two for the context a part draws with: a page may keep it for later (clipboard.js). */
function guardDraw(cx) {
  try {
    if (!cx || cx.__guarded) return;
    cx.write_to_clipboard = (text) => { OUT.push({ clipboard: String(text).slice(0, 200) }); };
    cx.open_url = (url) => { OUT.push({ url: String(url) }); };
    Object.defineProperty(cx, "__guarded", { value: true });
  } catch {}
}

/** Run one kind of handler on the element and on what lies around it, inside out, until one stops it. */
function along(el, pick, event, cx, waits, last) {
  const stopped = {};
  const c = insideOnly(cx, stopped);
  let at = null;
  for (let x = el; x && !stopped.yes && at !== last; x = x.__press?.up) {
    at = x;
    const f = x.__press ? pick(x.__press) : null;
    if (typeof f !== "function") continue;
    const r = f(event, c);
    if (typeof r?.then === "function") waits.push(r);
  }
  return stopped.yes ? at : undefined;
}

const within = (el, box) => { for (let x = el; x; x = x.__press?.up) if (x === box) return true; return false; };
const inTrigger = (el) => { for (let x = el; x; x = x.__press?.up) if (x.__press?.slot === "trigger") return x.__press.up; return null; };

/** Press it, type in it, or give it a key: what the runtime does for a person's hand, with the page's own handlers. */
function act(e, job, cx, waits) {
  if (job.side !== undefined) { sideways(job); return; }
  const all = controlsOf(e);
  const c = all.find((x) => x.name === job.name);
  if (!c) throw new Error(`no control "${job.name}" on the ${e.part}`);
  const r = c.el.__press;
  // The pointer is put on it and nothing is pressed: some buttons are drawn only under the pointer.
  if (job.hover) {
    if (typeof r.hover !== "function") throw new Error(`"${job.name}" does nothing under the pointer`);
    r.hover(true, insideOnly(cx));
    return;
  }
  for (const f of [r.click, r.down?.left]) if (OPENS.test(String(f ?? ""))) throw new Error(`"${job.name}" opens something on this computer: it is not pressed`);
  if (c.kind === "off") throw new Error(`"${job.name}" is off: it takes no press`);
  if (c.kind === "field") {
    const st = r.field;
    st.focus?.();
    if (job.text !== undefined) {
      const kept = st.__press, was = kept?.heard;
      st.set_value(String(job.text));
      // A key a person types always tells the page the text changed. A text set from code does so later, and in a long
      // field not at all: the page then hears it from here.
      if (kept?.change.length) waits.push(new Promise((ok) => cx.timer.after(TYPED_MS, (c) => {
        if (kept.heard === was) for (const f of kept.change) f({}, insideOnly(c));
        ok();
      })));
    }
    if (job.key === "enter") for (const f of st.__press?.submit ?? []) { const p = f({ secondary: false, shift: false }, insideOnly(cx)); if (typeof p?.then === "function") waits.push(p); }
    return;
  }
  if (c.kind === "list") { const p = r.item(String(job.key ?? ""), insideOnly(cx)); if (typeof p?.then === "function") waits.push(p); return; }
  if (c.kind === "keys") {
    // Keys go to the part that has the keyboard, and the pages look whether they have it.
    try { r.focus?.focus(); } catch {}
    const chord = String(job.key ?? "");
    const parts = chord.split("-");
    const key = parts.pop() || "-";
    const has = (m) => parts.includes(m);
    along(c.el, (x) => x.key, { key, keystroke: chord, is_held: false, ...(key.length === 1 ? { key_char: key } : {}),
      modifiers: { shift: has("shift"), control: has("ctrl"), alt: has("alt"), platform: has("cmd"), function: false } }, cx, waits);
    return;
  }
  if (c.kind === "key") { const name = job.name.slice(4).replace(/#\d+$/, ""); along(c.el, (x) => x.actions?.[name], { action: name }, cx, waits); return; }
  const button = c.kind === "right press" ? "right" : "left";
  const event = { button, click_count: 1, modifiers: NONE, position: AT, local_position: { x: 4, y: 4 }, bounds: { x: AT.x - 4, y: AT.y - 4, width: 80, height: 24 } };
  // A press outside an open menu closes it, and tells whoever asked to know.
  for (const el of e.els ?? []) {
    const x = el.__press;
    if (!drawn(el, e.root)) continue;
    if (x.outside && !within(c.el, el)) x.outside(event, insideOnly(cx));
    if (x.change && x.open && !within(c.el, el)) x.change(false, insideOnly(cx));
  }
  // Who stops the press keeps it from all that lies around: those never see it go down, so they are not clicked.
  const stop = along(c.el, (x) => x.down?.[button], event, cx, waits);
  along(c.el, (x) => x.upOn?.[button], event, cx, waits);
  if (button === "right") return;
  along(c.el, (x) => x.click, { click_count: 1, modifiers: NONE }, cx, waits, stop);
  const menu = inTrigger(c.el);
  if (menu?.__press.change) menu.__press.change(!menu.__press.open, insideOnly(cx));
}

/** A part draws: its context is guarded, what it gives back is kept, and it looks for presses from now on. */
export function watchPart(v, e, words) {
  W = words;
  e.view = v;
  const part = v.part;
  if (!part || part.__pressed || typeof part.render !== "function") return;
  const was = part.render;
  Object.defineProperty(part, "__pressed", { value: true });
  part.render = function (cx) {
    guardDraw(cx);
    const now = Date.now();
    const held = words.parts.get(v) ?? e;
    // The part's own clock carries a press out: a handler needs the context of the view it stands in. A clock lost
    // when the window's code was loaded again is started again.
    if (!held.lookAt || now - held.lookAt > 5000) {
      held.lookAt = now;
      try { cx.timer.every(LOOK_MS, (c) => { held.lookAt = Date.now(); endWaits(); runJobs(held, c); }); } catch {}
    }
    const el = was.call(this, cx);
    if (held.next) held.next.root = el;
    return el;
  };
}

function runJobs(e, cx) {
  const jobs = (e.jobs ?? []).splice(0);
  for (const job of jobs) {
    const waits = [];
    let error;
    OUT.length = 0;
    try { act(e, job, cx, waits); } catch (x) { error = String(x?.message ?? x); }
    try { cx.notify(); } catch {}
    // What a press started and hands back is waited for a while: the answer says whether it failed.
    const wait = waits.length ? Promise.race([Promise.all(waits).then(() => undefined, (x) => String(x?.message ?? x)), later(WAIT_MS)]) : Promise.resolve();
    // A button that closes its own dialog takes the dialog's unfinished work with it, the write of this answer too. So the
    // answer is written a moment later, by the clock of a part that is still there.
    wait.then((late) => {
      const how = { ok: !(error ?? late), ...(error ?? late ? { error: error ?? late } : {}), out: OUT.slice() };
      LATER.push({ at: Date.now() + ANSWER_MS, ok: () => job.done(how) });
    });
  }
}

/**
 * Press `name` on the part whose name begins with `part`. Answers { ok, error?, out } once it was carried out. `job` may
 * hold `text` to type in a field, and `key` for a field ("enter"), a part's keys ("down", "cmd-k") or a list's row.
 */
export function press(job, words, answer) {
  const end = async (how) => { await answer(how); return how; };
  const parts = [...words.parts.values()].filter((e) => e.part === job.part || String(e.part).startsWith(`${job.part} `));
  // The newest of the name: a part built again leaves its old one behind.
  const e = parts.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
  if (!e) return end({ ok: false, error: `no part "${job.part}" in this window`, out: [] });
  return new Promise((ok) => {
    let said = false;
    const done = (how) => { if (said) return; said = true; end(how).then(ok); };
    (e.jobs ??= []).push({ ...job, done });
  });
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./press.js";
import { registerMod } from "./modreg.js";
registerMod("press", SELF_MOD);
