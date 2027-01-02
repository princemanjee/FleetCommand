// The controls of a project's card (De-register, Pause or Resume). projectsview.js calls this for each card it makes;
// nothing is drawn here yet. It runs in a draw: no read and no working out here. A click must not open the project
// (cx.stop_propagation, as the card's "Open Decisions").
/** The card's row of controls, or null. `r` is the card's row (projectsmodel.js projectSummary). */
export function projectControls(_ws, _t, _r, _cx) { return null; }
