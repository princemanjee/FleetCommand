// A publish of the site stops when the tree or the built folder holds a private file (task P24.SS3.SH1.T5).
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { REPO_ENV } from "../scripts/pages-publish.ts";
import { privateInCommit, privateInSite } from "../scripts/private-files.ts";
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
