// How the window check and the proof scripts find their programs (ticket G6): as a path this computer can start. Asking
// `sh` for `command -v` gave Git Bash's own form on Windows (/c/...), which Windows cannot start.
import { win32 } from "node:path";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";

export function findProgram(name: string): string | undefined {
  const platform = process.platform as Platform;
  return (
    resolveProgram(name, {
      platform,
      pathEnv: process.env.PATH ?? "",
      isFile: fsIsFile(platform),
    }) ?? undefined
  );
}

/** Git for Windows keeps sh.exe in its `bin` folder; git.exe itself stands one or two folders down from that folder's parent. */
export function shellBesideGit(
  git: string,
  isFile: (path: string) => boolean,
): string | undefined {
  let dir = win32.dirname(git);
  for (let up = 0; up < 2; up++) {
    dir = win32.dirname(dir);
    const sh = win32.join(dir, "bin", "sh.exe");
    if (isFile(sh)) return sh;
  }
  return undefined;
}

/** The sh of this computer: the system's, and on Windows the one that came with git. */
export function gitShell(): string | undefined {
  if (process.platform !== "win32") return "/bin/sh";
  const git = findProgram("git");
  return (git && shellBesideGit(git, fsIsFile("win32"))) || findProgram("sh");
}
