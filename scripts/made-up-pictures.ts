// `bun run check:public`: no picture of a real fleet reaches the public repository (task P24.SS3.SH1.T5).
//
// Every picture under docs/, .scratch/ and .fleet/shots/ that git holds or would add must be on the list
// scripts/made-up-pictures.json, with its SHA-256 and why it may be public: a made-up fleet, a drawing, an empty
// window. A picture that is new, or changed since it was listed, is refused. A program cannot tell a real fleet from
// a made-up one, so a person or agent looks at the picture edge to edge first and then lists it:
//   bun scripts/made-up-pictures.ts --list "<why it may be public>" <picture>...
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const PICTURE_LIST = "scripts/made-up-pictures.json";

const WATCHED = /^(docs|\.scratch|\.fleet\/shots)\//;
const PICTURE =
  /\.(png|apng|jpe?g|webp|gif|avif|heic|bmp|tiff?|ico|svg|pdf|mp4|m4v|webm|mov)$/i;

export interface Listed {
  file: string;
  sha256: string;
  why: string;
}

export const isWatched = (file: string): boolean =>
  WATCHED.test(file) && PICTURE.test(file);

/** A picture's SHA-256. An SVG is text, so its line ends do not count. */
export function pictureHash(file: string, bytes: Buffer): string {
  const body = /\.svg$/i.test(file)
    ? bytes.toString("utf8").replace(/\r\n/g, "\n")
    : bytes;
  return createHash("sha256").update(body).digest("hex");
}

/** The watched pictures git holds or would add. One that git ignores cannot be committed, so it is left out. */
export function watchedPictures(root: string): string[] {
  const r = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 << 20, windowsHide: true },
  );
  if (r.status !== 0) throw new Error(`git ls-files: ${r.stderr}`);
  return [...new Set(r.stdout.split("\0"))]
    .filter((f) => isWatched(f) && existsSync(join(root, f)))
    .sort();
}

export function readList(root: string): Listed[] {
  const path = join(root, PICTURE_LIST);
  if (!existsSync(path)) return [];
  return (JSON.parse(readFileSync(path, "utf8")) as { pictures: Listed[] })
    .pictures;
}

const hashOf = (root: string, file: string) =>
  pictureHash(file, readFileSync(join(root, file)));

/** One line for each picture that may not be committed as it is. */
export function checkPictures(root: string): string[] {
  const listed = new Map(readList(root).map((l) => [l.file, l]));
  const out: string[] = [];
  for (const file of watchedPictures(root)) {
    const l = listed.get(file);
    if (!l?.why) out.push(`${file}: not on the list of made-up pictures`);
    else if (l.sha256 !== hashOf(root, file))
      out.push(`${file}: changed since it was listed`);
  }
  return out;
}

/** Puts these pictures on the list and drops the entries whose picture is gone. */
export function listPictures(root: string, why: string, files: string[]): void {
  if (!why.trim() || existsSync(join(root, why)))
    throw new Error("say first why the pictures may be public");
  const by = new Map(
    readList(root)
      .filter((l) => existsSync(join(root, l.file)))
      .map((l) => [l.file, l]),
  );
  for (const given of files) {
    const file = given.replace(/\\/g, "/").replace(/^\.\//, "");
    if (!isWatched(file) || !existsSync(join(root, file)))
      throw new Error(`${given}: no picture under docs, .scratch or shots`);
    by.set(file, { file, sha256: hashOf(root, file), why });
  }
  const pictures = [...by.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
  const about =
    "The pictures under docs/, .scratch/ and .fleet/shots/ that show no real fleet. Written by: bun scripts/made-up-pictures.ts --list <why> <picture>...";
  writeFileSync(
    join(root, PICTURE_LIST),
    `${JSON.stringify({ about, pictures }, null, 2)}\n`,
  );
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const args = process.argv.slice(2);
  if (args[0] === "--list") {
    listPictures(root, args[1] ?? "", args.slice(2));
    console.log(`listed in ${PICTURE_LIST}`);
  }
  const bad = checkPictures(root);
  if (bad.length) {
    console.error(
      `Public check failed: ${bad.length} picture(s) may show the real fleet:`,
    );
    for (const l of bad) console.error(`  ${l}`);
    console.error(
      'This repository is public. Remove the picture; or, when it shows only a made-up fleet or a drawing, look at it edge to edge and list it: bun scripts/made-up-pictures.ts --list "<why>" <picture>... See docs/what-not-to-commit.md.',
    );
    process.exit(1);
  }
  console.log("Public check passed: every picture is on the made-up list.");
}
