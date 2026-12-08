// Task P8.SS1.SH1.T81 (owner, 7 Dec): from Git Bash on the PC, `fleetctl --fleet <mac> answer <id> --root <Mac
// path>` reached the Mac as `--root C:/Program Files/Git/<Mac path>` (Git Bash rewrites a word that looks like a
// POSIX path before fleetctl starts) and the Mac said "not a folder"; only MSYS_NO_PATHCONV=1 got it through.
// `--fleet` now puts such a word back before it goes to the other machine. Pure: no machine, no Git Bash.
import { describe, expect, test } from "bun:test";
import { msysRoots, undoMsysPaths } from "../src/fleets.ts";

// A Mac spacedock's folder (built from its parts: no home path is written into the repository).
const MAC = [
  "",
  "Users",
  "owner",
  "Documents",
  "GitHub",
  "GambitFighters",
].join("/");
const GIT_BASH = {
  MSYSTEM: "MINGW64",
  EXEPATH: String.raw`C:\Program Files\Git\bin`,
  PATH: String.raw`C:\Program Files\Git\mingw64\bin;C:\Program Files\Git\usr\bin;C:\Windows\system32`,
};

describe("P8.SS1.SH1.T81: a Mac path typed in Git Bash reaches the Mac as typed", () => {
  test("Git Bash's install folder is found from EXEPATH and PATH, and only in Git Bash", () => {
    expect(msysRoots(GIT_BASH)).toEqual(["C:/Program Files/Git"]);
    expect(msysRoots({ ...GIT_BASH, MSYSTEM: undefined })).toEqual([]);
  });

  test("the rewritten --root goes back to the Mac path; every other word is untouched", () => {
    const typed = [
      "answer",
      "P1.SS1.SH1.T22.D1",
      "--root",
      `C:/Program Files/Git${MAC}`,
      "--option",
      "1",
      "--words",
      "Unblock it: carry on",
    ];
    expect(undoMsysPaths(typed, GIT_BASH)).toEqual([
      "answer",
      "P1.SS1.SH1.T22.D1",
      "--root",
      MAC,
      "--option",
      "1",
      "--words",
      "Unblock it: carry on",
    ]);
    expect(
      undoMsysPaths(
        [`--root=${String.raw`C:\Program Files\Git`}${MAC}`],
        GIT_BASH,
      ),
    ).toEqual([`--root=${MAC}`]);
  });

  test("a real Windows folder and anything outside Git Bash are left alone", () => {
    const win = ["--root", "W:/Code/Github/FleetCommand"];
    expect(undoMsysPaths(win, GIT_BASH)).toEqual(win);
    const asIs = ["--root", `C:/Program Files/Git${MAC}`];
    expect(undoMsysPaths(asIs, { PATH: GIT_BASH.PATH })).toEqual(asIs);
  });
});
