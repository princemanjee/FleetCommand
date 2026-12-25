// The public pages check (scripts/public-names.ts, task P24.SS3.SH1.T6). Every name here is made up; the private
// addresses are put together when the test runs, so no page or test holds one.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import {
  checkPublic,
  findPrivate,
  findPrivateText,
  isPublic,
  listPictures,
  namesHere,
  notChecked,
  privateNames,
  readList,
  siteExcludes,
  textLayer,
  typedHere,
} from "../scripts/public-names.ts";

const addr = (...n: number[]) => n.join(".");
/** An account's home folder, put together here too, so the test holds no such path. */
const homeOf = (root: string, name: string) => `/${root}/${name}`;
const names = privateNames({
  projects: [
    { name: "TidePool", path: "Q:\\Works\\Repos\\TidePool" },
    { name: "Harbour", path: "Q:\\Works\\Repos\\Harbour" },
    { name: "FleetCommand", path: "Q:\\Works\\Repos\\FleetCommand" },
    { name: "Scratchy", path: "/tmp/x/Scratchy" },
  ],
  machines: ["den-desktop.local", "windows", "fc-ubuntu", undefined],
  users: ["marigold", "root"],
});
const what = (text: string) =>
  findPrivate("docs/a.md", text, names).map((f) => f.what);

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function repo(files: Record<string, string | Buffer>): string {
  const d = mkdtempSync(join(tmpdir(), "fc-public-"));
  dirs.push(d);
  spawnSync("git", ["init", "-q"], { cwd: d, windowsHide: true });
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(dirname(join(d, f)), { recursive: true });
    writeFileSync(join(d, f), body);
  }
  return d;
}

/** A PNG file's bytes holding one text chunk (its checksums are not looked at). */
function png(text: string): Buffer {
  const body = Buffer.from(`Comment\0${text}`);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    len,
    Buffer.from("tEXt"),
    body,
    Buffer.alloc(4),
  ]);
}

describe("what counts as private", () => {
  test("private addresses are refused; example, loopback and version numbers are not", () => {
    for (const a of [
      addr(10, 0, 0, 7),
      addr(192, 168, 1, 20),
      addr(172, 19, 0, 2),
      addr(100, 101, 2, 3),
    ])
      expect(what(`ssh me@${a}:22`)).toEqual(["private network address"]);
    expect(
      what("192.0.2.10 127.0.0.1 203.0.113.4 172.15.0.1 100.20.1.1 0.10.3"),
    ).toEqual([]);
  });

  test("a whole address range names no machine; a real file of this repository may carry a machine's name", () => {
    expect(what(`from ${addr(172, 16, 0, 0)}/12`)).toEqual([]);
    const line = "see test/den-desktop.test.ts";
    const found = (real: boolean) =>
      findPrivate("docs/a.md", line, names, () => real).length;
    expect(found(true)).toBe(0);
    expect(found(false)).toBe(1);
  });

  test("a project's name is refused as a whole word, in any case when it is no ordinary word", () => {
    expect(what("open tidepool now")).toEqual(["real project name"]);
    expect(what("TidePools")).toEqual([]);
    expect(what("the Harbour plan")).toEqual(["real project name"]);
    expect(what("a harbour wall")).toEqual([]);
  });

  test("allowed projects, a test's own project and shared machine names are not private", () => {
    expect(what("FleetCommand Scratchy windows fc-ubuntu root")).toEqual([]);
  });

  test("machine, account and project folder are refused, whichever way the slashes lean", () => {
    expect(what("on DEN-Desktop.local")).toEqual(["real machine name"]);
    expect(what("marigold@my-mac")).toEqual(["real account name"]);
    expect(what("cd q:/works/repos/new")).toEqual(["real project folder"]);
    expect(what("Q:\\\\Works\\\\Repos")).toEqual(["real project folder"]);
  });

  test("the names come from the fleet home it is given", () => {
    const home = repo({
      "spacedocks.json": JSON.stringify([
        { name: "TidePool", path: "/srv/code/TidePool" },
      ]),
      "fleet-members.json": JSON.stringify({ members: [{ name: "den-pc" }] }),
    });
    const got = namesHere(home).map((n) => n.name);
    expect(got).toContain("TidePool");
    expect(got).toContain("den-pc");
    expect(got).toContain("/srv/code");
  });

  test("docs, assets and the site's own pages are public; code and plans are not", () => {
    for (const f of [
      "docs/a/b.md",
      "assets/img/x.png",
      "_data/nav.yml",
      "index.html",
      "README.md",
    ])
      expect(isPublic(f)).toBe(true);
    for (const f of ["src/a.ts", ".scratch/x.md", "mods/fleet-view/README.md"])
      expect(isPublic(f)).toBe(false);
    const off = siteExcludes(
      "title: x\nexclude:\n  - README.md\n  # why\n  - CHANGELOG.md\nnext:\n  - about.md\n",
    );
    expect(off).toEqual(["README.md", "CHANGELOG.md"]);
    expect(isPublic("CHANGELOG.md", off)).toBe(false);
    expect(isPublic("README.md", off)).toBe(true);
    expect(isPublic("about.md", off)).toBe(true);
  });
});

describe("private text", () => {
  const said = (text: string, typed: string[] = []) =>
    findPrivateText("docs/a.md", text, typed).map((f) => f.what);
  const id = ["4b1c22d0", "91aa", "4c3e", "8f10", "0a1b2c3d4e5f"].join("-");

  test("a session's file, its id and a memory drawer's id are refused; made-up examples are not", () => {
    expect(said(`see ${id}.jsonl`)).toEqual(["session file or id"]);
    expect(said("rollout-2026-01-02T03-04-05-x.jsonl")).toEqual([
      "session file or id",
    ]);
    expect(said(`drawer_den_notes_${"0a1b2c3d".repeat(3)}`)).toEqual([
      "memory drawer id",
    ]);
    expect(
      said("11111111-1111-1111-1111-111111111111 drawer_example_notes_0001"),
    ).toEqual([]);
  });

  test("a folder of a real computer is refused; the systems' and FleetCommand's own are not", () => {
    expect(said("kept under Q:\\Letters\\2026")).toEqual([
      "folder of a real computer",
    ]);
    expect(said("copy ~/letters/a.txt")).toEqual(["folder of a real computer"]);
    expect(
      said(
        "C:\\Code\\FleetCommand\\.fleet C:\\Code\\<repo> ~/.claude/projects ~/Library/Logs https://x.org/a",
      ),
    ).toEqual([]);
  });

  test("a quotation said to be the owner's is refused; other quotations are not", () => {
    expect(said('The owner said: "make the tide table blue please".')).toEqual([
      "the owner's own words",
    ]);
    expect(said('His words: "make it blue"')).toEqual([
      "the owner's own words",
    ]);
    expect(said('It prints "no tide table was found here".')).toEqual([]);
    expect(
      said(
        "The owner's words, quoted exactly:\n\n> make it blue\n>\n> and big",
      ),
    ).toEqual(["the owner's own words", "the owner's own words"]);
    expect(said("A note:\n\n> make it blue")).toEqual([]);
  });

  test("a line the owner typed is refused without quotation marks, from the inputs this machine keeps", () => {
    const home = repo({
      "owner-inputs/2026-01-02.jsonl": `${JSON.stringify({ text: "Yes. Please make the tide table blue" })}\n`,
    });
    const typed = typedHere(home);
    expect(typed).toEqual(["Please make the tide table blue"]);
    expect(said("| 1 | please make the tide-table blue |", typed)).toEqual([
      "the owner's own words",
    ]);
    expect(said("the tide table is blue", typed)).toEqual([]);
  });
});

describe("the review's gaps", () => {
  const said = (text: string, file = "docs/a.md") =>
    findPrivateText(file, text).map((f) => f.what);
  const id = ["4b1c22d0", "91aa", "4c3e", "8f10", "0a1b2c3d4e5f"].join("-");
  const folder = ["folder of a real computer"];

  test("where the owner's words are recorded they stand, also with a machine's name in them; elsewhere they do not", () => {
    const text =
      'The owner said: "put it on den-desktop tonight please".\nHis answers, quoted exactly:\n\n- D1: "on den-desktop in the cellar"\n';
    for (const f of [
      "docs/decisions.md",
      "docs/development.md",
      "docs/adr/0001-x.md",
    ]) {
      expect(said(text, f)).toEqual([]);
      expect(findPrivate(f, text, names)).toEqual([]);
      expect(findPrivate(f, "it runs on den-desktop", names).length).toBe(1);
      expect(said("kept in ~/letters/a", f)).toEqual(folder);
    }
    expect(said(text).length).toBe(2);
    expect(findPrivate("docs/a.md", text, names).length).toBe(2);
  });

  test("a path with a space or an accented letter, and a named account's home folder, are refused", () => {
    for (const p of [
      "~/Code Letters/a.txt",
      "~/\u00c9tudes/a.txt",
      "C:\\Code\\Mes \u00c9tudes\\a",
      `${homeOf("Users", "marigold")}/Notes`,
      `at ${homeOf("home", "marigold")}/x`,
      homeOf("Users", "zo\u00eb"),
    ])
      expect(said(p)).toEqual(folder);
    expect(
      said(
        `/Users/<name>/x /home/<user> ${homeOf("Users", "Shared")}/demo ${homeOf("Users", "me")}/x assets/img/home/a.png ~/Code/FleetCommand on the Mac`,
      ),
    ).toEqual([]);
  });

  test("an accented name counts however its letters are stored, in text and in a file name", () => {
    const n = privateNames({
      projects: [{ name: "Caf\u00e9 Plan", path: "/srv/code/Caf\u00e9 Plan" }],
      machines: [],
    });
    expect(findPrivate("docs/a.md", "the Cafe\u0301 Plan", n).length).toBe(1);
    const d = repo({ "docs/Cafe\u0301 Plan.md": "x", "docs/my page.md": "x" });
    expect(checkPublic(d, n).map((f) => f.what)).toEqual([
      "real project name in the file name",
    ]);
  });

  test("an e-mail address is refused; an example's is not", () => {
    expect(said("write to zo\u00eb.marigold@den.io")).toEqual([
      "e-mail address",
    ]);
    expect(
      said("a@example.com me@my-mac.local git@github.com:x/y logo@2x.png"),
    ).toEqual([]);
  });

  test("a UUID is refused only as a session's; plain example folders may stand", () => {
    expect(said(`the request ${id} was sent`)).toEqual([]);
    expect(said(`claude --resume ${id}`)).toEqual(["session file or id"]);
    expect(said("~/projects/demo D:\\work C:/work/app")).toEqual([]);
    expect(said("~/projects/letters")).toEqual(folder);
  });

  test("a bmp and a pdf must be listed, and a pdf's text is read", () => {
    const d = repo({ "assets/a.bmp": "x", "assets/b.pdf": "x" });
    expect(checkPublic(d, names).map((f) => f.file)).toEqual([
      "assets/a.bmp",
      "assets/b.pdf",
    ]);
    const pdf = Buffer.concat([
      Buffer.from("%PDF-1.4\nstream\n"),
      deflateSync(Buffer.from("(from TidePool) Tj")),
      Buffer.from("\nendstream"),
    ]);
    expect(textLayer("b.pdf", pdf)).toContain("from TidePool");
  });

  test("with no project in the fleet home it says that their names were not checked", () => {
    expect(notChecked(repo({}))).toMatch(/could not be checked/);
    expect(notChecked(repo({ "spacedocks.json": "[]" }))).toMatch(/could not/);
    expect(
      notChecked(repo({ "spacedocks.json": '[{"name":"TidePool"}]' })),
    ).toBeNull();
  });
});

describe("pictures", () => {
  test("the text a PNG and an SVG carry is read", () => {
    expect(textLayer("a.png", png("from TidePool"))).toContain("TidePool");
    expect(textLayer("a.svg", Buffer.from("<text>hi</text>"))).toContain("hi");
  });

  test("a new, a changed and a missing picture are refused until they are listed with what made them", () => {
    const d = repo({ "assets/a.png": png("one"), "scripts/make.ts": "" });
    expect(checkPublic(d, names).map((f) => f.what)[0]).toMatch(/new picture/);
    expect(
      listPictures(d, "scripts/make.ts", ["assets/a.png"], names, () => ""),
    ).toEqual([]);
    expect(checkPublic(d, names)).toEqual([]);
    writeFileSync(join(d, "assets/a.png"), png("two"));
    expect(checkPublic(d, names)[0]?.what).toMatch(/changed/);
    rmSync(join(d, "assets/a.png"));
    expect(checkPublic(d, names)[0]?.what).toMatch(/gone/);
  });

  test("a picture is not listed when its drawn words hold a private name, or its maker is no file here", () => {
    const d = repo({ "assets/a.png": png("one"), "scripts/make.ts": "" });
    const list = (maker: string, words: string | null) =>
      listPictures(d, maker, ["assets/a.png"], names, () => words);
    expect(list("scripts/make.ts", "Plan of TidePool")[0]?.what).toBe(
      "real project name in the picture",
    );
    expect(readList(d)).toEqual([]);
    expect(list("scripts/none.ts", "")[0]?.what).toBe("no such file here");
    expect(list("scripts/make.ts", null)).toEqual([]);
    expect(readList(d)[0]?.words).toBe("not read");
  });
});

test("a private address put into a docs page is refused, by file and line", () => {
  const d = repo({ "docs/a.md": `ok\nhost ${addr(10, 1, 2, 3)}\n` });
  expect(checkPublic(d, names)).toEqual([
    {
      file: "docs/a.md",
      line: 2,
      what: "private network address",
      text: addr(10, 1, 2, 3),
    },
  ]);
});
