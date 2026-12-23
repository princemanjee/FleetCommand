// fleet-view: what Herdr loads for every block, dialog and notification of the mod. The views are in views.js.
//
// Task P30.SS1.SH1.T13: Herdr loads this file again (main.js?v=N) for each notification ("toast": "fleet-view" in the layout)
// and each new block. When N had moved on, that brought a second copy of every module, and each view of the first copy
// said "Updating…" for good. So this file imports no module of the mod but the two small ones below: a window that has this
// build's views gets those; only another build (an install, buildid.js) or a source checkout ("dev") loads views.js.
import { BUILD_ID } from "./buildid.js";
import { viewsOf } from "./modreg.js";

const views = await viewsOf(BUILD_ID, () => import("./views.js"));

export default views.default;
