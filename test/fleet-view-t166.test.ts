// Plan task 166: faults found in the owner's window (PC), with a pause / resume notice up.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { joinPath, type Platform } from "../src/paths.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");

describe("Machines overview (t166)", () => {
  it("keeps its search field on the view, not on globalThis where an upgrade leaves it released", () => {
    const vm = src("vmview.js");
    expect(vm).not.toContain("MS.input");
    expect(vm).toContain("owner.msSearch = st");
    expect(vm).toContain("Input.new(ws.msSearch)");
    expect(src("workspace.js")).toContain("msInput(this)");
  });
});

describe("Machine page Access (t166)", () => {
  it("a spacedock lives on its fleet's machine; one elsewhere is left out without an engine attach", () => {
    const vm = src("vmview.js");
    expect(vm).toMatch(
      /fixed: "lives here", why: `\$\{p\.name\} is a spacedock of the fleet/,
    );
    expect(vm).toContain(
      'if (!on && !engineHas("project", "attach")) return { on, fixed: null, why: "", hidden: true };',
    );
    expect(vm).toContain(".filter((p) => !attachState(p, m).hidden)");
  });
});

describe("Editor on Herdr machines (t166)", () => {
  const ed = src("editor.js");
  it("this computer is edited in place, another Herdr machine over Herdr's own SSH login", () => {
    expect(ed).toContain("if (m.local) return { local: true, host: null };");
    expect(ed).toContain(
      "const target = String(m.target ?? (m.user && m.host ? `$" +
        "{m.user}@$" +
        '{m.host}` : ""));',
    );
    expect(ed).toContain(
      '"let g:hv_local=1" : `let g:hv_host=$' + "{vimStr(c2(vm).host)}`",
    );
    expect(ed).not.toContain(
      "This is this computer: the editor works over SSH",
    );
  });
  it("the shell under the editor is a shell here, or the Herdr machine's own shell", () => {
    expect(ed).toContain(
      'c.herdrOn ? ["--on", c.herdrOn] : ["--", "ssh", c.host]',
    );
  });
});

describe("Machines overview keys and the Editor command (t166)", () => {
  it("'.' on a machine row opens the machine's actions, not an empty menu", () => {
    expect(src("vmview.js")).toContain(
      'ref: { kind: "machine", name: r.m.name } })',
    );
    expect(src("vmview.js")).not.toContain(
      'ref: { kind: "vm", name: r.m.name }',
    );
  });
  it("a column sort is obeyed; this machine leads only the name order", () => {
    expect(src("vmview.js")).toContain('if (MS.sort === "name") shown.sort(');
  });
  it("go:vm:<machine>@editor opens the editor", () => {
    expect(src("palette.js")).toContain(
      'if (kind === "vm" && gm[4] === "editor") { import("./editor.js").then((m) => m.openEditor(gm[2]))',
    );
  });
});
