// The Task panel's Terminal tab: a live shell in the Task's Berth (overlay role "termshell", props { task, name }),
// task P22.SS2.SH1.T2. The shell is a kept herdr-core terminal (`fleetctl term open <task> --shell`, label
// fleet.role=shell) and this view reaches it over the terminal bridge (bridgeclient.js), so it keeps running when
// FleetView closes: reopening finds the same shell by its labels and the bridge replays the output it holds.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { theme, props, closeOverlay, terminals, openOverlay } from "herdr";
import { iconEl, rememberFocus, hp } from "./lib.js";
import { BridgeView, TypedLines, ensureBridge, keyText, pasteText, isPasteKey, typedRows, connectingNote } from "./bridgeclient.js";
import { screenLines, rowRuns, ICON_FONT, pathChip, typedBar, closedUnsent } from "./termpeek.js";
import { PATH_HC } from "./termbridge.js";

// The status line: live (and how it was reached, with the herdr API's failure when it fell back), reconnecting
// or ended (task P22.SS2.SH1.T3).
export function shellStatus(v) {
  if (v.exit) return `The shell ended${v.exit.code == null ? "" : ` (code ${v.exit.code})`}`;
  if (!v.live) return v.typed ? connectingNote(v.typed) : "Connecting…";
  const why = v.path === PATH_HC ? ` herdr API failed (${v.failed ?? "no reason given"}); connected through hc instead.` : "";
  return `Live.${why} Closing this window leaves the shell running.`;
}

const MOD = "fleet-view";

export function openTermShell(task, name) {
  rememberFocus();
  return openOverlay({ mod: MOD, props: { role: "termshell", task: String(task), name: name ?? null }, kind: "dialog", width: 0.86, height: 0.86 });
}

// The Task's live shell terminal, if one is still there.
export function shellOf(task, list) {
  const all = list ?? (() => { try { return terminals(); } catch { return []; } })();
  return all.find((x) => x?.labels?.["fleet.role"] === "shell" && String(x?.labels?.["fleet.task"]) === String(task) && (x.state ?? "live") === "live") ?? null;
}

export { keyText }; // the key map lives in bridgeclient.js, shared with the peek (task P10.SS1.SH1.T213)

export class TermShell {
  init(cx) {
    this.p = props() ?? {};
    this.task = String(this.p.task ?? "");
    this.addr = null;
    this.lines = [];
    this.err = null;
    this.status = "Finding the shell…";
    this.closed = false;
    this.fh = null;
    try { this.scroll = ScrollHandle.new(); } catch { this.scroll = null; }
    this.view = null;
    // What is typed, from the first key on: before the shell is found too (task P30.SS2.SH4.T13).
    this.typed = new TypedLines();
    try {
      this.drawTick = cx.timer.every(250, (cx2) => {
        if (this.closed) { try { this.drawTick?.cancel(); } catch {} return; }
        this.typed.tick();
        if (this.view && !this.view.live) this.status = shellStatus(this.view);
        if (this.drawn !== this.typed.rev) { try { cx2.notify(); } catch {} }
      });
    } catch {}
    try { cx.spawn(async (cx) => { try { this.fh = cx.focus_handle(); this.fh.focus(); } catch {} cx.notify(); }); } catch {}
    this.start(cx);
  }

  start(cx) {
    this.starting = true;
    cx.spawn(async (cx) => {
      try {
        let sh = shellOf(this.task);
        if (!sh) {
          this.status = "Opening a shell in the Berth…";
          try { cx.notify(); } catch {}
          const r = await hp(["term", "open", this.task, "--shell"], { json: true });
          const addr = r?.json?.terminal;
          if (!addr) throw new Error(r?.err || "fleetctl term open gave no terminal");
          sh = { address: addr };
        }
        this.starting = false;
        this.addr = sh.address;
        const info = await ensureBridge(this.addr, { lookOnly: false });
        if (this.closed) return;
        this.view = new BridgeView(info, {
          lookOnly: false,
          typed: this.typed,
          onChange: () => {
            const v = this.view;
            this.lines = screenLines(v.text);
            this.status = shellStatus(v);
            this.err = v.live && !v.exit ? v.err : null; // with no connection the status says it plainly; the rest is in the log
            if (this.scroll && this.lines.length > 0) { try { this.scroll.scroll_to_item(this.lines.length - 1); } catch {} }
            try { cx.notify(); } catch {}
          },
        });
        await this.view.run();
      } catch (e) { this.err = String(e?.message ?? e); this.status = "Could not open the shell"; this.starting = false; this.typed.giveUp("the shell could not be opened", "the shell could not be opened"); }
      try { cx.notify(); } catch {}
    });
  }

  key(e, cx) {
    if (this.view?.exit) return;
    if (isPasteKey(e)) {
      let clip = null;
      try { clip = cx.read_from_clipboard(); } catch {}
      if (typeof clip === "string") this.typed.type(pasteText(clip));
    } else {
      const text = keyText(e);
      if (text === null) return;
      this.typed.type(text);
    }
    try { cx.stop_propagation?.(); } catch {}
    try { cx.notify(); } catch {}
  }

  // "Send again": over the connection there is, else over a new one; with no shell found yet, that is tried again.
  again(cx) {
    if (this.view) this.view.again();
    else if (this.starting) this.typed.sendAgain(); // one search at a time, or two shells would open
    else { this.typed.sendAgain(); this.err = null; this.status = "Finding the shell…"; this.start(cx); }
    try { cx.notify(); } catch {}
  }

  // The overlay went (Close, Esc, an outside click): main.js calls this. The shell itself stays; only this view
  // and its socket go.
  gone() {
    if (this.closed) return;
    this.closed = true;
    if (!this.view?.exit) closedUnsent(this.typed, this.p.name ?? `the shell of task ${this.task}`);
    try { this.view?.close(); } catch {}
    try { this.scroll?.release(); } catch {}
  }

  close() {
    this.gone();
    try { closeOverlay(this.p.overlay); } catch {}
  }

  render(_cx) {
    const t = theme();
    const ended = Boolean(this.view?.exit);
    const shown = ended ? this.lines : typedRows(this.lines, this.typed.shown(), Boolean(this.fh?.is_focused?.() ?? true));
    this.drawn = this.typed.rev;
    const bar = typedBar(t, "fv-ts-typed", this.typed, { ended, onAgain: (cx) => this.again(cx), onClear: (cx) => { this.typed.clear(); try { cx.notify(); } catch {} } });
    const rows = shown.map((l, i) => h_flex().id(`fv-ts-r${i}`).flex_none().h(17).whitespace_nowrap()
      .children(l === "" ? [div().child(" ")] : rowRuns(l).map((r) => r.icon ? div().font_family(ICON_FONT).child(r.text) : div().child(r.text))));
    return v_flex().id("fv-termshell").size_full().bg(t.background).text_color(t.foreground)
      .when(Boolean(this.fh), (el) => el.track_focus(this.fh))
      .key_context("FvTermShell")
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down("left", () => { try { this.fh?.focus(); } catch {} })
      .child(h_flex().flex_none().px(12).h(38).gap(8).items_center().border_b_1().border_color(t.border)
        .child(iconEl("terminal", t.muted, 14))
        .child(div().text_size(T.text.base).font_semibold().child(this.p.name ?? `Shell · task ${this.task}`))
        .child(div().flex_1())
        .when(Boolean(this.view?.path) || this.typed.down, (el) => el.child(pathChip(t, this.view?.live ? this.view.path : null, ended, this.typed.down)))
        .child(h_flex().id("fv-ts-close").flex_none().gap(4).items_center().px(8).h(T.h.btnSm).rounded(T.r.ctrl)
          .cursor_pointer().text_size(T.text.sm).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => this.close())
          .child(iconEl("x", t.muted, 13)).child("Close")))
      .child(div().flex_none().px(12).py(4).text_size(T.text.xs).text_color(t.dim).truncate()
        .child(this.err ? `${this.status}: ${this.err}` : this.status))
      .when(Boolean(bar), (el) => el.child(bar))
      .child(v_flex().id("fv-ts-screen").flex_1().min_h(0).overflow_x_scroll().overflow_y_scroll().px(12).py(8)
        .font_family("JetBrains Mono").text_size(13)
        .when(Boolean(this.scroll), (el) => el.track_scroll(this.scroll))
        .children(rows));
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./termshell.js";
import { registerMod } from "./modreg.js";
registerMod("termshell", SELF_MOD);
