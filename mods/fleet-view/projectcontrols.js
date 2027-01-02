// The controls of a project's card (De-register, Pause or Resume). projectsview.js calls this for each card it makes.
// It runs in a draw: only memory lookups here, no read. A click on a control never opens the project
// (cx.stop_propagation on the press and on the click, as the card's "Open Decisions").
import { h_flex } from "gpui-base";
import { div } from "gpui-kit";
import { T } from "./tokens.js";
import { BAD, cachedSpacedock, demo, holdStatus, hp, livePollNow, say, toast, withHeldAttach } from "./lib.js";
import { openForm } from "./form.js";

/** The dialog De-register opens, declared under this name in projectderegform.js. */
export const DEREG_FORM = "project-deregister";
const NOT_YET = "De-register is not in this build of the window yet";

// Slugs whose Pause or Resume is on its way: a second click then does nothing.
const BUSY = (globalThis.__fvCardControls ??= new Set());

// The project's entry as the window last listed it, a Pause or Resume just made laid over it; null until it is listed.
function entryOf(slug) {
  const sd = cachedSpacedock(slug);
  return sd ? withHeldAttach([sd])[0] : null;
}

// What the project menu's Pause and Resume do (actions.js): write the status, show it at once, tell the agents.
async function setPaused(slug, name, pause, cx) {
  const done = pause ? `Paused ${name}` : `Resumed ${name}`;
  if (demo()) { toast(done, "Demo mode: nothing was changed.", "info"); return; }
  const status = pause ? "paused" : "active";
  const r = await hp(["project", "set"], { p: slug, status });
  if (!r.ok) { toast(pause ? `Could not pause ${name}` : `Could not resume ${name}`, r.err || "The engine gave no reason.", "error"); return; }
  holdStatus(slug, status); livePollNow(); cx.notify();
  const s = await say(slug, "all", pause ? "Project paused by the human. Finish your current step and wait for the project to resume." : "Project resumed. Continue your tasks.");
  toast(done, s.ok ? "" : `The agents were not told: ${s.err}`, s.ok ? "success" : "info");
}

const stop = (_e, cx) => cx.stop_propagation();

/** The card's row of controls, or null. `r` is the card's row (projectsmodel.js projectSummary). */
export function projectControls(_ws, t, r, _cx) {
  const slug = r.slug;
  if (!slug) return null;
  const id = `mp-pj-ctl-${String(r.key).replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const entry = entryOf(slug);
  const paused = entry?.status === "paused";
  // Pause or Resume only once the project's entry says which it is; one being made or de-registered has neither.
  const canSwitch = Boolean(entry) && (paused || !entry.status || entry.status === "active");

  const toggle = (e, cx) => {
    stop(e, cx);
    if (BUSY.has(slug)) return;
    BUSY.add(slug);
    cx.spawn(async (cx) => {
      try { await setPaused(slug, r.name, !paused, cx); }
      finally { BUSY.delete(slug); cx.notify(); }
    });
  };

  // With no dialog declared an opened one would be an empty box: the control is greyed and its tip says so.
  const ready = Boolean(globalThis.__fvForms?.has(DEREG_FORM));
  const open = (e, cx) => { stop(e, cx); openForm("project-deregister", { project: slug }); };

  // Plain elements, not lib.js button(): every call on a card's element is time in the draw, which builds every card
  // (test/p30-sh2-t5-draw-time.test.ts). The text size is set once on the row, which also keeps a press off the card.
  const plain = (key, label) => div().id(`${id}-${key}`).px(T.sp.md).py(T.sp.xxs).rounded(T.r.chip).bg(t.raised).child(label);
  const dereg = ready
    ? plain("dereg", "De-register").text_color(BAD).cursor_pointer().on_click(open)
    // Greyed, but its click still ends here and does not open the project.
    : plain("dereg", "De-register").text_color(t.dim).on_click(stop).tooltip(NOT_YET);
  const parts = [];
  if (paused) parts.push(div().flex_1().text_color("#9aa3ad").child("Paused"));
  if (canSwitch) parts.push(plain("pause", paused ? "Resume" : "Pause").cursor_pointer().on_click(toggle));
  parts.push(dereg);

  return h_flex().justify_end().gap(T.sp.md).text_size(T.text.xs).on_mouse_down("left", stop).children(parts);
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectcontrols.js";
import { registerMod } from "./modreg.js";
registerMod("projectcontrols", SELF_MOD);
