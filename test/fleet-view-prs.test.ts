import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";

const platform = process.platform as Platform;
const dir = joinPath({ platform }, import.meta.dir, "..", "mods", "fleet-view");
const data = await import(
  pathToFileURL(joinPath({ platform }, dir, "prdata.js")).href
);

describe("pull request screens data", () => {
  it("reads fleetctl pr list --json rows and shows both machines", () => {
    const rows = data.parsePrList([
      {
        item: "T1",
        level: "task",
        title: "Do it",
        status: "review",
        url: "https://example.invalid/o/r/pull/7",
        branch: "fleet/cmd/T1",
        head: "abc",
        approved: false,
        verification: { windows: "pass", macos: "fail" },
      },
      { item: "T2", url: "u", verification: { windows: "weird" } },
      { nope: true },
    ]);
    expect(rows).toHaveLength(2);
    expect(data.verificationLine(rows[0])).toBe(
      "Windows passed · macOS failed",
    );
    expect(data.overall(rows[0])).toBe("failing");
    expect(rows[1].verification).toEqual({ windows: "none", macos: "none" });
    expect(data.overall(rows[1])).toBe("waiting");
    expect(data.prRef(rows[0])).toBe("#7");
    expect(data.parsePrList(null)).toEqual([]);
  });

  it("builds a plain argument list, with no shell", () => {
    expect(data.prListArgs("/x y")).toEqual({
      positional: ["pr", "list"],
      options: { json: true, root: "/x y" },
    });
    expect(data.prListArgs(undefined).options).toEqual({ json: true });
  });

  it("opens a link with the program of the running system", () => {
    expect(data.openArgv("win32", "u")).toEqual(["explorer.exe", ["u"]]);
    expect(data.openArgv("darwin", "u")).toEqual(["open", ["u"]]);
    expect(data.openArgv("linux", "u")).toEqual(["xdg-open", ["u"]]);
  });

  it("the screens use no grep, status-line file, GitHub check state or macOS-only open", () => {
    for (const f of ["prs.js", "prdata.js"]) {
      const src = readFileSync(joinPath({ platform }, dir, f), "utf8");
      expect(src).not.toMatch(
        /grep|statusline|status-line|gh pr|check_runs|checkRuns/i,
      );
    }
    const task = readFileSync(
      joinPath({ platform }, dir, "taskpanel.js"),
      "utf8",
    );
    expect(task).not.toContain('exec("open"');
  });
});
