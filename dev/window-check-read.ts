// `fleetctl window check` (task P30.SS2.SH1.T1): the pictures are read, so that a page is not green over a picture of
// another page, text lying over text, or text cut short. The reader is the Mac's own (the Vision framework, through the
// small program in window-check-read.swift, built into the run's folder). On Windows and Linux there is no reader yet:
// the pictures then prove nothing and every page is NOT PROVEN, which the report says.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Read } from "../src/window-check-proof.ts";

export interface Reader {
  /** Read these pictures: the file's path → what was read. A picture that could not be read is left out. */
  read(files: string[]): Map<string, Read>;
}

/** The reader of this machine, built into `dir`; or why there is none. */
export function pictureReader(dir: string): Reader | { none: string } {
  if (process.platform !== "darwin")
    return { none: `no text reader on ${process.platform} yet` };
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
    read(files) {
      const out = new Map<string, Read>();
      // A few at a time: one call's answer stays small, and one bad picture costs only its own.
      for (let i = 0; i < files.length; i += 12) {
        const r = spawnSync(bin, files.slice(i, i + 12), {
          encoding: "utf8",
          timeout: 120_000,
          maxBuffer: 64 * 1024 * 1024,
        });
        for (const line of (r.stdout ?? "").split("\n")) {
          if (!line.trim()) continue;
          try {
            const j = JSON.parse(line) as Read & {
              file: string;
              error?: string;
            };
            if (j.error === undefined && Array.isArray(j.lines))
              out.set(j.file, {
                width: j.width,
                height: j.height,
                lines: j.lines,
              });
          } catch {
            // a line that is not an answer
          }
        }
      }
      return out;
    },
  };
}
