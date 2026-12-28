// Plan task 166: faults found in the owner's window (PC), with a pause / resume notice up.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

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
      'if (kind === "vm" && gm[4] === "editor") { modOf("editor", () => import("./editor.js")).then((m) => m.openEditor(gm[2]))',
    );
  });
});

describe("Decisions page shows what waits on the Fleet Admiral (t166)", () => {
  // Task P10.SS1.SH1.T74: tasks in review are the First Mate's, and a blocked one is listed when it is outward work.
  it("a blocked outward task waits for him; a task in review does not", async () => {
    const mod = (await import(
      pathToFileURL(joinPath(p, modDir, "decisions.js")).href
    )) as {
      build: (ps: unknown[]) => {
        project: string;
        waiting: number;
        plan: { x: { id: string } }[];
      }[];
    };
    const groups = mod.build([
      {
        // A name no other test uses: the module is shared with decisions.test.ts, whose bearings it still holds.
        name: "t166-review-only",
        path: "/nowhere/t166-review-only",
        agents: [],
        tasks: [
          { id: "T1", title: "publish it", status: "blocked" },
          { id: "T2", title: "built, ready to merge", status: "review" },
          { id: "T3", title: "still going", status: "doing" },
        ],
      },
    ]);
    const g = groups.find((x) => x.project === "t166-review-only");
    expect(g?.plan.map((r) => r.x.id)).toEqual(["T1"]);
    expect(g?.waiting).toBe(1);
  });
});

describe("a mod reload drops the old copy's running refreshes (t166)", () => {
  it("every in-flight store promise is dropped when lib.js loads again", () => {
    const lib = src("lib.js");
    expect(lib).toContain(
      "if ((globalThis.__fvRun = (globalThis.__fvRun ?? 0) + 1) > 1) dropOldRuns();",
    );
    expect(lib).toContain(
      "for (const e of [ST.fleet, ST.snaps, ST.secrets, ...ST.sd.values()]) if (e?.p) { e.p = null; e.fresh = true; }",
    );
    expect(lib).toContain("WATCH.p = null;");
  });
  it("two plans sharing a name do not hide each other's tasks", () => {
    expect(src("lib.js")).toContain(
      String.raw`{x.id}\t$` + '{x.title ?? ""}`);',
    );
  });
});

describe("Decisions title (t166)", () => {
  // Bug B46: the header, the badge and the rows all come from decisionsWaiting; the page publishes nothing itself
  // (test/decisions-b46-one-count.test.ts renders them from one fixture).
  it("the header count follows what the page lists", () => {
    const d = src("decisions.js");
    expect(d).toContain("const groups = decisionsWaiting(all, sel).groups;");
    expect(d.match(/setShared\("mp\.decisions"/g)).toHaveLength(1);
    expect(src("toolbar.js")).toContain("decisionsHeader()");
  });
});

describe("Mod reload (t166)", () => {
  it("drops the old copy's program slots, queued starts, merged reads and reads in flight", () => {
    const lib = src("lib.js");
    expect(lib).toMatch(
      /export function dropOldRuns\(\) \{\s*SLOTS\.held\.clear\(\); SLOTS\.queue\.length = 0;\s*dropAskedRuns\(\);\s*\}[\s\S]{0,1400}export function dropAskedRuns\(\) \{[\s\S]{0,700}SLOTS\.same\.clear\(\);\s*RC\.flight\.clear\(\);\s*\}/,
    );
  });
});

describe("Commission Spacedock (t166)", () => {
  it("a write marks the store changed again once fleetctl answered", () => {
    const lib = src("lib.js");
    expect(lib).toMatch(
      /const r = await runFleetctlNow\(positional, options, timeout, input\);[\s\S]{0,400}forgetReads\(\);\s*storeChanged\(\);\s*return r;/,
    );
  });
  it("never opens another spacedock in place of the new one", () => {
    const f = src("form.js");
    expect(f).toContain(
      "const match = mine.find((x) => samePath(x.path, path)) ?? mine.find((x) => !before.has(x.slug));",
    );
    expect(f).not.toContain("?? mine[0];");
  });
  it("a folder inside a repository that is a spacedock already is not reported as commissioned", () => {
    const f = src("form.js");
    expect(f).toContain(
      'const already = /^no changes: (.+?) is already commissioned\\r?$/m.exec(String(r.out ?? ""));',
    );
    expect(f).toContain(
      "if (already && !samePath(already[1].trim(), path)) return `Nothing was commissioned:",
    );
  });
});
