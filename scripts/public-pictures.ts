// The pictures of this public repository (tasks P24.SS3.SH1.T5 and T6): what counts as one, and the one list of those
// that show no real fleet, scripts/public-pictures.json. `bun run check:public` (public-names.ts) and the publish
// (private-files.ts) both ask here.
//
// A picture is known by its first bytes, whatever its name or folder, and also when it stands as base64 in a text file.
// The list knows it by the SHA-256 of its content, so a copy or a new name needs no second entry and a real picture
// under a listed name is refused. A program cannot tell a real fleet from a made-up one: somebody looks first.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { constants, gunzipSync } from "node:zlib";

export const PICTURE_LIST = "scripts/public-pictures.json";

export interface Listed {
  file: string;
  sha256: string;
  /** The file in this repository that made it, or that says where drawn art came from. */
  made_by?: string;
  /** Why it may be public, when no file here made it. */
  why?: string;
  /** How its drawn words were read when it was listed: `tesseract` or `text` (an SVG). */
  words?: string;
  /** Why the machine or project names drawn in it may stand (`--names-ok`). */
  names_ok?: string;
}

/** A page known by its content: the made-up question page, whose name the real one had. */
export interface ListedPage {
  file: string;
  sha256: string;
  why: string;
}

const NAMED =
  /\.(a?png|jpe?g|jfif|jxl|jp2|webp|gif|avif|hei[cf]|ico|cur|icns|bmp|tiff?|psd|svgz?|pdf|mp4|m4v|mov|webm|mkv|avi)$/i;

/** The start of what a gzip file holds: enough to know a picture by. Nothing when it cannot be read. */
function unzipped(b: Buffer): Buffer {
  try {
    return gunzipSync(b.subarray(0, 65_536), {
      finishFlush: constants.Z_SYNC_FLUSH,
    }).subarray(0, 65_536);
  } catch {
    return Buffer.alloc(0);
  }
}

/** What a file is by its first bytes, or null when it is no picture, film or PDF. */
export function pictureKind(b: Buffer): string | null {
  const at = (from: number, to: number) => b.toString("latin1", from, to);
  if (at(0, 2) === "\x1f\x8b") {
    const inner = pictureKind(unzipped(b));
    return inner && `gzipped ${inner}`;
  }
  if (at(0, 4) === "\x89PNG") return "png";
  if (at(0, 3) === "\xff\xd8\xff") return "jpeg";
  if (at(0, 4) === "GIF8") return "gif";
  if (at(0, 4) === "RIFF" && /^(WEBP|AVI )$/.test(at(8, 12)))
    return at(8, 12) === "WEBP" ? "webp" : "avi";
  if (at(4, 8) === "ftyp") return "film"; // mp4, mov, avif, heic
  if (["II*\0", "MM\0*", "II+\0", "MM\0+"].includes(at(0, 4))) return "tiff";
  if (at(0, 2) === "\xff\x0a" || at(4, 8) === "JXL ") return "jxl";
  if (at(0, 6) === "\0\0\0\x0cjP") return "jp2";
  if (at(0, 4) === "\x1aE\xdf\xa3") return "webm";
  if (at(0, 4) === "8BPS") return "psd";
  if (at(0, 4) === "icns") return "icns";
  if (["\0\0\x01\0", "\0\0\x02\0"].includes(at(0, 4)) && b[4] && b[5] === 0)
    return "ico";
  if (
    at(0, 2) === "BM" &&
    b.length > 18 &&
    [12, 40, 52, 56, 64, 108, 124].includes(b.readUInt32LE(14))
  )
    return "bmp";
  const start = at(0, 1024);
  if (start.includes("%PDF-")) return "pdf";
  if (
    /^(?:\xef\xbb\xbf)?\s*(?:<\?xml[^>]*>\s*|<!DOCTYPE svg[^>]*>\s*|<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(
      start,
    )
  )
    return "svg";
  return null;
}

export const isPicture = (file: string, bytes: Buffer): boolean =>
  NAMED.test(file) || pictureKind(bytes) !== null;

export const sha256 = (b: Buffer | string): string =>
  createHash("sha256").update(b).digest("hex");

/** A picture's SHA-256. An SVG is text, so its line ends do not count. */
export const pictureHash = (b: Buffer): string =>
  sha256(
    pictureKind(b) === "svg" ? b.toString("utf8").replace(/\r\n/g, "\n") : b,
  );

/** A page's SHA-256; its line ends do not count. */
export const pageHash = (b: Buffer): string =>
  sha256(b.toString("utf8").replace(/\r\n/g, "\n"));

/** How the first bytes of each kind look as base64. */
const BASE64 =
  /(?<![A-Za-z0-9+/])(?:iVBORw0KGgo|\/9j\/|R0lGOD|UklGR|SUkq|TU0AK|JVBERi|PHN2Zy|PD94bWwg|GkXfo|OEJQU|\/wo|Qk[0-3A-Za-z]|AAA[A-Za-z0-9+/]{3}(?:Z0eX|BmdHlw|GZ0eX|Zmd)|AAAADEpYTC|AAAADGpQ|AAAB)[A-Za-z0-9+/]{16,}={0,2}/g;

/** Smaller than this it can show nobody's fleet (a test's one-pixel picture). */
const SMALLEST = 200;

/** The pictures that stand as base64 in a text, also when it is broken over lines. */
export function embedded(text: string): Buffer[] {
  const out: Buffer[] = [];
  let past = 0;
  for (const m of text.matchAll(BASE64)) {
    if (m.index < past) continue;
    let run = m[0];
    past = m.index + run.length;
    for (;;) {
      const next = /^[ \t]*\\?\r?\n[ \t>"']*([A-Za-z0-9+/]{4,}={0,2})/.exec(
        text.slice(past, past + 20_000),
      );
      if (!next || run.endsWith("=")) break;
      run += next[1];
      past += next[0].length;
    }
    const bytes = Buffer.from(run, "base64");
    if (bytes.length >= SMALLEST && pictureKind(bytes)) out.push(bytes);
  }
  return out;
}

export interface Found {
  file: string;
  sha256: string;
  bytes: Buffer;
  /** It stands as base64 in this text file. */
  inside: boolean;
}

/** The pictures in one file: the file itself, or those a text holds. */
export function picturesIn(file: string, bytes: Buffer): Found[] {
  const found = (b: Buffer, inside: boolean) => ({
    file,
    sha256: pictureHash(b),
    bytes: b,
    inside,
  });
  if (isPicture(file, bytes)) return [found(bytes, false)];
  if (bytes.subarray(0, 8000).includes(0)) return []; // a program or a font
  return embedded(bytes.toString("latin1")).map((b) => found(b, true));
}

export interface PublicList {
  pictures: Listed[];
  pages: ListedPage[];
}

export function parseList(text: string | null): PublicList {
  try {
    const j = JSON.parse(text ?? "") as Partial<PublicList>;
    return {
      pictures: Array.isArray(j.pictures) ? j.pictures : [],
      pages: Array.isArray(j.pages) ? j.pages : [],
    };
  } catch {
    return { pictures: [], pages: [] };
  }
}

export const readList = (root: string): PublicList => {
  const path = join(root, PICTURE_LIST);
  return parseList(existsSync(path) ? readFileSync(path, "utf8") : null);
};

export function writeList(root: string, list: PublicList): void {
  const by = (a: { file: string }, b: { file: string }) =>
    a.file < b.file ? -1 : 1;
  writeFileSync(
    join(root, PICTURE_LIST),
    `${JSON.stringify(
      {
        about:
          "Every picture in this public repository, known by its content, and what made it or why it may be public. Written by: bun scripts/public-names.ts --list <maker, or why> <picture>...",
        pages: [...list.pages].sort(by),
        pictures: [...list.pictures].sort(by),
      },
      null,
      2,
    )}\n`,
  );
}

/** Why a picture may not be here, or null when the list knows its content. */
export function pictureProblem(p: Found, listed: Listed[]): string | null {
  if (listed.some((l) => l.sha256 === p.sha256)) return null;
  if (p.inside) return `a picture inside it is not in ${PICTURE_LIST}`;
  return listed.some((l) => l.file === p.file)
    ? `picture changed since it was listed in ${PICTURE_LIST}`
    : `new picture not in ${PICTURE_LIST}`;
}
