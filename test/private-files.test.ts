// A publish of the site stops when the tree or the built folder holds a private file (task P24.SS3.SH1.T5).
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { REPO_ENV } from "../scripts/pages-publish.ts";
import * as checks from "../scripts/private-files.ts";
import { scratchDir } from "../src/scratch.ts";

// No names of this machine: its account name may be a word of a text below (task P32.SS1.SH2.T42).
const privateInCommit = (repo: string, at: string) =>
  checks.privateInCommit(repo, at, []);
const privateInSite = (repo: string, at: string, site: string) =>
  checks.privateInSite(repo, at, site, []);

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
const sha = (body: string) => createHash("sha256").update(body).digest("hex");
const PIC = "docs/manuals/user/img/a.png";
const PAGE = "docs/qpu/p0.8-test-set.md";
const QUESTION = "| # | Query |\n|---|---|\n| 1 | where is the *map*? |\n";
const LIST = {
  "scripts/public-pictures.json": JSON.stringify({
    pages: [{ file: PAGE, sha256: sha(QUESTION), why: "made up" }],
    pictures: [
      { file: PIC, sha256: sha("made up"), why: "a drawing of nothing" },
    ],
  }),
};

test("a commit is refused for the question set and for a picture that is unlisted or changed, in any folder", () => {
  const d = folder({ ...LIST, [PIC]: "made up", [PAGE]: QUESTION, "a.md": "" });
  expect(privateInCommit(d, commit(d))).toEqual([]);
  put(d, {
    [PIC]: "real",
    "media/b": "GIF89a real",
    [PAGE]: "| 1 | a real question |",
    ".scratch/qpu-test-set/spec.md": "q",
  });
  expect(privateInCommit(d, commit(d))).toEqual([
    ".scratch/qpu-test-set/spec.md: the private question set",
    `${PIC}: picture changed since it was listed in scripts/public-pictures.json`,
    `${PAGE}: the private question set`,
    "media/b: new picture not in scripts/public-pictures.json",
  ]);
});

test("a commit with no list may carry no picture", () => {
  const d = folder({ "a.png": "x" });
  expect(privateInCommit(d, commit(d))).toHaveLength(1);
});

test("a built site is judged too: the made-up question page passes, an old build's real one does not", () => {
  const d = folder({ ...LIST, [PAGE]: QUESTION });
  const at = commit(d);
  const html = PAGE.replace(".md", ".html");
  const old = "qpu/p0.8-test-set.html"; // the page's old address
  const redirect = (more = "") =>
    `<title>Redirecting&hellip;</title><script>location="https://example.com/a"</script><h1>Redirecting&hellip;</h1><a href="https://example.com/a">Click here if you are not redirected.</a>${more}`;
  const row = (q: string) => `<table><td>1</td><td>${q}</td></table>`;
  const site = folder({
    [PIC]: "made up",
    "index.html": "",
    [old]: redirect(),
    "docs/manuals/site/assets/mermaid.min.js": readFileSync(
      // Found as an import is: a fresh copy inside an isolated copy has no packages of its own.
      Bun.resolveSync("mermaid/dist/mermaid.min.js", import.meta.dir),
      "utf8",
    ),
    [html]: row("where is the <em>map</em>?"),
  });
  expect(privateInSite(d, at, site)).toEqual([]);
  const b64 = Buffer.from(`GIF89a${"x".repeat(300)}`).toString("base64");
  put(site, {
    [html]: row("a real question"),
    [old]: redirect("<p>a real question</p>"),
    [PIC]: "real",
    "docs/manuals/site/assets/mermaid.min.js": `x="${b64}"`,
  });
  expect(privateInSite(d, at, site).sort()).toEqual([
    "docs/manuals/site/assets/mermaid.min.js: a picture inside it is not in scripts/public-pictures.json",
    `${PIC}: picture changed since it was listed in scripts/public-pictures.json`,
    `${html}: the private question set`,
    `${old}: the private question set`,
  ]);
});

// P24.SS3.SH1.T7. The values are put together here so that no file holds them as written.
const FIRST = ["Pri", "nce"].join("");
const OLD = [
  `ask ${FIRST} first`,
  `the ${["R", "OG"].join("")} laptop`,
  `on the Mac ${["Stu", "dio"].join("")}`,
  `${["mac", "studio"].join("")}s-mac-studio`,
  `http://${["10", "1", "2", "3"].join(".")}:8095/`,
];
/** The owner's quotation in docs/adr/0012, which the check's list of allowed quotations names. */
const QUOTE = `On the Mac in Docker, one copy restarted by Docker; the PC and ${["R", "OG"].join("")} reach it over the network they already use`;

test("a publish refuses private text in a commit and in the built site; the author and an allowed quotation stand", () => {
  const d = folder({
    ...LIST,
    "docs/a.md": OLD.join("\n"),
    "docs/b.md": `- D6: "${QUOTE}"\nsee test/b49-screen-check-${["r", "og"].join("")}.test.ts`,
    "creator.md": `I am ${FIRST} Rehman Manjee`,
    "src/a.ts": OLD.join("\n"),
  });
  const at = commit(d);
  // A line with two hits is said twice.
  const lines = privateInCommit(d, at).map((l) => l.split(":", 2).join(":"));
  expect([...new Set(lines)]).toEqual(OLD.map((_, i) => `docs/a.md:${i + 1}`));
  const site = folder({
    "creator.html": `${FIRST} Rehman Manjee`,
    "docs/b.html": `<li>D6: “${QUOTE}”</li>`,
    "assets/x.min.js": OLD.join("\n"),
    "docs/a.html": `ok\n${OLD[0]}`,
  });
  expect(privateInSite(d, at, site)).toEqual([
    "docs/a.html:2: the owner's name",
  ]);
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
