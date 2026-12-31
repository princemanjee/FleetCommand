// Throwaway (task P32.SS1.SH2.T13): fails on Windows only, to see the done report refused. Never merged.
import { expect, test } from "bun:test";

test("throwaway: fails on Windows only", () => {
  expect(process.platform).not.toBe("win32");
});
