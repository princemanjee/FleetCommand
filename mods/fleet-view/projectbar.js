// The bar at the top of the Projects page (New project, Register a project), and the page's words when there is no
// project. projectsview.js calls both.
import { h_flex } from "gpui-base";
import { T } from "./tokens.js";
import { button, toast } from "./lib.js";
import { modOf } from "./modreg.js";

// The New project form is declared as "project-new", which takes the place of today's two-field form of that name; the
// Register form as "project-register". Until a form is declared, Register opens today's two-field form (it registers a
// repository), and New project says it is not built yet.
const NEW = "project-new";
const REGISTER = "project-register";

function openProjectForm(which) {
  return modOf("form", () => import("./form.js")).then((form) => {
    const declared = (kind) => Boolean(globalThis.__fvForms?.has(kind));
    if (declared(which)) return form.openForm(which, {});
    if (which === REGISTER && !declared(NEW)) return form.openForm(NEW, {});
    toast("Not built yet", `The ${which === NEW ? "New project" : "Register a project"} form is not built yet.`, "info");
  });
}

/** The bar: New project and Register a project. It runs in a draw: no read and no working out here. */
export function projectBar(_ws, t, _cx) {
  return h_flex().id("mp-pj-bar").gap(T.sp.sm).flex_wrap()
    .child(button(t, "mp-pj-new", "New project", () => openProjectForm(NEW), { primary: true, iconName: "plus" }))
    .child(button(t, "mp-pj-register", "Register a project", () => openProjectForm(REGISTER)));
}

/** What the page says with no project registered; `text` is the page's own words, whose "Commission" sentence is replaced. */
export function emptyProjectsText(text) {
  return text.replace(/Commission one[^.]*\./, "Use New project or Register a project above.");
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectbar.js";
import { registerMod } from "./modreg.js";
registerMod("projectbar", SELF_MOD);
