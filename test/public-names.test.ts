// The public pages check (scripts/public-names.ts, task P24.SS3.SH1.T6). Every name here is made up; the private
// addresses are put together when the test runs, so no page or test holds one.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { deflateSync, gzipSync } from "node:zlib";
import {
  checkPublic,
  findPrivate,
  findPrivateText,
  isPublic,
  listPictures,
  namesHere,
  notChecked,
  privateNames,
  siteExcludes,
  textLayer,
  typedHere,
} from "../scripts/public-names.ts";
import {
  embedded,
  pictureKind,
  readList,
  sha256,
} from "../scripts/public-pictures.ts";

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
  [
    ...findPrivate("docs/a.md", text, names),
    ...findPrivateText("docs/a.md", text),
  ].map((f) => f.what);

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
    expect(what("cd q:/works/repos/new")).toContain("real project folder");
    expect(what("Q:\\\\Works\\\\Repos")).toContain("real project folder");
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
      "title: x\nexclude:\n  - README.md\n  # why\n  - CHANGELOG.md # not a page\n  - 'my notes.md'\nnext:\n  - about.md\n",
    );
    expect(off).toEqual(["README.md", "CHANGELOG.md", "my notes.md"]);
    expect(isPublic("my notes.md", off)).toBe(false);
    expect(isPublic("my page.md", off)).toBe(true);
    expect(isPublic("CHANGELOG.md", off)).toBe(true);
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

  // A decision's record as FleetView writes it: the pressed button in `choice`, what was typed beside it in `words`.
  const typedIn = (...records: object[]) =>
    typedHere(
      repo({
        "owner-inputs/copies.jsonl": records
          .map((r) => `${JSON.stringify(r)}\n`)
          .join(""),
      }),
    );
  const button = "Paint every harbour buoy bright green";

  test("a pressed answer button alone is not the owner's words", () => {
    const typed = typedIn({
      kind: "decision",
      choice: button,
      words: "",
      text: button,
    });
    expect(typed).toEqual([]);
    expect(said(`Press "${button}".`, typed)).toEqual([]);
  });

  test("words typed beside a pressed button are found, and the button is not", () => {
    const words = "Leave the two old ones red";
    const typed = typedIn({
      kind: "decision",
      choice: button,
      words,
      text: `${button}. ${words}`,
    });
    expect(said(`So: ${words}.`, typed)).toEqual(["the owner's own words"]);
    expect(said(`Press ${button}.`, typed)).toEqual([]);
  });

  test("a decision answered in the owner's own words is found, also when its text is not the button's", () => {
    const own = "Ask the harbour master about it";
    for (const r of [
      { choice: null, words: own, text: own },
      { choice: null, text: own },
      { choice: button, words: "", text: own },
    ])
      expect(said(`${own}.`, typedIn({ kind: "decision", ...r }))).toEqual([
        "the owner's own words",
      ]);
  });

  test("only a decision's button is left out: a typed chat line with the same words is found", () => {
    const pressed = { kind: "decision", choice: button, words: "" };
    const typed = typedIn(
      { ...pressed, text: button },
      { kind: "chat", choice: button, text: button },
    );
    expect(said(`Press ${button}.`, typed)).toEqual(["the owner's own words"]);
  });
});

describe("the review's gaps", () => {
  const said = (text: string, file = "docs/a.md") =>
    findPrivateText(file, text).map((f) => f.what);
  const id = ["4b1c22d0", "91aa", "4c3e", "8f10", "0a1b2c3d4e5f"].join("-");
  const folder = ["folder of a real computer"];

  test("where the owner's words are recorded they stand; a machine's name in them is said, unless that quotation is allowed", () => {
    const quote = "put it on den-desktop tonight please";
    const text = `The owner said: "${quote}".\n`;
    for (const f of [
      "docs/decisions.md",
      "docs/development.md",
      "docs/adr/0001-x.md",
    ]) {
      const names1 = (allowed: string[]) =>
        findPrivate(f, text, names, () => false, allowed).map((x) => x.what);
      const id = sha256(quote).slice(0, 16);
      expect(said(text, f)).toEqual([]);
      expect(names1([])).toEqual([
        `real machine name in the owner's words (quotation ${id})`,
      ]);
      expect(names1([id])).toEqual([]);
      expect(findPrivate(f, "it runs on den-desktop", names).length).toBe(1);
      expect(said("kept in ~/letters/a", f)).toEqual(folder);
    }
    expect(said(text).length).toBe(1);
    expect(findPrivate("docs/a.md", text, names).length).toBe(1);
  });

  test("a page whose name has a space or an accent is read, and a name hidden behind a link's codes is found", () => {
    const n = privateNames({
      projects: [{ name: "Caf\u00e9 Plan", path: "/srv/code/Caf\u00e9 Plan" }],
      machines: [],
    });
    const at = `host ${addr(10, 1, 2, 3)}\n`;
    const d = repo({
      "docs/my \u00e9t\u00e9 page.md": at,
      "Notes \u00e0 lire.md": at,
      "docs/b.md": "[x](Caf%C3%A9%20Plan.md)",
    });
    expect(checkPublic(d, n).map((f) => f.what)).toEqual([
      "private network address",
      "real project name",
      "private network address",
    ]);
  });

  test("one private address, a Windows home folder and a name Windows made are refused; ranges and words are not", () => {
    const said1 = (t: string) =>
      findPrivateText("docs/a.md", `see ${t} here`).map((f) => f.what);
    const net = ["private network address"];
    for (const a of [
      addr(10, 0, 0, 5),
      addr(192, 168, 1, 20),
      addr(172, 16, 0, 1),
      addr(172, 31, 255, 9),
      addr(100, 64, 0, 1),
      addr(100, 127, 3, 4),
      `${addr(192, 168, 1, 20)}/24`,
      `${addr(10, 0, 0, 0)}/32`,
      `http://${addr(10, 1, 2, 3)}:8080/x`,
    ])
      expect(said1(a)).toEqual(net);
    for (const a of [
      `${addr(10, 0, 0, 0)}/8`,
      `${addr(172, 16, 0, 0)}/12`,
      `${addr(100, 64, 0, 0)}/10`,
      addr(172, 32, 0, 1),
      addr(100, 128, 0, 1),
      addr(192, 0, 2, 5),
    ])
      expect(said1(a)).toEqual([]);

    const who = "jane";
    for (const p of [
      `C:\\Users\\${who}\\x`,
      `c:/users/${who}`,
      `C:\\\\Users\\\\${who}\\\\x`,
      `\\Users\\${who}\\x`,
      `/c/Users/${who}/x`,
      `/mnt/c/Users/${who}`,
    ])
      expect(said1(p)).toEqual(folder);
    for (const p of ["C:\\Users\\<name>\\x", "\\Users\\Public", "/c/Users/me"])
      expect(said1(p)).toEqual([]);

    const made = ["machine name made by Windows"];
    for (const n of ["A1B2C3D", "ABCDEFG", "A1B2C3D4", "ABCDEFGH"])
      for (const kind of ["LAPTOP", "DESKTOP"])
        expect(said1(`${kind}-${n}`)).toEqual(made);
    expect(said1(`desktop-${"a1b2c3d"}.local`)).toEqual(made);
    for (const w of ["desktop-publish", "DESKTOP-ONE", "laptop-stand", "my-pc"])
      expect(said1(w)).toEqual([]);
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

  test("a pdf's text is read", () => {
    const pdf = Buffer.concat([
      Buffer.from("%PDF-1.4\nstream\n"),
      deflateSync(Buffer.from("(from TidePool) Tj")),
      Buffer.from("\nendstream"),
    ]);
    expect(textLayer(pdf)).toContain("from TidePool");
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
  const made = { "scripts/make.ts": "" };
  const found = (d: string) => checkPublic(d, names).map((f) => f.file);
  const list = (
    d: string,
    from: string,
    files: string[],
    words: string | null = "",
  ) => listPictures(d, from, files, names, () => words).map((f) => f.what);

  test("the text a PNG and an SVG carry is read", () => {
    expect(textLayer(png("from TidePool"))).toContain("TidePool");
    expect(textLayer(Buffer.from("<svg><text>hi</text></svg>"))).toContain(
      "hi",
    );
  });

  test("a picture is refused in any folder, under any name, by its first bytes", () => {
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    const files = {
      "zz.png": png("a"),
      "media/a": png("b"),
      "img/b.txt": jpg,
      "docs/c.jfif": jpg,
      "docs/d.jxl": Buffer.from([0xff, 0x0a, 1, 2]),
      "docs/e.apng": png("c"),
      "docs/no-extension": Buffer.from("GIF89a...."),
      "docs/f.bmp": "x",
      "docs/f2.gz": gzipSync(jpg),
      "media/f3": gzipSync(png("d".repeat(200_000))),
      "src/g.dat": Buffer.from("\x00\x00\x00\x20ftypavif", "latin1"),
      ".fleet/shots/T1/h.mp4": "x",
      ".scratch/x/i.JPG": "x",
      "docs/plan.md": "words only",
    };
    const d = repo(files);
    const want = Object.keys(files).filter((f) => f !== "docs/plan.md");
    expect(found(d).sort()).toEqual(want.sort());
    expect(pictureKind(Buffer.from("BMW and II* are words"))).toBeNull();
    expect(pictureKind(gzipSync("only words"))).toBeNull();
  });

  test("a picture written as base64 in a text is refused, whole or over lines, until it is listed", () => {
    const pic = png("x".repeat(400));
    const b64 = pic.toString("base64");
    const lines = b64.match(/.{1,76}/g)?.join("\n") ?? "";
    const d = repo({
      ...made,
      "docs/a.md": `![a](data:image/png;base64,${b64})\n`,
      ".scratch/b.md": `text\n${lines}\n\nmore\n`,
      "docs/c.md": `![one pixel](data:image/png;base64,${png("x").toString("base64")})`,
    });
    expect(found(d)).toEqual([".scratch/b.md", "docs/a.md"]);
    expect(embedded(lines)).toEqual([pic]);
    expect(list(d, "scripts/make.ts", ["docs/a.md"])).toEqual([]);
    expect(found(d)).toEqual([]); // one content, listed once
  });

  test("a changed and a missing picture are refused; a listed one may move or be copied", () => {
    const d = repo({ ...made, "assets/a.png": png("one") });
    const said = () => checkPublic(d, names)[0]?.what;
    expect(said()).toMatch(/new picture/);
    expect(list(d, "scripts/make.ts", ["./assets/a.png"])).toEqual([]);
    expect(said()).toBeUndefined();
    renameSync(join(d, "assets/a.png"), join(d, "assets/b.png"));
    writeFileSync(join(d, "copy.png"), png("one"));
    expect(said()).toBeUndefined();
    writeFileSync(join(d, "assets/a.png"), png("two"));
    expect(said()).toMatch(/changed/);
    for (const f of ["assets/a.png", "assets/b.png", "copy.png"])
      rmSync(join(d, f));
    expect(said()).toMatch(/gone/);
  });

  test("an SVG's line ends do not count, and what git ignores is not looked at until it is forced in", () => {
    const d = repo({
      ...made,
      ".gitignore": "/.fleet/shots/\n",
      "docs/b.svg": "<svg>\n</svg>\n",
      ".fleet/shots/T1/a.png": png("a"),
    });
    expect(list(d, "a drawing", ["docs/b.svg"])).toEqual([]);
    writeFileSync(join(d, "docs/b.svg"), "<svg>\r\n</svg>\r\n");
    expect(found(d)).toEqual([]);
    spawnSync("git", ["add", "-f", ".fleet/shots/T1/a.png"], { cwd: d });
    expect(found(d)).toEqual([".fleet/shots/T1/a.png"]);
  });

  test("nothing is listed when its words hold a private name, cannot be read, or nobody says what made it", () => {
    const d = repo({ ...made, "assets/a.png": png("one") });
    const pic = ["assets/a.png"];
    expect(list(d, "scripts/make.ts", pic, "Plan of TidePool")).toEqual([
      "real project name in the picture",
    ]);
    expect(list(d, "scripts/make.ts", pic, null)[0]).toMatch(/tesseract/);
    expect(list(d, "scripts/none.ts", pic)[0]).toMatch(/no such file here/);
    expect(list(d, "assets/a.png", pic)[0]).toMatch(/say first/);
    expect(readList(d).pictures).toEqual([]);
    const why = "the program's own word";
    const words = () => "Plan of TidePool";
    expect(listPictures(d, "a drawing", pic, names, words, why)).toEqual([]);
    expect(readList(d).pictures[0]?.names_ok).toBe(why);
  });

  test("the question page is known by its content", () => {
    const page = "docs/qpu/p0.8-test-set.md";
    const d = repo({ ...made, [page]: "made up\n" });
    expect(checkPublic(d, names)[0]?.what).toBe("the private question set");
    expect(list(d, "made-up questions", [page])).toEqual([]);
    expect(found(d)).toEqual([]);
    writeFileSync(join(d, page), "a real question\n");
    expect(found(d)).toEqual([page]);
  });
});

test("the one public check is a part of bun run check, and git ignores .fleet/shots", () => {
  const root = resolve(import.meta.dir, "..");
  const { scripts } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  expect(scripts["check:public"]).toBe("bun scripts/public-names.ts");
  expect(scripts.check).toContain("bun run check:public");
  const ignored = spawnSync(
    "git",
    ["check-ignore", "-q", ".fleet/shots/T0/new.png"],
    { cwd: root, windowsHide: true },
  );
  expect(ignored.status).toBe(0);
  // Every picture here is listed, whatever this machine knows of names.
  expect(checkPublic(root, []).filter((f) => /pictur/.test(f.what))).toEqual(
    [],
  );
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
