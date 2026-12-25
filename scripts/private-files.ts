// What a publish of the site must never carry (task P24.SS3.SH1.T5): the private question set, and a picture under
// docs/manuals that is not on the commit's own list of made-up ones. scripts/pages-publish.ts asks twice: of the
// commit's tree before anything of it runs, so an old commit that still holds the files is refused, and of the built
// folder before it is staged, so `--no-build` cannot push an old build.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The lists a commit may carry: made-up-pictures.json, or public-pictures.json, which takes its place. */
const LISTS = ["scripts/made-up-pictures.json", "scripts/public-pictures.json"];
const QUESTIONS =
  /(^|\/)(p0\.8-test-set\.[^/]+$|p0\.8-test-set\/|qpu-test-set\/)/;
const MANUAL_PICTURE =
  /^docs\/manuals\/.*\.(png|apng|jpe?g|webp|gif|avif|heic|bmp|tiff?|ico|svg|pdf|mp4|m4v|webm|mov)$/i;

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function gitBytes(repo: string, ...args: string[]): Buffer {
  const r = spawnSync("git", args, {
    cwd: repo,
    maxBuffer: 256 << 20,
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  return r.stdout;
}

const treeOf = (repo: string, commit: string) =>
  gitBytes(repo, "ls-tree", "-r", "-z", "--name-only", commit)
    .toString("utf8")
    .split("\0")
    .filter(Boolean);

function listedIn(repo: string, commit: string, tree: string[]) {
  const by = new Map<string, string>();
  for (const list of LISTS.filter((l) => tree.includes(l))) {
    const j = JSON.parse(
      gitBytes(repo, "show", `${commit}:${list}`).toString("utf8"),
    ) as { pictures?: { file: string; sha256: string }[] };
    for (const p of j.pictures ?? []) by.set(p.file, p.sha256);
  }
  return by;
}

function problems(
  files: string[],
  listed: Map<string, string>,
  read: (file: string) => Buffer,
): string[] {
  return files.flatMap((f) => {
    if (QUESTIONS.test(f)) return [`${f}: the private question set`];
    if (!MANUAL_PICTURE.test(f)) return [];
    const want = listed.get(f);
    if (want === undefined)
      return [`${f}: a picture not on the list of made-up ones`];
    return want === sha256(read(f))
      ? []
      : [`${f}: a picture changed since it was listed as made up`];
  });
}

/** The private files in a commit's tree, one line each. */
export function privateInCommit(repo: string, commit: string): string[] {
  const tree = treeOf(repo, commit);
  return problems(tree, listedIn(repo, commit, tree), (f) =>
    gitBytes(repo, "show", `${commit}:${f}`),
  );
}

/** The private files in a built site, judged by the list of the commit it is published as. */
export function privateInSite(
  repo: string,
  commit: string,
  site: string,
): string[] {
  const files = readdirSync(site, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) =>
      join(e.parentPath, e.name)
        .slice(site.length + 1)
        .replaceAll("\\", "/"),
    );
  return problems(files, listedIn(repo, commit, treeOf(repo, commit)), (f) =>
    readFileSync(join(site, f)),
  );
}

export const refusal = (what: string, found: string[]) =>
  `${what} holds ${found.length} private file(s); nothing was published. Take them out, or list a picture that shows only a made-up fleet (docs/what-not-to-commit.md).`;
