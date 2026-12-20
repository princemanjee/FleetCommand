// Look-only view of another machine's terminal (overlay role "termpeek", props { terminal, name }).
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
// P22.SS2.SH1.T2: the one-second `hc read` polling is retired. The peek connects to the terminal bridge
// (bridgeclient.js, `fleetctl term serve --look-only`), which pushes the output; look-only means the view sends
// no input and no resize, so the no-resize rule above still holds.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { theme, props, closeOverlay, terminals, openOverlay } from "herdr";
import { iconEl, rememberFocus, machineChip, agentTags, tagChips } from "./lib.js";
import { BridgeView, ensureBridge } from "./bridgeclient.js";

const MOD = "fleet-view";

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

// The line under the title: where it runs, its size and why it is look-only.
export function peekNote(addr, info) {
  const mach = String(addr).includes("/") ? String(addr).split("/")[0] : "this machine";
  const size = info?.cols && info?.rows ? ` at its own size, ${info.cols}×${info.rows}` : "";
  return `On ${mach}${size}. Look only: it is not resized, so it reads the same here as in ${mach}'s window.`;
}

export function openTermPeek(addr, name) {
  rememberFocus();
  return openOverlay({ mod: MOD, props: { role: "termpeek", terminal: addr, name: name ?? null }, kind: "dialog", width: 0.86, height: 0.86 });
}

export class TermPeek {
  init(cx) {
    this.p = props() ?? {};
    this.addr = String(this.p.terminal ?? "");
    this.lines = [];
    this.how = null;
    this.err = null;
    this.busy = false;
    this.closed = false;
    this.atEnd = false; // scrolled to the last row once the first screen came in
    try { this.scroll = ScrollHandle.new(); } catch { this.scroll = null; }
    this.view = null;
    this.start(cx);
  }

  // Look-only over the bridge: no polling, no resize, nothing typed. The bridge pushes output as it comes.
  start(cx) {
    if (!this.addr) return;
    cx.spawn(async (cx) => {
      try {
        const info = await ensureBridge(this.addr, { lookOnly: true });
        if (this.closed) return;
        this.view = new BridgeView(info, {
          lookOnly: true,
          onChange: () => {
            const v = this.view;
            this.lines = screenLines(v.text);
            this.how = "bridge";
            this.err = v.exit ? `Terminal exited${v.exit.code == null ? "" : ` with code ${v.exit.code}`}` : v.err;
            if (!this.atEnd && this.lines.length > 0 && this.scroll) { this.atEnd = true; try { this.scroll.scroll_to_item(this.lines.length - 1); } catch {} }
            try { cx.notify(); } catch {}
          },
        });
        await this.view.run();
      } catch (e) { this.err = String(e?.message ?? e); }
      try { cx.notify(); } catch {}
    });
  }

  close() {
    this.closed = true;
    try { this.view?.close(); } catch {}
    try { this.scroll?.release(); } catch {}
    try { closeOverlay(this.p.overlay); } catch {}
  }

  render(_cx) {
    const t = theme();
    const info = termInfo(this.addr);
    const name = this.p.name ?? info?.name ?? this.addr;
    const state = info?.status ?? info?.state ?? (info ? "" : "not listed");
    const btn = (id, label, icon, fn) => h_flex().id(id).flex_none().gap(4).items_center().px(8).h(T.h.btnSm).rounded(T.r.ctrl)
      .cursor_pointer().text_size(T.text.sm).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => fn())
      .when(Boolean(icon), (el) => el.child(iconEl(icon, t.muted, 13))).child(label);
    const rows = this.lines.map((l, i) => h_flex().id(`fv-tp-r${i}`).flex_none().h(17).whitespace_nowrap()
      .children(l === "" ? [div().child(" ")] : rowRuns(l).map((r) => r.icon ? div().font_family(ICON_FONT).child(r.text) : div().child(r.text))));
    return v_flex().id("fv-termpeek").size_full().bg(t.background).text_color(t.foreground)
      .child(h_flex().flex_none().px(12).h(38).gap(8).items_center().border_b_1().border_color(t.border)
        .child(div().text_size(T.text.base).font_semibold().child(String(name)))
        .child(machineChip(t, String(this.addr).includes("/") ? String(this.addr).split("/")[0] : null))
        .child(tagChips(t, agentTags(null, { address: this.addr, app: info?.agent })))
        .child(div().text_size(T.text.sm).text_color(t.dim).child(String(state)))
        .child(div().flex_1())
        .child(btn("fv-tp-close", "Close", "x", () => this.close())))
      .child(div().flex_none().px(12).py(4).text_size(T.text.xs).text_color(t.dim).truncate()
        .child(this.err ? `Cannot read ${this.addr}: ${this.err}` : peekNote(this.addr, info)))
      .child(v_flex().id("fv-tp-screen").flex_1().min_h(0).overflow_x_scroll().overflow_y_scroll().px(12).py(8)
        .font_family("JetBrains Mono").text_size(13)
        .when(Boolean(this.scroll), (el) => el.track_scroll(this.scroll))
        .children(rows));
  }
}
