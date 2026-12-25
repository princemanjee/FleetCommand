// `fleetctl window check` (task P30.SS2.SH1.T1): the pictures are read, so that a page is not green over a picture of
// another page, text lying over text, or text cut short. The reader is the Mac's own (the Vision framework, through the
// small program in window-check-read.swift, built into the run's folder). On Windows and Linux there is no reader yet:
// the pictures then prove nothing and every page is NOT PROVEN, which the report says.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { mergeRead, type Read } from "../src/window-check-proof.ts";

export interface Reader {
  /** Read these pictures: the file's path → what was read. A picture that could not be read is left out. */
  read(files: string[]): Promise<Map<string, Read>>;
}

/** The reader of this machine, built into `dir`; or why there is none. */
export function pictureReader(dir: string): Reader | { none: string } {
  if (process.platform !== "darwin")
    return {
      none: `there is no text reader on ${process.platform === "win32" ? "Windows" : process.platform === "linux" ? "Linux" : process.platform} yet, so every page is NOT PROVEN here. What is needed: a program that reads a picture and gives each line of text with its box (on Windows the system's own reader, Windows.Media.Ocr; on Linux tesseract), started from dev/window-check-read.ts as the Mac's is`,
    };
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
  return {
    async read(files) {
      const out = new Map<string, Read>();
      // One picture to a reader, six readers at a time: a picture is read three times over (whole and in bands), which
      // takes some seconds, and one bad picture costs only its own.
      const one = async (file: string): Promise<string> => {
        const p = Bun.spawn([bin, file], { stdout: "pipe", stderr: "ignore" });
        const stop = setTimeout(() => p.kill(), 180_000);
        try {
          return await new Response(p.stdout).text();
        } finally {
          clearTimeout(stop);
        }
      };
      for (let i = 0; i < files.length; i += 6) {
        const said = await Promise.all(files.slice(i, i + 6).map(one));
        for (const line of said.join("\n").split("\n")) {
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
                mergeRead({ width: j.width, height: j.height, lines: j.lines }),
              );
          } catch {
            // a line that is not an answer
          }
        }
      }
      return out;
    },
  };
}
