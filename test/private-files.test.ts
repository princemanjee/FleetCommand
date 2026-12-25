// A publish of the site stops when the tree or the built folder holds a private file (task P24.SS3.SH1.T5).
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { REPO_ENV } from "../scripts/pages-publish.ts";
import {
  privateInCommit,
  privateInSite,
  privateInTree,
} from "../scripts/private-files.ts";
import { scratchDir } from "../src/scratch.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function put(dir: string, files: Record<string, string>) {
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), body);
  }
}
function folder(files: Record<string, string>): string {
  const d = scratchDir("private-files-");
  dirs.push(d);
  put(d, files);
  return d;
}
function commit(dir: string): string {
  const g = (...a: string[]) => {
    const r = Bun.spawnSync(["git", ...a], { cwd: dir });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  g("init", "--quiet");
  g("add", "--all");
  g("-c", "user.name=t", "-c", "user.email=t@x", "commit", "-qm", "x");
  return g("rev-parse", "HEAD");
}
const list = (file: string, body: string) =>
  JSON.stringify({
    pictures: [
      { file, sha256: createHash("sha256").update(body).digest("hex") },
    ],
  });
const PIC = "docs/manuals/user/img/a.png";

test("a commit is refused for the question set and for a manual's picture that is unlisted or changed", () => {
  for (const name of ["made-up-pictures", "public-pictures"]) {
    const d = folder({
      [PIC]: "made up",
      "docs/manuals/user/README.md": "words",
      "assets/logo.png": "logo",
      [`scripts/${name}.json`]: list(PIC, "made up"),
    });
    expect(privateInCommit(d, commit(d))).toEqual([]);
    put(d, {
      [PIC]: "real",
      "docs/manuals/user/img/b.png": "real",
      "docs/qpu/p0.8-test-set.md": "q",
      ".scratch/qpu-test-set/spec.md": "q",
    });
    expect(privateInCommit(d, commit(d))).toEqual([
      ".scratch/qpu-test-set/spec.md: the private question set",
      `${PIC}: a picture changed since it was listed as made up`,
      "docs/manuals/user/img/b.png: a picture not on the list of made-up ones",
      "docs/qpu/p0.8-test-set.md: the private question set",
    ]);
  }
});

test("a built site is judged too, so an old build is not pushed", () => {
  const d = folder({
    "scripts/made-up-pictures.json": list(PIC, "made up"),
    "a.md": "",
  });
  const at = commit(d);
  const site = folder({ [PIC]: "made up", "index.html": "" });
  expect(privateInSite(d, at, site)).toEqual([]);
  put(site, { "docs/qpu/p0.8-test-set.html": "q", [PIC]: "real" });
  expect(privateInSite(d, at, site).sort()).toEqual([
    `${PIC}: a picture changed since it was listed as made up`,
    "docs/qpu/p0.8-test-set.html: the private question set",
  ]);
});

// P24.SS3.SH1.T7. The values are put together here so that this file holds none of them as written.
const IP = ["10", "1", "2", "3"].join(".");
const FIRST = ["Pri", "nce"].join("");
const AUTHOR = `${FIRST} Rehman Manjee`;
const BAD = [
  `open http://${IP}:8095/`,
  `ssh fleet@${["192", "168", "1", "50"].join(".")}`,
  ["100", "66", "1", "2"].join("."),
  `C:\\\\Users\\\\${["pri", "nc"].join("")}\\\\.claude`,
  `ask ${FIRST} first`,
  `${FIRST.toLowerCase()}-desktop`,
  `the ${["R", "OG"].join("")} laptop`,
  `on the Mac ${["Stu", "dio"].join("")}`,
  `${["mac", "studio"].join("")}s-mac-studio`,
  ["LAPTOP", "AB12CD3"].join("-"),
];

test("private addresses, folders and machine names are refused in the docs, the site pages and README", () => {
  // One repository for every line: a repository each passes the time limit on a loaded machine.
  const all = folder({ "docs/a.md": BAD.join("\n") });
  expect(privateInCommit(all, commit(all)).map((l) => l.split(":")[1])).toEqual(
    BAD.map((_, i) => String(i + 1)),
  );
  const d = folder({
    "docs/a.md": `studio workshop-pc travel-laptop 192.0.2.14 127.0.0.1 100.64.0.0/10 C:\\sample C:\\Users\\<name> ${FIRST.toLowerCase()}manjee`,
    "about.md": `by ${AUTHOR}`,
    "creator.md": `I'm ${AUTHOR}`,
    "src/a.ts": BAD.join("\n"),
  });
  expect(privateInCommit(d, commit(d))).toEqual([]);
  put(d, { "README.md": IP, "_data/a.yml": `by ${AUTHOR}` });
  expect(privateInCommit(d, commit(d))).toEqual([
    "README.md:1: a private network address",
    "_data/a.yml:1: the owner's name",
  ]);
});

test("the built site is searched for them too", () => {
  const d = folder({ "a.md": "" });
  const at = commit(d);
  const site = folder({
    "creator/index.html": AUTHOR,
    "assets/x.min.js": IP,
    "docs/a.html": `ok\n${IP}`,
  });
  expect(privateInSite(d, at, site)).toEqual([
    "docs/a.html:2: a private network address",
  ]);
});

test("the owner's quoted words pass as they are, and nothing else on their line", () => {
  const words = `On the Mac in Docker, one copy restarted by Docker; the PC and ${["R", "OG"].join("")} reach it over the network they already use`;
  const d = folder({ "docs/a.md": `- D6: "${words}"` });
  expect(privateInCommit(d, commit(d))).toEqual([]);
  put(d, { "docs/a.html": `<li>D6: “${words}” at ${IP}</li>` });
  expect(privateInCommit(d, commit(d))).toEqual([
    "docs/a.html:1: a private network address",
  ]);
});

test("this checkout names none of them, which bun run check:public asks", () => {
  expect(privateInTree(resolve(import.meta.dir, ".."))).toEqual([]);
});

test("pages:publish --commit stops with a plain line and builds nothing", () => {
  const d = folder({ "docs/qpu/p0.8-test-set.md": "q" });
  const at = commit(d);
  const r = Bun.spawnSync(
    [
      process.execPath,
      resolve(import.meta.dir, "../scripts/pages-publish.ts"),
      "--here",
      "--dry-run",
      "--commit",
      at,
    ],
    { env: { ...process.env, [REPO_ENV]: d } },
  );
  expect(r.exitCode).toBe(1);
  expect(r.stderr.toString()).toContain(
    "holds 1 private file(s); nothing was published",
  );
  expect(existsSync(join(d, ".fleet/pages/site"))).toBe(false);
});
