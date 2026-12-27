// A terminal pane's header (role "pane-head"; the layouts name it as the pane frame's header content). Task
// P30.SS2.SH4.T5, message 6: Herdr's own header named a terminal by its program's path ("C:\Program Files\…") when the
// program set no title. This one names the agent: the First Mate, an agent's short id, a loose agent's name; then the
// pane's own name, the title the program set, and the program's name, never its whole path. The rest is as Herdr's:
// the folder, the status, and on hover the split, zoom and close buttons. Props from the app: { pane, terminal }.
import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home } from "herdr";
import { fleetTerminals, terminalAgent, shortAgentName, FIRST_MATE_ROLE, seen, seenParts } from "./lib.js";

/** The last part of a path, without ".exe": what a program is called. */
export const programName = (path) => String(path ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop().replace(/\.exe$/i, "");
/** Whether a title is a path to a program or folder, not words a program chose. */
export const isPath = (s) => /^([A-Za-z]:[\\/]|[\\/]|~[\\/])/.test(String(s ?? "").trim());

/**
 * The name a pane's header shows. `p`: the pane as `panes()` gives it ({ terminal, name, title, program }); `terms`:
 * fleetctl's agent terminals; `nameOf(t)`: the agent's name of one of them.
 */
export function paneTitle(p, terms = [], nameOf = (t) => t?.name ?? "") {
  const t = (terms ?? []).find((x) => x && p?.terminal != null && String(x.address) === String(p.terminal));
  if (t?.role === FIRST_MATE_ROLE) return "First Mate";
  const agent = t ? String(nameOf(t) ?? "").trim() : "";
  if (agent) return shortAgentName(agent);
  if (p?.name) return String(p.name);
  if ((p?.program?.agent || p?.program?.shell) && p.program.name) return String(p.program.name);
  const title = String(p?.title ?? "").trim();
  if (title && !isPath(title)) return title;
  return p?.program?.name || (title ? programName(title) : "") || "terminal";
}

function folder(cwd) {
  if (!cwd) return "";
  let h = "";
  try { h = home(); } catch {}
  return h && cwd === h ? "~" : h && (cwd.startsWith(`${h}/`) || cwd.startsWith(`${h}\\`)) ? `~${cwd.slice(h.length)}` : cwd;
}

export class PaneHead {
  init() { this.hovered = false; }

  button(t, id, icon, command, args) {
    return div().id(id).p(3).rounded(4).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); run(command, args); })
      .child(svg(`mods/pane/${icon}.svg`).size(14));
  }

  render(cx) {
    const t = theme();
    let p = null;
    try { p = (panes() ?? []).find((x) => x.pane === props()?.pane) ?? null; } catch {}
    if (!p) return div();    let terms = [];
    try { terms = fleetTerminals() ?? []; } catch {}
    const name = paneTitle(p, terms, (x) => { try { return terminalAgent(x)?.name ?? x.name; } catch { return x.name; } });
    seen("panes", { ...(seenParts().panes ?? {}), [String(p.terminal ?? p.pane)]: name });
    const prog = p.program;
    const pic = prog?.icon ? (prog.tint ? svg(prog.icon).size(14).flex_none().text_color(t.dim) : image(prog.icon).w(14).h(14).flex_none()) : null;
    const st = p.status, pane = p.pane;
    return h_flex().id(`mp-pane-head-${pane}`).size_full().px(10).gap(8).items_center().bg(t.background).border_b(1).border_color(t.border).text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(folder(p.cwd)))
      .when(st === "working", (el) => el.child(div().flex_none().text_size(10.5).text_color(t.working ?? t.accent).child("working")))
      .when(st === "blocked", (el) => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(`${t.blocked ?? t.accent}26`).text_size(10.5).font_semibold().text_color(t.blocked ?? t.accent).child("Needs you")))
      .when(st === "done", (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done ?? t.accent)))
      .when(this.hovered, (el) => el
        .child(this.button(t, `mp-ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `mp-ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `mp-ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `mp-ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}

import * as SELF_MOD from "./panehead.js";
import { registerMod } from "./modreg.js";
registerMod("panehead", SELF_MOD);
