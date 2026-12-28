// View of a terminal this window has no pane for, another machine's or a headless one (overlay role "termpeek",
// props { terminal, name }). It types since task P10.SS1.SH1.T213 (below); it was look-only before.
// P1.SS2.SH1.T17: the Mac's peek of the PC First Mate showed garbled text. Herdr's terminal.peek resizes the
// terminal it shows to the peek's size (the PC First Mate went from 211x65, its pane in the PC window, to 124x35).
// The PC window shows that terminal too, so the two windows take the size in turn; each time the PC window sets
// its size back, the program redraws for 211 columns and the Mac peek, still 124 wide, lays that screen into its
// own grid: lines cut and run into each other and the status line lands in the middle of the text.
// `hc attach --observe` replays the screen into a grid of another size the same way. So a terminal of another
// machine is shown here as the core's own text of its screen (`hc read --json`), one line per row at the size the
// terminal really has, read again every second. It never resizes the terminal, so neither window garbles, and the
// other machine's own view of it is left at its size. A terminal this window owns (a pane here) keeps Herdr's
// live view (agent.focus); this one is for every terminal another window or machine shows.
// Task P10.SS1.SH1.T213: the owner, 20 Dec, "i can see the termianl buti cant interact with it". The view now
// types. It reaches the terminal over the full bridge (not look-only), and keys, Enter, Ctrl+C and paste go to it
// as INPUT frames. The line being typed is drawn at the prompt, because the bridge sends it on Enter (herdr-core
// types a whole line, or named keys). It still never sends RESIZE, so the terminal keeps its own size and neither
// window garbles (T17 kept). The view follows the window: rows are clipped and scroll.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { theme, props, closeOverlay, hc, terminals, openOverlay, shared, setShared } from "herdr";
import { iconEl, rememberFocus, machineChip, agentTags, tagChips, shortAgentName, crewNow, crewProjects, liveListed, liveListReady, listAllProjects, loadProject, toast, OK, WARN, BAD } from "./lib.js";
import { connectBridge, takeFrames, concatBytes, asBytes, applyOutput, utf8, pathText, PATH_API, PATH_HC, PATH_READ } from "./termbridge.js";
import { pasteText, keyText, isPasteKey, typedRows, TypedLines, typedNotes, connectingNote } from "./bridgeclient.js";

// The peek types (task P10.SS1.SH1.T213), so it asks for the full bridge, never the look-only one.
export const PEEK_LOOK_ONLY = false;

const MOD = "fleet-view";
const FRAME_OUTPUT = 1;
const FRAME_EXIT = 2;
const FRAME_HELLO = 3;
const FRAME_SENT = 7;
export const POLL_MS = 1000;

// The screen's rows as `hc read` gives them: trailing spaces off each row and the blank rows under the last
// written one dropped, so the view ends at the prompt. Tabs are already cells in the core's text.
export function screenLines(text) {
  const rows = String(text ?? "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\s+$/u, ""));
  while (rows.length > 0 && rows[rows.length - 1] === "") rows.pop();
  return rows;
}

// A row cut into runs of ordinary text and of Nerd Font icons (the Private Use Areas, where status lines and prompts
// keep their icons): Herdr's terminals draw those from its bundled "Symbols Nerd Font", which JetBrains Mono lacks.
const ICON = /[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;
export function rowRuns(line) {
  const out = [];
  for (const ch of String(line ?? "")) {
    const icon = ICON.test(ch);
    const last = out[out.length - 1];
    if (last && last.icon === icon) last.text += ch;
    else out.push({ text: ch, icon });
  }
  return out;
}
export const ICON_FONT = "Symbols Nerd Font";

// The terminal as the core lists it now (cols, rows, state, status, name), or null when it is not listed.
export function termInfo(addr, list) {
  const all = list ?? (() => { try { return terminals(); } catch { return []; } })();
  return all.find((x) => x.address === addr) ?? null;
}

// The line under the title: where it runs, its size, that typing goes to it and that it is not resized.
export function peekNote(addr, info, typing = true) {
  const mach = String(addr).includes("/") ? String(addr).split("/")[0] : "this machine";
  const size = info?.cols && info?.rows ? ` at its own size, ${info.cols}×${info.rows}` : "";
  // null: the line before this one says what becomes of what is typed.
  const keys = typing === null ? "" : typing ? "Type here: each line goes on Enter, Ctrl+C and paste work. " : "Look only until the bridge connects. ";
  return `On ${mach}${size}. ${keys}It is not resized, so it reads the same here as in ${mach}'s window.`;
}

// Which path is feeding the view: green for the herdr API (the default), amber for the hc fallback, red when
// there is no bridge and the screen is read every second. The words say it too, so colour is never the only cue.
export function pathTone(path) {
  if (path === PATH_API) return OK;
  if (path === PATH_HC) return WARN;
  if (path === PATH_READ) return BAD;
  return null;
}
export function pathChip(t, path, exited) {
  const tone = exited ? t.dim : (pathTone(path) ?? t.dim);
  const words = exited ? "finished" : pathText(path);
  return h_flex().id("fv-tp-path").flex_none().gap(6).items_center().px(8).h(22).rounded(T.r.ctrl)
    .border_1().border_color(tone).text_size(T.text.xs).text_color(t.foreground)
    .child(div().size(7).rounded(4).bg(tone))
    .child(words);
}

// The line under the title: why it fell back (when it did), then where it runs and that it is look-only.
export function liveNote(v, info) {
  if (v.exited) return `The terminal finished${v.exited.code != null ? ` (exit ${v.exited.code})` : ""}. ${peekNote(v.addr, info, false)}`;
  if ((v.path === PATH_API || v.path === PATH_HC) && v.err) return `Connected (${pathText(v.path)}), but ${v.err}.`;
  if (v.path === PATH_HC) return `herdr API failed (${v.failed ?? "no reason given"}); connected through hc instead. ${peekNote(v.addr, info)}`;
  if (v.path === PATH_READ) return `No bridge (${v.bridgeErr ?? v.err ?? "unknown"}). A line typed now is not sent. Showing hc read every second. ${peekNote(v.addr, info, false)}`;
  if (!v.ws && v.typed) return `${connectingNote(v.typed)} ${peekNote(v.addr, info, null)}`;
  if (v.err) return `Cannot read ${v.addr}: ${v.err}`;
  return peekNote(v.addr, info, Boolean(v.ws));
}

/**
 * Whose terminal this is, for the head (task P30.SS2.SH4.T13: two agents whose names differ by one digit were mixed up):
 * the short name the crew list shows, and the title of its Task when the window knows it.
 */
export function peekHead(addr, name, info, crew = null, projects = null) {
  const running = crew ?? (() => { try { return crewNow().running; } catch { return []; } })();
  const row = running.find((r) => String(r.address) === String(addr)) ?? null;
  const id = String(row?.task || info?.labels?.["fleet.task"] || "").replace(/@.*$/, "");
  // The agent's project, then every copy of it on another machine: one of them has the plan.
  const dock = String(row?.p?.name ?? info?.labels?.["fleet.spacedock"] ?? "").toLowerCase();
  const all = (() => { try { return projects ?? crewProjects(); } catch { return []; } })();
  const copies = [row?.p, ...all.filter((p) => dock && String(p?.name).toLowerCase() === dock)];
  const isIt = (x) => x?.title && String(x.id).toLowerCase() === id.toLowerCase();
  const task = id ? copies.flatMap((p) => [p?.tasks?.find?.(isIt), p?.planItems?.find?.(isIt)]).find(Boolean) : null;
  return { short: shortAgentName(name ?? row?.name ?? info?.name ?? addr), task: id, dock, title: task?.title ?? "" };
}

/** What a view says of the typed lines, under its title: one line each, and what to do about those that did not go. */
export function typedBar(t, id, typed, { onAgain, onClear, ended = false }) {
  const notes = typedNotes(typed);
  const lost = typed.notSent.length > 0, stuck = typed.down && !typed.ws && !ended;
  if (notes.length === 0 && !stuck) return null;
  const tone = { bad: BAD, warn: WARN, dim: t.dim };
  const act = (key, label, fn) => h_flex().id(`${id}-${key}`).flex_none().items_center().px(8).h(T.h.btnSm).rounded(T.r.ctrl)
    .border_1().border_color(t.border).cursor_pointer().text_size(T.text.sm).text_color(t.foreground).hover((s) => s.bg(t.hover))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => fn(cx)).child(label);
  return h_flex().id(id).flex_none().px(12).py(4).gap(8).items_center().border_b_1().border_color(t.border)
    .child(v_flex().flex_1().min_w(0).gap(2)
      .children(notes.map((n, i) => div().id(`${id}-n${i}`).text_size(T.text.sm).font_medium().text_color(tone[n.tone]).child(n.text))))
    .when((lost || stuck) && !ended, (el) => el.child(act("again", lost ? "Send again" : "Connect again", onAgain)))
    .when(lost || typed.unsure.length > 0, (el) => el.child(act("clear", "Clear", onClear)));
}

/** A view that closes with lines that wait for a connection says that they did not go: they go with it. */
export function closedUnsent(typed, who) {
  const held = typed.ws ? [] : typed.held();
  if (held.length === 0) return false;
  try { toast(`NOT sent to ${who}`, `The view closed before it was connected: ${held.map((x) => x.name).join(", ").slice(0, 200)}`, "error"); } catch {}
  return true;
}

export function openTermPeek(addr, name) {
  rememberFocus();
  return openOverlay({ mod: MOD, props: { role: "termpeek", terminal: addr, name: name ?? null }, kind: "dialog", width: 0.86, height: 0.86 });
}

// The palette's "peek-type:<keys>" types into the open peek in a check (task P10.SS1.SH1.T213). The palette and the
// peek are separate views: on Windows they share no module state, so the keys go through the shared key below, a
// short numbered queue the peek reads on its tick.
export const TYPE_KEY = "fv.peekType";
export function queueType(spec, read = shared, write = setShared) {
  const q = (() => { try { return read(TYPE_KEY); } catch { return null; } })();
  const list = Array.isArray(q?.list) ? q.list : [];
  const n = (list.length ? list[list.length - 1].n : 0) + 1;
  try { write(TYPE_KEY, { list: [...list, { n, keys: String(spec ?? "") }].slice(-20) }); } catch {}
  return n;
}
const lastTyped = () => { try { const l = shared(TYPE_KEY)?.list; return Array.isArray(l) && l.length ? l[l.length - 1].n : 0; } catch { return 0; } };
// "{enter}", "{ctrl-c}", "{esc}", "{backspace}", "{paste:<text>}" are keys; everything else is typed as it is.
export function devKeys(spec) {
  const out = [];
  const re = /\{(enter|esc|backspace|tab|ctrl-([a-z])|paste:([^}]*))\}|([\s\S])/g;
  for (let m = re.exec(String(spec ?? "")); m; m = re.exec(String(spec ?? ""))) {
    if (m[4] !== undefined) out.push({ key: m[4] === " " ? "space" : m[4] });
    else if (m[2]) out.push({ key: m[2], modifiers: { control: true } });
    else if (m[3] !== undefined) out.push({ key: "v", modifiers: { control: true }, paste: m[3] });
    else out.push({ key: m[1] === "esc" ? "escape" : m[1] });
  }
  return out;
}
export function devType(v, spec) {
  if (!v) return false;
  for (const e of devKeys(spec)) {
    const cx = { notify: () => v.redraw?.(), stop_propagation: () => {}, read_from_clipboard: () => e.paste ?? null };
    v.key(e, cx);
  }
  v.redraw?.();
  return true;
}

export class TermPeek {
  /** What is typed, kept until it is known to have arrived (task P30.SS2.SH4.T13). */
  get typed() { return (this.typedLines ??= new TypedLines()); }

  init(cx) {
    this.redraw = () => { try { cx.notify(); } catch {} };
    this.p = props() ?? {};
    this.addr = String(this.p.terminal ?? "");
    this.lines = [];
    this.how = null;
    this.err = null;
    this.busy = false;
    this.closed = false;
    this.atEnd = false; // scrolled to the last row once the first screen came in
    try { this.scroll = ScrollHandle.new(); } catch { this.scroll = null; }
    // Task P22.SS2.SH1.T3: the screen comes from the terminal bridge in look-only mode (never resized), found
    // through the herdr API first and hc second (termbridge.js). `path` says which one connected; `failed` why
    // the herdr API did not. Only when neither can connect does the view fall back to reading the screen with
    // `hc read` every second, as before, so it limps along rather than going blank.
    this.path = null;
    this.failed = null;
    this.exited = null;
    this.ws = null;
    this.screen = new Uint8Array(0);
    this.offset = 0;
    this.token = null; // which bridge `offset` counts for
    this.turn = 0;
    this.everUp = false;
    this.fh = null;
    // The keyboard comes here when the peek opens, so typing reaches the terminal without a click first.
    try { cx.spawn(async (cx) => { try { this.fh = cx.focus_handle(); this.fh.focus(); } catch {} try { cx.notify(); } catch {} }); } catch {}
    // Each tick: keys the palette's peek-type queued since the peek opened are typed (a check drives the real window
    // this way), and a typed line not drawn yet is drawn.
    this.typedSeen = lastTyped();
    try {
      this.drawTick = cx.timer.every(250, (cx2) => {
        if (this.closed) { try { this.drawTick?.cancel(); } catch {} return; }
        let q = null;
        try { q = shared(TYPE_KEY)?.list; } catch {}
        for (const it of Array.isArray(q) ? q : []) if (it.n > this.typedSeen) { this.typedSeen = it.n; devType(this, it.keys); }
        this.typed.tick();
        if (this.drawn !== this.typed.rev) { try { cx2.notify(); } catch {} }
      });
    } catch {}
    cx.spawn((cx) => this.live(cx));
    cx.spawn((cx) => this.findTitle(cx));
  }

  head(info = termInfo(this.addr)) {
    return peekHead(this.addr, this.p.name, info, null, this.project ? [this.project] : null);
  }
  // The Task's title is in its project's plan, which this view may not hold yet: read once, after the bridge was asked for.
  // Without the live store the list of projects has no plans, so the one project is read then.
  async findTitle(cx) {
    const missing = () => { const h = this.head(); return !this.closed && h.task !== "" && h.title === ""; };
    try {
      if (missing() && liveListed()) await liveListReady();
      if (missing()) await listAllProjects();
      if (missing()) {
        const dock = this.head().dock;
        const p = crewProjects().find((x) => dock && !x?.loose && String(x?.name).toLowerCase() === dock);
        if (p) this.project = await loadProject(p.slug);
      }
    } catch {}
    if (!this.closed) { try { cx.notify(); } catch {} }
  }

  get draft() { return this.typed.draft; }
  // Typing (task P10.SS1.SH1.T213): INPUT frames over the full bridge. With no bridge it is kept until one is there
  // (TypedLines). false only when the terminal has finished.
  send(text) {
    if (this.exited) return false;
    this.typed.type(text);
    return true;
  }
  // "Send again": over the connection there is, else over a new one.
  again(cx) {
    this.typed.sendAgain();
    if (!this.ws && !this.exited) {
      try { this.limping?.cancel(); } catch {}
      this.limping = null;
      this.path = null;
      cx.spawn((cx) => this.live(cx));
    }
    try { cx.notify(); } catch {}
  }
  paste(text) { const t = pasteText(text); return t === "" ? false : this.send(t); }

  key(e, cx) {
    if (isPasteKey(e)) {
      let clip = null;
      try { clip = cx.read_from_clipboard(); } catch {}
      if (typeof clip === "string") this.paste(clip);
    } else {
      const text = keyText(e);
      if (text === null) return;
      this.send(text);
    }
    try { cx.stop_propagation?.(); } catch {}
    try { cx.notify(); } catch {}
  }

  async live(cx) {
    const sleep = (ms) => new Promise((go) => { try { cx.timer.after(ms, () => go()); } catch { go(); } });
    const turn = ++this.turn; // "Send again" starts a new one; one that still waits for its bridge ends
    const over = () => this.closed || Boolean(this.exited) || turn !== this.turn;
    let misses = 0;
    while (!over()) {
      let ws = null, why = null;
      try {
        // The offset counts one bridge's output; another bridge (another token) is read from its start.
        const c = await connectBridge(this.addr, PEEK_LOOK_ONLY, { sleep, offset: (token) => (token === this.token ? this.offset : 0) });
        if (over()) { try { await c.ws.close(); } catch {} return; }
        ws = this.ws = c.ws;
        if (c.token !== this.token) { this.token = c.token; this.offset = 0; this.screen = new Uint8Array(0); }
        this.path = c.path;
        this.failed = c.failed;
        this.err = null;
        this.everUp = true;
        misses = 0;
        this.typed.connected(ws);
        try { cx.notify(); } catch {}
        await this.pump(cx, ws);
      } catch (e) {
        if (turn !== this.turn) return;
        misses++;
        this.err = why = String(e?.message ?? e);
        // A bridge that connected once and dropped is tried again; one that never connected (twice) is not.
        if (misses >= 2 && !this.everUp && !this.closed) {
          this.bridgeErr = this.err;
          this.typed.giveUp(this.err);
          try { cx.notify(); } catch {}
          return this.limp(cx);
        }
      }
      this.typed.dropped(ws, why);
      this.ws = null;
      if (this.exited) this.typed.giveUp("the terminal finished", "the terminal finished");
      else this.path = null; // no longer live: the chip says connecting
      try { cx.notify(); } catch {}
      if (!over()) await sleep(1000);
    }
  }

  // Reads frames until the socket drops or the terminal finishes.
  async pump(cx, ws) {
    let rest = new Uint8Array(0);
    while (!this.closed) {
      const data = await ws.read();
      const bytes = asBytes(data);
      if (bytes === null) {
        // Say what came, so a build that hands messages over differently shows why the screen stays empty.
        this.err = `a bridge message FleetView cannot read (${typeof data}${data?.constructor?.name ? ` ${data.constructor.name}` : ""})`;
        try { cx.notify(); } catch {}
        continue;
      }
      const got = takeFrames(concatBytes(rest, bytes));
      rest = got.rest;
      for (const f of got.frames) {
        if (f.kind === FRAME_OUTPUT) {
          this.screen = applyOutput(this.screen, f.data);
          this.offset += f.data.length;
          this.lines = screenLines(utf8(this.screen));
          if (!this.atEnd && this.lines.length > 0 && this.scroll) { this.atEnd = true; try { this.scroll.scroll_to_item(this.lines.length - 1); } catch {} }
        } else if (f.kind === FRAME_HELLO) {
          try { const h = JSON.parse(utf8(f.data)); if (Number.isInteger(h?.offset)) this.offset = h.offset; this.typed.hello(h); } catch {}
        } else if (f.kind === FRAME_SENT) {
          try { this.typed.answer(JSON.parse(utf8(f.data))); } catch {}
        } else if (f.kind === FRAME_EXIT) {
          try { this.exited = JSON.parse(utf8(f.data)) ?? {}; } catch { this.exited = {}; }
        }
      }
      try { cx.notify(); } catch {}
      if (this.exited) { try { await ws.close(); } catch {} return; }
    }
  }

  // Neither path connected: the screen as `hc read` gives it, every second (the view before the bridge).
  limp(cx) {
    this.path = PATH_READ;
    this.read(cx);
    const task = this.limping = cx.timer.every(POLL_MS, (cx) => {
      if (this.closed || this.limping !== task) { try { task.cancel(); } catch {} return; }
      this.read(cx);
    });
  }

  read(cx) {
    if (this.busy || !this.addr) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["read", "--json", this.addr]);
        if (r.code === 0) {
          const j = JSON.parse(r.stdout || "{}");
          this.lines = screenLines(j.text);
          this.how = j.how ?? null;
          this.err = null;
          if (!this.atEnd && this.lines.length > 0 && this.scroll) { this.atEnd = true; try { this.scroll.scroll_to_item(this.lines.length - 1); } catch {} }
        } else this.err = (r.stderr || r.stdout || `hc read exited ${r.code}`).trim().split("\n")[0];
      } catch (e) { this.err = String(e?.message ?? e); }
      this.busy = false;
      try { cx.notify(); } catch {}
    });
  }

  // The overlay went, however it was closed (main.js calls this): stop reading and drop the socket.
  gone() {
    if (this.closed) return;
    this.closed = true;
    if (!this.exited) closedUnsent(this.typed, shortAgentName(this.p.name ?? this.addr));
    try { this.ws?.close(); } catch {}
    try { this.scroll?.release(); } catch {}
  }

  close() {
    this.gone();
    try { closeOverlay(this.p.overlay); } catch {}
  }

  render(_cx) {
    const t = theme();
    const info = termInfo(this.addr);
    const head = this.head(info);
    const state = info?.status ?? info?.state ?? (info ? "" : "not listed");
    const btn = (id, label, icon, fn) => h_flex().id(id).flex_none().gap(4).items_center().px(8).h(T.h.btnSm).rounded(T.r.ctrl)
      .cursor_pointer().text_size(T.text.sm).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => fn())
      .when(Boolean(icon), (el) => el.child(iconEl(icon, t.muted, 13))).child(label);
    const shown = this.exited ? this.lines : typedRows(this.lines, this.typed.shown(), Boolean(this.fh?.is_focused?.() ?? true));
    this.drawn = this.typed.rev;
    const bar = typedBar(t, "fv-tp-typed", this.typed, { ended: Boolean(this.exited), onAgain: (cx) => this.again(cx), onClear: (cx) => { this.typed.clear(); try { cx.notify(); } catch {} } });
    const rows = shown.map((l, i) => h_flex().id(`fv-tp-r${i}`).flex_none().h(17).whitespace_nowrap()
      .children(l === "" ? [div().child(" ")] : rowRuns(l).map((r) => r.icon ? div().font_family(ICON_FONT).child(r.text) : div().child(r.text))));
    return v_flex().id("fv-termpeek").size_full().bg(t.background).text_color(t.foreground)
      .when(Boolean(this.fh), (el) => el.track_focus(this.fh))
      .key_context("FvTermPeek")
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down("left", () => { try { this.fh?.focus(); } catch {} })
      .child(h_flex().flex_none().px(12).h(44).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().id("fv-tp-name").flex_none().text_size(T.text.xl).font_semibold().child(head.short))
        .when(head.title !== "", (el) => el.child(div().id("fv-tp-title").min_w(0).truncate().text_size(T.text.base).child(head.title)))
        .child(machineChip(t, String(this.addr).includes("/") ? String(this.addr).split("/")[0] : null))
        .child(tagChips(t, agentTags(null, { address: this.addr, app: info?.agent })))
        .child(div().text_size(T.text.sm).text_color(t.dim).child(String(state)))
        .child(div().flex_1())
        .child(pathChip(t, this.path, this.exited))
        .child(btn("fv-tp-close", "Close", "x", () => this.close())))
      .child(div().flex_none().px(12).py(4).text_size(T.text.xs).text_color(t.dim)
        .child(liveNote(this, info)))
      .when(Boolean(bar), (el) => el.child(bar))
      .child(v_flex().id("fv-tp-screen").flex_1().min_h(0).overflow_x_scroll().overflow_y_scroll().px(12).py(8)
        .font_family("JetBrains Mono").text_size(13)
        .when(Boolean(this.scroll), (el) => el.track_scroll(this.scroll))
        .children(rows));
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./termpeek.js";
import { registerMod } from "./modreg.js";
registerMod("termpeek", SELF_MOD);
