// P34.SS7.SH1.T1: the Projects page's bar (New project, Register a project) and its words with no project. The buttons
// are found in what the bar draws and pressed; the forms open through the real form.js.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import {
  keepModState,
  openOverlayCalls,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) => new URL(`../mods/fleet-view/${f}`, import.meta.url);
const bar: Any = await import(mod("projectbar.js").href);
const form: Any = await import(mod("form.js").href);

const theme: Any = new Proxy({}, { get: () => "#000000ff" });
const restore = keepModState();

const ops = (el: Any): [string, Any[]][] => el?.__ops ?? [];
const arg = (el: Any, name: string) =>
  ops(el).find(([n]) => n === name)?.[1]?.[0];
const all = (el: Any): Any[] => [
  el,
  ...ops(el)
    .flatMap(([n, a]) =>
      n === "child" ? [a[0]] : n === "children" ? a[0] : [],
    )
    .flatMap(all),
];
const byId = (id: string) =>
  all(bar.projectBar(null, theme, {})).find((e) => arg(e, "id") === id);
const words = (id: string) =>
  all(byId(id)).flatMap((e) =>
    ops(e)
      .filter(([n, a]) => n === "child" && typeof a[0] === "string")
      .map(([, a]) => a[0]),
  );

/** Presses a button and gives the kind of each dialog it opened. */
async function press(id: string) {
  const before = openOverlayCalls.length;
  await arg(byId(id), "on_click")({ stop_propagation() {} }, {});
  await new Promise((done) => setTimeout(done, 0));
  return openOverlayCalls
    .slice(before)
    .map((c) => (c.props as { kind?: string }).kind);
}

const declare = (kind: string) =>
  form.declareForm(kind, {
    spec: () => ({ title: kind, submit: "Go", fields: [] }),
  });

beforeAll(() => setRecordElements(true));
afterAll(() => {
  setRecordElements(false);
  globalThis.__fvForms?.delete("project-new");
  globalThis.__fvForms?.delete("project-register");
  restore();
});

declare global {
  var __fvForms: Map<string, unknown> | undefined;
}

describe("the Projects page's bar", () => {
  it("holds New project and Register a project", () => {
    expect(words("mp-pj-new")).toEqual(["New project"]);
    expect(words("mp-pj-register")).toEqual(["Register a project"]);
  });

  it("before the forms are built, Register opens today's form and New project opens none", async () => {
    expect(await press("mp-pj-register")).toEqual(["project-new"]);
    expect(await press("mp-pj-new")).toEqual([]);
  });

  it("with only the New project form built, Register does not open it", async () => {
    declare("project-new");
    expect(await press("mp-pj-new")).toEqual(["project-new"]);
    expect(await press("mp-pj-register")).toEqual([]);
  });

  it("with both built, each button opens its own", async () => {
    declare("project-register");
    expect(await press("mp-pj-new")).toEqual(["project-new"]);
    expect(await press("mp-pj-register")).toEqual(["project-register"]);
  });
});

describe("the page with no project", () => {
  it("names the two buttons and not Commission", () => {
    // The page's own words, read from the page.
    const own = readFileSync(mod("projectsview.js"), "utf8").match(
      /emptyProjectsText\("([^"]+)"\)/,
    )?.[1];
    expect(own).toBeDefined();
    const said = bar.emptyProjectsText(own);
    expect(said).not.toContain("Commission");
    expect(said).toContain("New project");
    expect(said).toContain("Register a project");
  });
});
