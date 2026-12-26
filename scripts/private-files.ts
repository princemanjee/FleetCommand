// What a publish of the site must never carry (tasks P24.SS3.SH1.T5 and T6): the private question set, and a picture
// that is not on the commit's own list of made-up ones (scripts/public-pictures.ts, the same code and the same list as
// `bun run check:public`). scripts/pages-publish.ts asks twice: of the commit's tree before anything of it runs, so an
// old commit that still holds the files is refused, and of the built folder before it is staged, so `--no-build`
// cannot push an old build. It asks about text too, by the rules of that check which need no knowledge of this
// machine: private addresses, home folders, the owner's first name and the machines' names (P24.SS3.SH1.T7).
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getFleetHome } from "../src/fleet-home.ts";
import {
  findPublished,
  isPublic,
  namesHere,
  type PrivateName,
  siteExcludes,
} from "./public-names.ts";
import {
  type ListedPage,
  PICTURE_LIST,
  type PublicList,
  pageHash,
  parseList,
  pictureProblem,
  picturesIn,
} from "./public-pictures.ts";

const QUESTIONS =
  /(^|\/)(p0\.8-test-set\.[^/]+$|p0\.8-test-set\/|qpu-test-set\/)/;

/** The private question set's git blobs, every version the history holds: refused under any name. */
const REAL_QUESTIONS = new Set([
  "03848f66d354ba577316cb02c9e42966feb427f9",
  "06ba77481f6ccf7de983421c2675e588573d0519",
  "18631f643f81e129c14d3783a39a09f7d5d85622",
  "2fff90dda2c614ed9d0f2711c5e20302af637218",
  "80a84ec0ce987bf3c25f80b962fc70198ceac115",
  "a1ec5ed75c68c560b13422f9216fb11796bc7bc2",
  "fc39080c429251317105065334d21275204fe8db",
]);

/**
 * The pictures the mermaid library carries in its own code: two blank person icons. The build copies the library into
 * the site; it is in no commit, so the list cannot name them.
 */
const LIBRARY_PICTURES = new Set([
  "a478952c7c693ef3cdef58bcd2dfac5664701a8983aa9c935325790ec000159c",
  "390c3f36e59095c27c3649341364583d33dda4b0e2c6947bd817f2a252a1693a",
]);

function gitBytes(repo: string, args: string[], input?: string): Buffer {
  const r = spawnSync("git", args, {
    cwd: repo,
    input,
    maxBuffer: 1024 << 20,
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  return r.stdout;
}

interface Blob {
  file: string;
  id: string;
  bytes: Buffer;
}

/** Every file of a commit with its bytes, read by one git program. */
function filesOf(repo: string, commit: string): Blob[] {
  const tree = gitBytes(repo, ["ls-tree", "-r", "-z", commit])
    .toString("utf8")
    .split("\0")
    .flatMap((l) => {
      const m = /^(\d+) blob (\w+)\t([\s\S]+)$/.exec(l);
      return m ? [{ id: m[2] as string, file: m[3] as string }] : [];
    });
  const all = gitBytes(
    repo,
    ["cat-file", "--batch"],
    tree.map((t) => `${t.id}\n`).join(""),
  );
  let at = 0;
  return tree.map(({ file, id }) => {
    const end = all.indexOf(10, at);
    const size = Number(all.toString("latin1", at, end).split(" ")[2]);
    const bytes = all.subarray(end + 1, end + 1 + size);
    at = end + 1 + size + 1;
    return { file, id, bytes };
  });
}

/** The words of a page as it is read: no marks, no tags, no character codes. */
const words = (s: string) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&\w+;/g, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** A built page is the made-up one when every cell of its tables stands in the page it was made from. */
function builtFrom(html: string, page: string): boolean {
  const cells = [...html.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) =>
    words(m[1] ?? ""),
  );
  const said = ` ${words(page)} `;
  return cells.length > 0 && cells.every((c) => said.includes(` ${c} `) || !c);
}

/** A page at a doc's old address that only sends the reader on (scripts/site-redirects.ts): it says nothing else. */
const isRedirect = (html: string): boolean =>
  /^(redirecting )+click here if you are not redirected$/.test(
    words(html.replace(/<script>location="[^"<]*"<\/script>/, " ")),
  );

function problems(
  files: { file: string; id?: string; bytes: Buffer }[],
  list: PublicList,
  madeUp: (f: { file: string; bytes: Buffer }) => boolean,
  published: (file: string) => boolean,
  names: PrivateName[],
): string[] {
  return files.flatMap((f) => {
    if (
      (f.id && REAL_QUESTIONS.has(f.id)) ||
      (QUESTIONS.test(f.file) && !madeUp(f))
    )
      return [`${f.file}: the private question set`];
    const bad = picturesIn(f.file, f.bytes).flatMap(
      (p) =>
        (p.inside && LIBRARY_PICTURES.has(p.sha256)
          ? null
          : pictureProblem(p, list.pictures)) ?? [],
    );
    const text = published(f.file)
      ? findPublished(f.file, f.bytes.toString("utf8"), names).map(
          (t) => `${t.file}:${t.line}: ${t.what}`,
        )
      : [];
    return [...[...new Set(bad)].map((what) => `${f.file}: ${what}`), ...text];
  });
}

/** The installers are copied into the built site's root, so their text is published too. */
const INSTALLER = /^scripts\/install\.(sh|ps1|cmd)$/;

const isPage = (pages: ListedPage[], file: string, bytes: Buffer) =>
  pages.some((p) => p.file === file && p.sha256 === pageHash(bytes));

/** The question pages among these files that are not the listed made-up one (`bun run check:public`). */
export const isPrivatePage = (
  file: string,
  bytes: Buffer,
  pages: ListedPage[],
): boolean => QUESTIONS.test(file) && !isPage(pages, file, bytes);

const listOf = (files: Blob[]) =>
  parseList(
    files.find((f) => f.file === PICTURE_LIST)?.bytes.toString("utf8") ?? null,
  );

/** The private files in a commit's tree, one line each. */
export function privateInCommit(
  repo: string,
  commit: string,
  names: PrivateName[] = namesHere(getFleetHome()),
): string[] {
  const files = filesOf(repo, commit);
  const list = listOf(files);
  const config = files.find((f) => f.file === "_config.yml");
  const excluded = siteExcludes(config?.bytes.toString("utf8") ?? "");
  return problems(
    files,
    list,
    (f) => isPage(list.pages, f.file, f.bytes),
    (f) => INSTALLER.test(f) || isPublic(f, excluded),
    names,
  );
}

/** The private files in a built site, judged by the list and the pages of the commit it is published as. */
export function privateInSite(
  repo: string,
  commit: string,
  site: string,
  names: PrivateName[] = namesHere(getFleetHome()),
): string[] {
  const tree = filesOf(repo, commit);
  const list = listOf(tree);
  const files = readdirSync(site, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .map((path) => ({
      file: path.slice(site.length + 1).replaceAll("\\", "/"),
      bytes: readFileSync(path),
    }));
  const madeUp = (f: { file: string; bytes: Buffer }) => {
    if (isPage(list.pages, f.file, f.bytes)) return true;
    if (isRedirect(f.bytes.toString("utf8"))) return true;
    const from = tree.find(
      (t) => t.file === f.file.replace(/\.html$/, ".md") && t.file !== f.file,
    );
    return (
      from !== undefined &&
      isPage(list.pages, from.file, from.bytes) &&
      builtFrom(f.bytes.toString("utf8"), from.bytes.toString("utf8"))
    );
  };
  return problems(files, list, madeUp, () => true, names);
}

export const refusal = (what: string, found: string[]) =>
  `${what} holds ${found.length} private file(s); nothing was published. Take them out, or list a picture that shows only a made-up fleet (docs/what-not-to-commit.md).`;
