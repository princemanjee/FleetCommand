// Task P1.SS2.SH1.T14: a spacedock the program may not read said "not inside a git repository" (FleetView's Tasks
// page on the Mac, for every repository under Documents); it now says the folder cannot be read and why.
import { describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findRepoRoot, folderDenied } from "../src/plan-store.ts";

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
});
