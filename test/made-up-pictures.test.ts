// The public check of the pictures (scripts/made-up-pictures.ts, task P24.SS3.SH1.T5), in scratch repositories.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  checkPictures,
  listPictures,
  readList,
} from "../scripts/made-up-pictures.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function put(d: string, file: string, body: string) {
  mkdirSync(dirname(join(d, file)), { recursive: true });
  writeFileSync(join(d, file), body);
}
const git = (d: string, ...a: string[]) =>
  spawnSync("git", a, { cwd: d, windowsHide: true }).status;
function repo(files: Record<string, string>): string {
  const d = mkdtempSync(join(tmpdir(), "fc-pictures-"));
  dirs.push(d);
  git(d, "init", "-q");
  mkdirSync(join(d, "scripts"));
  for (const [f, body] of Object.entries(files)) put(d, f, body);
  return d;
}

describe("a new picture is refused until it is listed", () => {
  test("under docs, .scratch and .fleet/shots, whatever its kind; elsewhere it is not looked at", () => {
    const d = repo({
      "docs/manuals/user/img/mac-new.png": "a",
      ".scratch/x/shot.JPG": "b",
      ".fleet/shots/T1/clip.mp4": "c",
      ".scratch/x/notes.md": "d",
      "assets/logo.png": "e",
    });
    expect(checkPictures(d).map((l) => l.split(":")[0])).toEqual([
      ".fleet/shots/T1/clip.mp4",
      ".scratch/x/shot.JPG",
      "docs/manuals/user/img/mac-new.png",
    ]);
    listPictures(d, "made-up fleet", [
      ".fleet/shots/T1/clip.mp4",
      "./.scratch/x/shot.JPG",
      "docs/manuals/user/img/mac-new.png",
    ]);
    expect(checkPictures(d)).toEqual([]);
  });

  test("one that git ignores passes, and is refused once it is forced in", () => {
    const d = repo({
      ".gitignore": "/.fleet/shots/\n",
      ".fleet/shots/T1/a.png": "a",
    });
    expect(checkPictures(d)).toEqual([]);
    expect(git(d, "add", "-f", ".fleet/shots/T1/a.png")).toBe(0);
    expect(checkPictures(d)).toHaveLength(1);
  });

  test("a listed picture that changes is refused again; an SVG's line ends do not count", () => {
    const d = repo({ "docs/a.png": "a", "docs/b.svg": "<svg>\n</svg>\n" });
    listPictures(d, "a drawing", ["docs/a.png", "docs/b.svg"]);
    put(d, "docs/b.svg", "<svg>\r\n</svg>\r\n");
    expect(checkPictures(d)).toEqual([]);
    put(d, "docs/a.png", "another");
    expect(checkPictures(d)).toEqual([
      "docs/a.png: changed since it was listed",
    ]);
  });

  test("listing needs a reason, and drops a picture that is gone", () => {
    const d = repo({ "docs/a.png": "a", "docs/b.png": "b" });
    expect(() => listPictures(d, "docs/a.png", ["docs/b.png"])).toThrow();
    expect(() => listPictures(d, " ", ["docs/b.png"])).toThrow();
    listPictures(d, "a drawing", ["docs/a.png"]);
    rmSync(join(d, "docs/a.png"));
    listPictures(d, "a drawing", ["docs/b.png"]);
    expect(readList(d).map((l) => l.file)).toEqual(["docs/b.png"]);
  });
});

describe("this repository", () => {
  const root = resolve(import.meta.dir, "..");

  test("every picture is listed", () => {
    expect(checkPictures(root)).toEqual([]);
  });

  test("the public check is a part of bun run check, and git ignores .fleet/shots", () => {
    const { scripts } = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    );
    expect(scripts["check:public"]).toContain("scripts/made-up-pictures.ts");
    expect(scripts.check).toContain("bun run check:public");
    expect(git(root, "check-ignore", "-q", ".fleet/shots/T0/new.png")).toBe(0);
  });
});
