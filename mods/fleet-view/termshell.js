// The Task panel's Terminal tab: a live shell in the Task's Berth (overlay role "termshell", props { task, name }),
// task P22.SS2.SH1.T2. The shell is a kept herdr-core terminal (`fleetctl term open <task> --shell`, label
// fleet.role=shell) and this view reaches it over the terminal bridge (bridgeclient.js), so it keeps running when
// FleetView closes: reopening finds the same shell by its labels and the bridge replays the output it holds.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { theme, props, closeOverlay, terminals, openOverlay } from "herdr";
import { iconEl, rememberFocus, hp } from "./lib.js";
import { BridgeView, ensureBridge } from "./bridgeclient.js";
import { screenLines, rowRuns, ICON_FONT, pathChip } from "./termpeek.js";
import { PATH_HC } from "./termbridge.js";

// The status line: live (and how it was reached, with the herdr API's failure when it fell back), reconnecting
// or ended (task P22.SS2.SH1.T3).
export function shellStatus(v) {
  if (v.exit) return `The shell ended${v.exit.code == null ? "" : ` (code ${v.exit.code})`}`;
  if (!v.live) return "Reconnecting…";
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

const ARROWS = { up: "\u001b[A", down: "\u001b[B", right: "\u001b[C", left: "\u001b[D", home: "\u001b[H", end: "\u001b[F" };
// What a key press types into the shell, or null when it types nothing.
export function keyText(e) {
  const k = String(e?.key ?? ""), m = e?.modifiers ?? {};
  if (m.platform) return null;
  if (m.control && /^[a-z]$/.test(k)) return String.fromCharCode(k.charCodeAt(0) - 96);
  if (k === "enter") return "\r";
  if (k === "backspace") return "\u007f";
  if (k === "tab") return m.shift ? "\u001b[Z" : "\t";
  if (k === "escape") return "\u001b";
  if (k === "space") return " ";
  if (k === "delete") return "\u001b[3~";
  if (ARROWS[k]) return ARROWS[k];
  const ch = e?.key_char ?? (k.length === 1 ? (m.shift ? k.toUpperCase() : k) : null);
  return ch && !m.alt ? String(ch) : null;
}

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
    try { cx.spawn(async (cx) => { try { this.fh = cx.focus_handle(); this.fh.focus(); } catch {} cx.notify(); }); } catch {}
    this.start(cx);
  }

  start(cx) {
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
        this.addr = sh.address;
        const info = await ensureBridge(this.addr, { lookOnly: false });
        if (this.closed) return;
        this.view = new BridgeView(info, {
          lookOnly: false,
          onChange: () => {
            const v = this.view;
            this.lines = screenLines(v.text);
            this.status = shellStatus(v);
            this.err = v.exit ? null : v.err;
            if (this.scroll && this.lines.length > 0) { try { this.scroll.scroll_to_item(this.lines.length - 1); } catch {} }
            try { cx.notify(); } catch {}
          },
        });
        await this.view.run();
      } catch (e) { this.err = String(e?.message ?? e); this.status = "Could not open the shell"; }
      try { cx.notify(); } catch {}
    });
  }

  key(e, cx) {
    const text = keyText(e);
    if (text === null || !this.view) return;
    this.view.send(text);
    try { cx.stop_propagation?.(); } catch {}
  }

  // The overlay went (Close, Esc, an outside click): main.js calls this. The shell itself stays; only this view
  // and its socket go.
  gone() {
    if (this.closed) return;
    this.closed = true;
    try { this.view?.close(); } catch {}
    try { this.scroll?.release(); } catch {}
  }

  close() {
    this.gone();
    try { closeOverlay(this.p.overlay); } catch {}
  }

  render(_cx) {
    const t = theme();
    const rows = this.lines.map((l, i) => h_flex().id(`fv-ts-r${i}`).flex_none().h(17).whitespace_nowrap()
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
        .when(Boolean(this.view?.path), (el) => el.child(pathChip(t, this.view.path, Boolean(this.view.exit))))
        .child(h_flex().id("fv-ts-close").flex_none().gap(4).items_center().px(8).h(T.h.btnSm).rounded(T.r.ctrl)
          .cursor_pointer().text_size(T.text.sm).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => this.close())
          .child(iconEl("x", t.muted, 13)).child("Close")))
      .child(div().flex_none().px(12).py(4).text_size(T.text.xs).text_color(t.dim).truncate()
        .child(this.err ? `${this.status}: ${this.err}` : this.status))
      .child(v_flex().id("fv-ts-screen").flex_1().min_h(0).overflow_x_scroll().overflow_y_scroll().px(12).py(8)
        .font_family("JetBrains Mono").text_size(13)
        .when(Boolean(this.scroll), (el) => el.track_scroll(this.scroll))
        .children(rows));
  }
}
