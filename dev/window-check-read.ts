// `fleetctl window check` (task P30.SS2.SH1.T1): the pictures are read, so that a page is not green over a picture of
// another page, text lying over text, or text cut short. On a Mac the reader is the system's own (the Vision framework,
// through the small program in window-check-read.swift, built into the run's folder). On Windows and Linux it is RapidOCR,
// a Python package that holds its models itself (window-check-read.py). Without a reader the pictures prove nothing and
// every page is NOT PROVEN, which the report says.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { availableParallelism, freemem } from "node:os";
import { dirname, join } from "node:path";
import { type Capture, missedFew, type PageSpec } from "../src/window-check.ts";
import { mergeRead, type Read } from "../src/window-check-proof.ts";
import type { PagePart } from "../src/window-check-whole.ts";
import { thisShare } from "./window-check-split.ts";

/**
 * How a long page is scrolled after its first picture, a picture after each (mods/fleet-view/palette.js). From its top
 * down, for each picture is held against the one before it (movedBy). Three pictures hold a page of nearly three windows.
 */
export const SCROLLS = ["fleet-view.page:middle", "fleet-view.page:bottom"];

/**
 * The further pictures of a page that is longer than the window. A hidden window draws only when a picture is asked for:
 * the first one after a scroll makes it draw, and is thrown away. The page is left at its top again.
 */
export async function takeParts(o: {
  /** The page's first picture ("dashboard-10s.png"): the further ones are "dashboard-10s-part2.png" and so on. */
  picture: string;
  run: (command: string) => void;
  /** Ask for a picture that is thrown away. */
  draw: () => void;
  /** Take a picture under this name; its file is "" where there is none or it was withheld. */
  take: (
    file: string,
  ) => Promise<{ picture: string; parts: { part: string; words: string[] }[] }>;
  sleep: (ms: number) => Promise<unknown>;
  /**
   * Fold the chat, so that the page has its room too, or open it again. False: it could not be done. Left out: no part of
   * the page is wider than its place (src/window-check-whole.ts WIDE_PAGES).
   */
  chat?: (to: "fold" | "open") => Promise<boolean>;
}): Promise<PagePart[]> {
  const out: PagePart[] = [];
  // No first picture, or one that was withheld for what it showed: no further one either.
  if (o.picture === "") return out;
  const go = async (command: string) => {
    o.run(command);
    o.draw();
    await o.sleep(1000);
  };
  let n = 1;
  const keep = async (wide?: true) => {
    const shot = await o.take(o.picture.replace(/\.png$/, `-part${++n}.png`));
    if (shot.picture !== "")
      out.push({
        picture: shot.picture,
        words: shot.parts.find((p) => p.part.startsWith("view"))?.words ?? [],
        ...(wide ? { wide } : {}),
      });
  };
  for (const command of SCROLLS) {
    await go(command);
    await keep();
  }
  // At the page's bottom, where the Plan's board stands.
  if (o.chat && (await o.chat("fold"))) {
    await keep(true);
    await o.chat("open");
  }
  await go("fleet-view.page:top");
  return out;
}

/**
 * Read those pictures. One that `doubtful` says shows a cut or covered text is read at the other sizes too. Gives the
 * names of the pictures that could not be read.
 */
export async function readParts(
  reader: Reader,
  /** The file of a picture, by its name. */
  file: (picture: string) => string,
  parts: { part: PagePart; doubtful: (read: Read) => boolean }[],
  /** A line for each part as its reading ends, so that a slow reading can be told from a hung one. */
  say?: (line: string) => void,
  /** Ends the reading: what was read by then is kept, and the rest is named. */
  stop?: AbortSignal,
): Promise<string[]> {
  let n = 0;
  const read = await reader.read(
    parts.map((p) => file(p.part.picture)),
    1,
    (f, ms, ok) =>
      say?.(
        `part ${++n} of ${parts.length}: ${f.split(/[\\/]/).pop()} ${ok ? "read" : "NOT read"} in ${Math.round(ms / 1000)} s`,
      ),
    stop,
  );
  for (const { part } of parts) {
    const r = read.get(file(part.picture));
    if (r) part.read = r;
  }
  const again = parts.filter((p) => p.part.read && p.doubtful(p.part.read));
  for (const scale of again.length > 0 && !stop?.aborted ? LOOK_AGAIN : []) {
    const more = await reader.read(
      again.map((p) => file(p.part.picture)),
      scale,
      undefined,
      stop,
    );
    for (const { part } of again) {
      const r = more.get(file(part.picture));
      if (r) part.again = [...(part.again ?? []), r];
    }
  }
  // A size that could not be read leaves no second look, and every finding stands.
  for (const { part } of again)
    if (part.again?.length !== LOOK_AGAIN.length) delete part.again;
  return parts.filter((p) => !p.part.read).map((p) => p.part.picture);
}

/**
 * Read once more, at the sizes of a second look, the pictures in which the reader missed one or two texts of a part: small
 * letters that it cannot read at the picture's own size it reads in a larger one. A long page's texts are judged over all
 * its pictures, so its further ones are read again with the first. Comes last, when all were read at their own size. Gives
 * the names of the pictures it read again.
 */
export async function readMissed(
  reader: Pick<Reader, "read">,
  /** The file of a picture, by its name. */
  file: (picture: string) => string,
  shots: { spec: PageSpec; capture: Capture }[],
  /** Ends the reading. */
  stop?: AbortSignal,
): Promise<string[]> {
  const left = shots
    .filter(({ spec, capture }) => capture.read && missedFew(spec, capture))
    .flatMap(({ capture }) => [capture, ...(capture.rest ?? [])])
    .filter((p) => p.read && p.again === undefined);
  const again = left.map((): Read[] => []);
  for (const scale of left.length > 0 ? LOOK_AGAIN : []) {
    if (stop?.aborted) break;
    const more = await reader.read(
      left.map((p) => file(p.picture)),
      scale,
      undefined,
      stop,
    );
    left.forEach((p, i) => {
      const r = more.get(file(p.picture));
      if (r) again[i]?.push(r);
    });
  }
  // A size that could not be read leaves no second look, and the text stays missed.
  left.forEach((p, i) => {
    if (again[i]?.length === LOOK_AGAIN.length) p.again = again[i];
  });
  return left.map((p) => p.picture);
}

export interface Reader {
  /**
   * Read these pictures: the file's path → what was read. A picture that could not be read is left out. `scale` reads
   * them at that many times their size.
   */
  read(
    files: string[],
    scale?: number,
    /** Called as each picture's reading ends: its file, the milliseconds it took, whether it was read. */
    each?: (file: string, ms: number, read: boolean) => void,
    /** Ends the reading: the readers at work are ended, no picture is begun, and what was read is given. */
    stop?: AbortSignal,
  ): Promise<Map<string, Read>>;
  /** How many pictures it reads at once (for the time a reading has, readLimitMs). */
  readers?: number;
  /** The longest one picture may take before its reader is ended. */
  pictureMs?: number;
}

/**
 * The longest one picture may take before its reader is ended. The Mac's reader takes a few seconds. The Python reader
 * took 56 to 71 s for one picture of the ROG alone (2850 by 1650, the screen at 150 %), 100 to 136 s with four at once,
 * up to 231 s with eight, and 170 s and more while the computer was busy: at 180 s most were ended unread (30 Dec 2026).
 */
export const PICTURE_LIMIT_MS = { mac: 180_000, python: 600_000 };

/** The least time a reading has. */
const READ_FLOOR_MS = 900_000;
/** What one picture is given in the time of a whole reading: about what the ROG took with the computer busy. */
const PICTURE_SHARE_MS = 180_000;

/**
 * The time a reading of `pictures` pictures has, with `readers` at once: each reader's share at PICTURE_SHARE_MS a
 * picture, and as much again for the second try of a picture with no answer, which is read alone. Never under 900 s.
 * It is the limit for a reader that hangs, not the time a reading is expected to take.
 */
export function readLimitMs(pictures: number, readers: number): number {
  const each = Math.ceil(pictures / Math.max(1, readers));
  return Math.max(READ_FLOOR_MS, each * PICTURE_SHARE_MS + PICTURE_SHARE_MS);
}

/**
 * The Pythons to try, first first. On Windows the one set up for this reader (FleetCommandReader under the local
 * app-data folder) comes before `python` and `py -3`; PATH is not touched.
 */
export function pythonsToTry(
  platform: string,
  localAppData: string | undefined,
  appData?: string,
): string[][] {
  if (platform !== "win32") return [["python3"]];
  // Inside the check the run's own LOCALAPPDATA is the throwaway fleet's; the real roaming folder (APPDATA) still
  // points at the person's, and the local one lies beside it.
  const folders = [
    localAppData,
    appData ? join(dirname(appData), "Local") : undefined,
  ].filter((f, i, all): f is string => !!f && all.indexOf(f) === i);
  const own = folders.map((f) => [join(f, "FleetCommandReader", "python.exe")]);
  return [...own, ["python"], ["py", "-3"]];
}

/** The sizes of a second look (src/window-check-proof.ts secondLook). One alone read a cut text as whole now and then. */
export const LOOK_AGAIN = [1.25, 1.5];

/** The Python that has the reader's package, with the reader's file: ready to be given pictures. Or why there is none. */
function pythonReader(): string[] | { none: string } {
  const file = join(import.meta.dir, "window-check-read.py");
  for (const python of pythonsToTry(
    process.platform,
    process.env.LOCALAPPDATA,
    process.env.APPDATA,
  )) {
    const [cmd, ...pre] = python as [string, ...string[]];
    // With no picture named it loads its models and says "ready".
    const r = spawnSync(cmd, [...pre, file], {
      encoding: "utf8",
      timeout: 60_000,
      windowsHide: true,
    });
    if (r.status === 0 && r.stdout.trim() === "ready")
      return [cmd, ...pre, file];
  }
  return {
    none: "there is no text reader on this computer, so every page is NOT PROVEN here. What is needed: Python 3 with the package rapidocr_onnxruntime (pip install rapidocr_onnxruntime)",
  };
}

/**
 * How many readers to run at once (Windows and Linux). A quarter of the cores, and no more than (free GB - 6) /
 * `readerGb`, for one reader takes about 3.3 GB (4 is given it): both are shared by the `halves` of a split run, which
 * each read at the end. On Windows one took 1.7 to 2 GB (the ROG, 30 Dec 2026), and 2 is given it. Eight at once there
 * were hardly quicker than four (29 s a picture against 35) and, with other checks beside them, ran the computer out of
 * memory. Never under 1.
 */
export function readersFor(
  cores: number,
  freeGb: number,
  halves: number,
  readerGb = 4,
): number {
  const share = Math.max(1, halves);
  const byCores = Math.floor(cores / 4 / share);
  const byMemory = Math.floor((freeGb - 6) / readerGb / share);
  return Math.max(1, Math.min(byCores, byMemory));
}

/** The reader of this machine, built into `dir`; or why there is none. */
export function pictureReader(dir: string): Reader | { none: string } {
  if (process.platform !== "darwin") {
    const argv = pythonReader();
    // Two threads to a reader (window-check-read.py), and half the computer's left for its other work.
    return "none" in argv
      ? argv
      : readerOf(
          argv,
          readersFor(
            availableParallelism(),
            freemem() / 1024 ** 3,
            thisShare()?.of ?? 1,
            process.platform === "win32" ? 2 : 4,
          ),
          { pictureMs: PICTURE_LIMIT_MS.python },
        );
  }
  const bin = join(dir, "read-picture");
  if (!existsSync(bin)) {
    const made = spawnSync(
      "swiftc",
      ["-O", join(import.meta.dir, "window-check-read.swift"), "-o", bin],
      { encoding: "utf8", timeout: 180_000 },
    );
    if (made.status !== 0 || !existsSync(bin))
      return {
        none: `the text reader could not be built: ${(made.stderr || made.error?.message || "swiftc failed").trim().split("\n")[0]}`,
      };
  }
  return readerOf([bin], 6, { pictureMs: PICTURE_LIMIT_MS.mac });
}

/**
 * The window's slashed zero is read as the letter Q where it stands alone behind a sign ("+Q vs previous 7d"), and the
 * text was then "not in the picture". No text of the window has a lone Q there.
 */
const zeros = (text: string): string =>
  text.replace(/(?<![\p{L}\p{N}])([+~$−-])Q(?![\p{L}\p{N}])/gu, "$10");

/**
 * Reads with the program `argv`, a picture to each run of it and `many` runs at a time. A picture with no answer is then
 * read once more, alone: with several readers at once a busy computer left some unanswered. A run that has not answered
 * in `pictureMs` (180 s if not given) is ended.
 */
export function readerOf(
  argv: string[],
  many: number,
  o: { pictureMs?: number } = {},
): Reader {
  const pictureMs = o.pictureMs ?? PICTURE_LIMIT_MS.mac;
  return {
    readers: many,
    pictureMs,
    async read(files, scale = 1, each, stop) {
      const how = scale === 1 ? [] : ["--scale", String(scale)];
      const out = new Map<string, Read>();
      // One picture to a reader, some readers at a time: a picture is read more than once (whole and in pieces), which
      // takes some seconds, and one bad picture costs only its own.
      const one = async (file: string): Promise<string> => {
        const p = Bun.spawn([...argv, ...how, file], {
          stdout: "pipe",
          stderr: "ignore",
          windowsHide: true,
        });
        const end = () => p.kill();
        const late = setTimeout(end, pictureMs);
        stop?.addEventListener("abort", end);
        try {
          return await new Response(p.stdout).text();
        } finally {
          clearTimeout(late);
          stop?.removeEventListener("abort", end);
        }
      };
      const take = (said: string) => {
        for (const line of said.split("\n")) {
          if (!line.trim()) continue;
          try {
            const j = JSON.parse(line) as Read & {
              file: string;
              error?: string;
            };
            if (j.error === undefined && Array.isArray(j.lines))
              // The reader's three readings of the picture, joined into one.
              out.set(
                j.file,
                mergeRead({
                  width: j.width,
                  height: j.height,
                  lines: j.lines.map((l) => ({ ...l, text: zeros(l.text) })),
                }),
              );
          } catch {
            // a line that is not an answer
          }
        }
      };
      const left = [...files];
      await Promise.all(
        Array.from({ length: many }, async () => {
          for (
            let f = stop?.aborted ? undefined : left.shift();
            f !== undefined;
            f = stop?.aborted ? undefined : left.shift()
          ) {
            const began = Date.now();
            take(await one(f));
            each?.(f, Date.now() - began, out.has(f));
          }
        }),
      );
      for (const f of files)
        if (!out.has(f) && !stop?.aborted) {
          const began = Date.now();
          take(await one(f));
          each?.(f, Date.now() - began, out.has(f));
        }
      return out;
    },
  };
}
