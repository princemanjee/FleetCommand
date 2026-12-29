// `fleetctl window check` (task P30.SS2.SH1.T1): the pictures are read, so that a page is not green over a picture of
// another page, text lying over text, or text cut short. On a Mac the reader is the system's own (the Vision framework,
// through the small program in window-check-read.swift, built into the run's folder). On Windows and Linux it is RapidOCR,
// a Python package that holds its models itself (window-check-read.py). Without a reader the pictures prove nothing and
// every page is NOT PROVEN, which the report says.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { availableParallelism, freemem } from "node:os";
import { dirname, join } from "node:path";
import { mergeRead, type Read } from "../src/window-check-proof.ts";
import { thisShare } from "./window-check-split.ts";

export interface Reader {
  /**
   * Read these pictures: the file's path → what was read. A picture that could not be read is left out. `scale` reads
   * them at that many times their size.
   */
  read(files: string[], scale?: number): Promise<Map<string, Read>>;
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
 * How many readers to run at once (Windows and Linux). A quarter of the cores, as before; and no more than
 * (free GB - 6) / 4, for one reader takes about 3.3 GB: that is shared by the `halves` of a split run, which each
 * read at the end. Never under 1.
 */
export function readersFor(
  cores: number,
  freeGb: number,
  halves: number,
): number {
  const byCores = Math.floor(cores / 4);
  const byMemory = Math.floor((freeGb - 6) / 4 / Math.max(1, halves));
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
          ),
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
  return readerOf([bin], 6);
}

/**
 * Reads with the program `argv`, a picture to each run of it and `many` runs at a time. A picture with no answer is then
 * read once more, alone: with several readers at once a busy computer left some unanswered.
 */
export function readerOf(argv: string[], many: number): Reader {
  return {
    async read(files, scale = 1) {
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
        const stop = setTimeout(() => p.kill(), 180_000);
        try {
          return await new Response(p.stdout).text();
        } finally {
          clearTimeout(stop);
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
                  lines: j.lines,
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
          for (let f = left.shift(); f !== undefined; f = left.shift())
            take(await one(f));
        }),
      );
      for (const f of files) if (!out.has(f)) take(await one(f));
      return out;
    },
  };
}
