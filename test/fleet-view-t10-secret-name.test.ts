// Task P8.SS1.SH1.T10, seen in the owner's window: the Add secret wizard saved "T10_WIZ" as "t10-wiz". fleetctl accepts
// upper case and underscores, so the name is now stored as typed; a name fleetctl would refuse is named before Save.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const file = joinPath(
  p,
  import.meta.dir,
  "..",
  "mods",
  "fleet-view",
  "secretwizard.js",
);

describe("secret names are stored as typed (T10)", () => {
  it("accepts what fleetctl accepts and names the rule otherwise", async () => {
    const m = await import(pathToFileURL(file).href);
    expect(m.secretNameProblem("T10_WIZ")).toBe("");
    expect(m.secretNameProblem("github.classic-2")).toBe("");
    expect(m.secretNameProblem("")).toBe("Required: Name");
    expect(m.secretNameProblem("my token")).toContain(
      'use letters, digits, "-", "_" and "."',
    );
    expect(m.secretNameProblem("_x")).toContain("start with a letter or digit");
    expect(m.secretNameProblem("a".repeat(65))).toContain(
      "up to 64 characters",
    );
  });
  it("the wizard sends the typed name, never a lowered one", () => {
    const src = readFileSync(file, "utf8");
    expect(src).toContain('const name = edit ? edit.name : v("name");');
    expect(src).not.toContain("toLowerCase");
  });
});
