// Plan task 145 (V3r): FleetView shows no control for an engine command fleetctl does not have, and the
// delete-project control runs `fleetctl decommission`. The same command in PowerShell and zsh.
import { beforeAll, describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("FleetView controls for missing commands (plan task 145, V3r)", () => {
  let lib: Mod;
  let form: Mod;
  let review: Mod;
  const load = (f: string) =>
    import(pathToFileURL(joinPath(p, modDir, f)).href);
  beforeAll(async () => {
    lib = await load("lib.js");
    form = await load("form.js");
    review = await load("review.js");
  });

  it("delete project is `fleetctl decommission <folder>`, not a missing command", () => {
    const sd = {
      name: "app",
      path: joinPath(p, "work", "app"),
      fleet: "local",
      agents: [],
    };
    const calls = lib.toFleetctlCalls(
      ["project", "rm"],
      { p: "local:app", confirm: "local:app" },
      () => sd,
    );
    expect(calls).toEqual([
      { positional: ["decommission", sd.path], options: {} },
    ]);
    expect(lib.engineHas("project", "rm")).toBe(true);
    expect(lib.engineMissing(["decommission", sd.path])).toBeNull();
  });

  it("a form whose command is missing does not open; the ones with a command do", () => {
    for (const kind of [
      "vm-add",
      "vm-import",
      "vm-edit",
      "vm-sudo",
      "vm-password",
      "vm-attach",
    ])
      expect(form.openForm && lib.formAvailable(kind)).toBe(false);
    for (const kind of [
      "project-new",
      "task-add",
      "task-assign",
      "agent-new",
      "message",
    ])
      expect(lib.formAvailable(kind)).toBe(true);
  });

  it("the Review screen offers no merge-request view while `mr show` does not exist", () => {
    expect(lib.engineHas("mr", "show")).toBe(false);
    expect(
      review.isReviewable({ kind: "mr", url: "https://example.invalid/mr/1" }),
    ).toBe(false);
    expect(
      review.isReviewable({ kind: "pr", url: "https://example.invalid/pr/1" }),
    ).toBe(false);
    expect(review.isReviewable({ kind: "commit", url: "x" })).toBe(false);
  });

  it("every screen that calls a missing command also checks engineHas()", () => {
    const missing = [
      ["vm", "add"],
      ["vm", "set"],
      ["vm", "sudo"],
      ["vm", "password"],
      ["vm", "rm"],
      ["project", "attach"],
      ["project", "detach"],
      ["project", "docs"],
      ["mr", "show"],
      ["worktree", "diff"],
      ["task", "note"],
      ["task", "handoff"],
    ].filter(([a, b]) => !lib.engineHas(a, b));
    const bare = ["limits", "maintain"].filter((c) => !lib.engineHas(c));
    expect(missing.length + bare.length).toBe(14);
    const offenders: string[] = [];
    for (const name of readdirSync(modDir).filter(
      (f) => f.endsWith(".js") && f !== "lib.js",
    )) {
      const src = readFileSync(joinPath(p, modDir, name), "utf8");
      const calls = [
        ...missing.map(([a, b]) => `hp(["${a}", "${b}"`),
        ...bare.map((c) => `hp(["${c}"]`),
      ].filter((c) => src.includes(c));
      // form.js runs its calls behind openForm(), which refuses a form with no command.
      if (calls.length > 0 && name !== "form.js" && !/engineHas\(/.test(src))
        offenders.push(`${name}: ${calls.join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });
});
