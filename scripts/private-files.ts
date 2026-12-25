// What a publish of the site must never carry (task P24.SS3.SH1.T5): the private question set, and a picture under
// docs/manuals that is not on the commit's own list of made-up ones. scripts/pages-publish.ts asks twice: of the
// commit's tree before anything of it runs, so an old commit that still holds the files is refused, and of the built
// folder before it is staged, so `--no-build` cannot push an old build.
//
// Nor may it carry a private network address, the owner's home folder or first name, or the name of a real machine
// (P24.SS3.SH1.T7): the docs, the site pages and README use made-up ones (studio, workshop-pc, travel-laptop,
// 192.0.2.x, C:\sample). `bun run check:public` runs this file, which asks the same of the checkout.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** The lists a commit may carry: made-up-pictures.json, or public-pictures.json, which takes its place. */
const LISTS = ["scripts/made-up-pictures.json", "scripts/public-pictures.json"];
const QUESTIONS =
  /(^|\/)(p0\.8-test-set\.[^/]+$|p0\.8-test-set\/|qpu-test-set\/)/;
const MANUAL_PICTURE =
  /^docs\/manuals\/.*\.(png|apng|jpe?g|webp|gif|avif|heic|bmp|tiff?|ico|svg|pdf|mp4|m4v|webm|mov)$/i;

/** The files of a commit whose text the site publishes: docs, the site's pages and theme, README, the installers. */
const PUBLISHED =
  /^(docs\/|_data\/|_includes\/|_layouts\/|assets\/|(README|GLOSSARY|index|about|creator)\.md$|_config\.yml$|scripts\/install\.(sh|ps1|cmd)$)/;
const TEXT = /\.(md|html?|ya?ml|json|txt|css|js|xml|svg|sh|ps1|cmd)$/i;
/** Minified libraries are not ours, and their short names would look like machine names. */
const MINIFIED = /\.min\.(js|css)$/i;
/** The About and Creator pages, as written and as built: the owner's public name as author stays on them. */
const AUTHOR_PAGE = /^(about|creator)(\.md|\.html|\/index\.html)$/;
const AUTHOR = /Prince Rehman Manjee/g;
/** The owner's quoted words are never changed, so these quotes pass as they are, as written and as built. */
const OWNER_WORDS = [
  "on this compute ri only see the mac on the mac i can se all the docker containers and the ROG laptop. when i add a machine to the fleet it shuld replicate to every othe rmachine on the fleet.",
  "On the Mac in Docker, one copy restarted by Docker; the PC and ROG reach it over the network they already use",
];

const PRIVATE_TEXT: [RegExp, string][] = [
  // A range such as 100.64.0.0/10 names no machine.
  [
    /(?<![\d.])(10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])(\.\d{1,3}){2})(?![\d/]|\.\d)/,
    "a private network address",
  ],
  [/\b[A-Za-z]:[\\/]+Users[\\/]+princ/i, "the owner's home folder"],
  [/\bprinc(e)?\b/i, "the owner's name"],
  [/\brog\b|mac[- ]?studio/i, "a real machine's name"],
  [/\b(LAPTOP|DESKTOP)-(?=[A-Z]*\d)[A-Z0-9]{7}\b/, "a real machine's name"],
];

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

const names = (repo: string, ...args: string[]) =>
  gitBytes(repo, ...args)
    .toString("utf8")
    .split("\0")
    .filter(Boolean);

const treeOf = (repo: string, commit: string) =>
  names(repo, "ls-tree", "-r", "-z", "--name-only", commit);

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

/** One line for each line of a text file that names something private. */
function privateLines(file: string, read: () => Buffer): string[] {
  if (!TEXT.test(file) || MINIFIED.test(file)) return [];
  return read()
    .toString("utf8")
    .split("\n")
    .flatMap((line, i) => {
      let s = AUTHOR_PAGE.test(file) ? line.replace(AUTHOR, "") : line;
      for (const words of OWNER_WORDS) s = s.replaceAll(words, "");
      const hit = PRIVATE_TEXT.find(([re]) => re.test(s));
      return hit ? [`${file}:${i + 1}: ${hit[1]}`] : [];
    });
}

function problems(
  files: string[],
  listed: Map<string, string>,
  read: (file: string) => Buffer,
  published: (file: string) => boolean,
): string[] {
  return files.flatMap((f) => {
    if (QUESTIONS.test(f)) return [`${f}: the private question set`];
    const text = published(f) ? privateLines(f, () => read(f)) : [];
    if (!MANUAL_PICTURE.test(f)) return text;
    const want = listed.get(f);
    if (want === undefined)
      return [`${f}: a picture not on the list of made-up ones`];
    return want === sha256(read(f))
      ? text
      : [`${f}: a picture changed since it was listed as made up`];
  });
}

/** The private files and lines in a commit's tree, one line each. */
export function privateInCommit(repo: string, commit: string): string[] {
  const tree = treeOf(repo, commit);
  return problems(
    tree,
    listedIn(repo, commit, tree),
    (f) => gitBytes(repo, "show", `${commit}:${f}`),
    (f) => PUBLISHED.test(f),
  );
}

/** The private files and lines in a built site, judged by the list of the commit it is published as. */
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
  return problems(
    files,
    listedIn(repo, commit, treeOf(repo, commit)),
    (f) => readFileSync(join(site, f)),
    () => true,
  );
}

/** The private lines in a checkout: in what git holds there or would add. */
export function privateInTree(repo: string): string[] {
  return names(
    repo,
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  )
    .filter((f) => PUBLISHED.test(f) && existsSync(join(repo, f)))
    .flatMap((f) => privateLines(f, () => readFileSync(join(repo, f))));
}

export const refusal = (what: string, found: string[]) =>
  `${what} holds ${found.length} private file(s); nothing was published. Take them out, use a made-up value, or list a picture that shows only a made-up fleet (docs/what-not-to-commit.md).`;

if (import.meta.main) {
  const found = privateInTree(resolve(import.meta.dir, ".."));
  if (found.length) {
    console.error(`Public check failed: ${found.length} private line(s):`);
    for (const l of found) console.error(`  ${l}`);
    console.error(
      "Use a made-up value: studio, workshop-pc, travel-laptop, 192.0.2.x, C:\\sample. See docs/what-not-to-commit.md.",
    );
    process.exit(1);
  }
  console.log(
    "Public check passed: no private address, folder or machine name.",
  );
}
