// Task P31.SS1.SH1.T10: the pictures of the left bar, the logo and the top right button vanished for a moment. Herdr
// drops a picture when it hears that its file under mods/ was saved, and draws nothing until it is read again; macOS can
// tell it of the install's own copying many seconds late, of all of them at once. Herdr does not listen in a folder whose
// name starts with a dot, so these pictures are drawn from icons/.bar/. The window itself: dev/p31-t10-icons-window.ts.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { modFiles } from "../src/install.ts";

const mod = resolve(import.meta.dir, "..", "mods", "fleet-view");
const read = (f: string) => readFileSync(join(mod, f), "utf8");
/** The files image(...) is given in one source file, as they are written there. */
const drawn = (f: string) =>
  [...read(f).matchAll(/\bimage\(((?:[^()]|\([^()]*\))*)\)/g)].map((m) => m[1]);

/** The pictures of the Map and of a plan's map (task P31.SS1.SH1.T41): these are in icons/.bar/ only. */
const MAPS = ["borg-cube.png", "borg-sphere.png", "plan", "sectors", "ships"];

describe("the maps' pictures", () => {
  test("the Map and the plan's map name no picture outside icons/.bar/", () => {
    for (const f of ["mapview.js", "artifacts.js"])
      expect(read(f)).not.toContain("}/icons/");
    for (const a of drawn("mapview.js"))
      expect(a).toMatch(/^(barPicture\(|ghostImg\(|targetImg\()/);
    for (const a of drawn("artifacts.js"))
      expect(a).toMatch(/^(PIC\(|DEBRIS$)/);
  });

  test("each is kept once, in the folder Herdr does not drop on save", () => {
    for (const name of MAPS) {
      expect(existsSync(join(mod, "icons", ".bar", name))).toBe(true);
      expect(existsSync(join(mod, "icons", name))).toBe(false);
    }
  });
});

describe("the bar's pictures", () => {
  test("the side bar and the toolbar draw every picture through barPicture", () => {
    expect(drawn("sidebar.js")).toEqual(["barPicture(a.img)"]);
    expect(drawn("toolbar.js")).toEqual([
      'barPicture("logo.svg")',
      'barPicture("logo.svg")',
      'barPicture("first-mate-terminal.png")',
    ]);
    expect(read("lib.js")).toContain(
      "export const barPicture = (file) => `mods/${MOD}/icons/.bar/${file}`;",
    );
  });

  test("each picture they name is there, the same as the one in icons/, and no other is", () => {
    const named = new Set([
      ...[...read("sidebar.js").matchAll(/\bimg: "([^"]+)"/g)].map((m) => m[1]),
      ...[...read("toolbar.js").matchAll(/barPicture\("([^"]+)"\)/g)].map(
        (m) => m[1],
      ),
    ] as string[]);
    expect(named.size).toBe(6);
    expect(
      readdirSync(join(mod, "icons", ".bar"))
        .filter((f) => !MAPS.includes(f))
        .sort(),
    ).toEqual([...named].sort());
    for (const f of named)
      expect(
        readFileSync(join(mod, "icons", ".bar", f)).equals(
          readFileSync(join(mod, "icons", f)),
        ),
      ).toBe(true);
  });

  test("an install and an upgrade carry them, before the files that name them", () => {
    // A dot name at the top of a mod belongs to the home and is never written by an upgrade; one further in is ours.
    const files = modFiles(mod);
    const at = files.indexOf("icons/.bar/logo.svg");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(files.indexOf("lib.js"));
    expect(at).toBeLessThan(files.indexOf("sidebar.js"));
  });
});
