// The line of a running workflow on a project's card (its name, step n of m, since when). projectsview.js calls this for
// each card it makes; nothing is drawn here yet. It runs in a draw: a read is spawned with `cx`, never made here.
/** The card's run line, or null. `r` is the card's row (projectsmodel.js projectSummary). */
export function projectRunLine(_ws, _t, _r, _cx) { return null; }
