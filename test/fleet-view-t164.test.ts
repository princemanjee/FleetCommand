// Plan task 164: the controls the button round (t156) left broken.
import { beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("spacedock-scoped sharing and assignment (t164)", () => {
  let lib: Mod;
  let form: Mod;
  beforeAll(async () => {
    lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
    form = await import(pathToFileURL(joinPath(p, modDir, "form.js")).href);
  });
  const sd = {
    name: "app",
    path: joinPath(p, "work", "app"),
    fleet: "local",
    agents: [{ name: "a1" }, { name: "lead1", lead: true }],
  };

  it("unshare from a spacedock is one call that names the spacedock, whatever the roster", () => {
    const calls = lib.toFleetctlCalls(
      ["secret", "unshare", "tok"],
      { p: "local:app" },
      () => sd,
    );
    expect(calls).toEqual([
      {
        positional: ["secret", "unshare", "tok"],
        options: { spacedock: "app" },
      },
    ]);
  });

  it("share names the spacedock on every agent call, and still records it when there is no agent", () => {
    const calls = lib.toFleetctlCalls(
      ["secret", "share", "tok"],
      { p: "local:app" },
      () => sd,
    );
    expect(calls.map((c: { options: unknown }) => c.options)).toEqual([
      { with: "a1", spacedock: "app" },
      { with: "lead1", spacedock: "app" },
    ]);
    const none = lib.toFleetctlCalls(
      ["secret", "share", "tok"],
      { p: "local:app" },
      () => ({ ...sd, agents: [] }),
    );
    expect(none[0].options).toEqual({ spacedock: "app" });
  });

  it("a secret's spacedocks reach the screens as project slugs", () => {
    expect(src("lib.js")).toContain(
      'arr(s.shared_spacedocks).map((n) => spacedockSlug("local", n))',
    );
  });

  it("Reassign is task set --assignee; Any is none and Lead is the lead", () => {
    const one = (v: string) =>
      lib.toFleetctlCalls(
        ["task", "assign", "T1"],
        { p: "local:app", for: v },
        () => sd,
      )[0];
    expect(one("a1")).toEqual({
      positional: ["task", "set", "T1"],
      options: { root: sd.path, assignee: "a1" },
    });
    expect(one("team").options.assignee).toBe("none");
    expect(one("@lead").options.assignee).toBe("lead1");
    expect(lib.engineHas("task", "assign")).toBe(true);
  });

  it("New Task sends the picked agent as the assignee", () => {
    expect(form.assigneeFor("team", sd)).toBeUndefined();
    expect(form.assigneeFor("", sd)).toBeUndefined();
    expect(form.assigneeFor("@lead", sd)).toBe("lead1");
    expect(form.assigneeFor("a1", sd)).toBe("a1");
  });
});

describe("the form loads each list on its own (t164)", () => {
  it("one failing or slow list no longer holds back the dropdowns", () => {
    const f = src("form.js");
    expect(f).toContain('take("machines", loadMachines, []);');
    expect(f).toContain("try { this.data.projects = await listProjects(); }");
  });
});
