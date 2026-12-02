// Task P1.SS2.SH1.T14: a spacedock the program may not read said "not inside a git repository" (FleetView's Tasks
// page on the Mac, for every repository under Documents); it now says the folder cannot be read and why.
import { describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listBerths } from "../src/berth.ts";
import { findRepoRoot, folderDenied, folderKind } from "../src/plan-store.ts";
import { resolveSpacedock } from "../src/report.ts";

const canDeny = process.platform !== "win32" && process.getuid?.() !== 0;

describe("a folder this program may not read (task P1.SS2.SH1.T14)", () => {
  it.skipIf(!canDeny)(
    "says it cannot read the folder, and on a Mac where to allow it",
    () => {
      const root = mkdtempSync(join(tmpdir(), "fc-denied-"));
      const dir = join(root, "repo");
      mkdirSync(dir);
      chmodSync(dir, 0o000);
      try {
        expect(folderDenied(dir)).toBe("EACCES");
        expect(() => findRepoRoot(dir, { platform: "darwin" })).toThrow(
          `cannot read ${dir}: this program is not allowed into the folder (EACCES); macOS keeps Documents`,
        );
        expect(() => findRepoRoot(dir, { platform: "darwin" })).toThrow(
          "System Settings > Privacy & Security > Files and Folders",
        );
        expect(() => findRepoRoot(dir, { platform: "linux" })).toThrow(
          /not allowed into the folder \(EACCES\)$/,
        );
      } finally {
        chmodSync(dir, 0o755);
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("a readable folder outside any repository still says so", () => {
    const root = mkdtempSync(join(tmpdir(), "fc-norepo-"));
    try {
      expect(folderDenied(root)).toBeNull();
      expect(() => findRepoRoot(root)).toThrow(
        `not inside a git repository: ${root}`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Bug B28: FleetView on the Mac read `not a folder: /Users/macstudio/Documents/GitHub/wipEout`, a folder that is
  // there. macOS refused the look-up itself (EPERM), not only the listing, so the first check said "not a folder".
  // A folder under one this program may not enter is refused the same way (EACCES) on any POSIX system.
  it.skipIf(!canDeny)(
    "a folder whose look-up is refused says it cannot be read, never that it is not a folder",
    () => {
      const root = mkdtempSync(join(tmpdir(), "fc-denied-"));
      const parent = join(root, "Documents");
      const dir = join(parent, "wipEout");
      mkdirSync(dir, { recursive: true });
      chmodSync(parent, 0o000);
      try {
        expect(folderKind(dir)).toBe("EACCES");
        const want = `cannot read ${dir}: this program is not allowed into the folder (EACCES); macOS keeps Documents`;
        expect(() => findRepoRoot(dir, { platform: "darwin" })).toThrow(want);
        expect(() => listBerths(dir, { platform: "darwin" })).toThrow(want);
        expect(() => resolveSpacedock(dir, "darwin")).toThrow(want);
      } finally {
        chmodSync(parent, 0o755);
        rmSync(root, { recursive: true, force: true });
      }
      expect(folderKind(dir)).toBe("missing");
      expect(() => findRepoRoot(dir)).toThrow(`not a folder: ${dir}`);
    },
  );
});
