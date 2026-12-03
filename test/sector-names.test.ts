// ADR 0003: a Sector is named by its herdr-core machine name; the merge guard's Sectors are a list.
// The same command in PowerShell and zsh: bun test test/sector-names.test.ts
import { expect, test } from "bun:test";
import {
  localSectorName,
  pairedSectors,
  sectorOf,
  sectorOsOf,
} from "../src/sector-names.ts";

test("Windows and macOS keep their built-in names when nothing is set", () => {
  expect(localSectorName({ platform: "win32", settings: null })).toBe(
    "windows",
  );
  expect(
    localSectorName({ platform: "darwin", settings: { name: "studio" } }),
  ).toBe("macos");
  expect(sectorOf("linux")).toBeNull();
});

test("a Linux machine is named by the sector setting, else the fleet name, else the host", () => {
  expect(
    localSectorName({
      platform: "linux",
      settings: { sector: "fc-ubuntu", name: "other" },
    }),
  ).toBe("fc-ubuntu");
  expect(
    localSectorName({ platform: "linux", settings: { name: "box" } }),
  ).toBe("box");
  expect(
    localSectorName({ platform: "linux", settings: null, host: "fc-arch" }),
  ).toBe("fc-arch");
  // The setting also renames a Windows or macOS machine.
  expect(
    localSectorName({ platform: "darwin", settings: { sector: "mac-2" } }),
  ).toBe("mac-2");
});

test("paired_sectors defaults to windows and macos, and drops bad names", () => {
  expect(pairedSectors(null)).toEqual(["windows", "macos"]);
  expect(pairedSectors({})).toEqual(["windows", "macos"]);
  expect(pairedSectors({ paired_sectors: ["fc-ubuntu", "macos"] })).toEqual([
    "fc-ubuntu",
    "macos",
  ]);
  expect(pairedSectors({ paired_sectors: ["a b", "fc", "fc", "-x"] })).toEqual([
    "fc",
  ]);
  expect(pairedSectors({ paired_sectors: [] })).toEqual(["windows", "macos"]);
});

test("a Sector's system comes from its name unless the config says", () => {
  expect(sectorOsOf("windows")).toBe("windows");
  expect(sectorOsOf("macos")).toBe("macos");
  expect(sectorOsOf("fc-ubuntu")).toBe("linux");
  expect(sectorOsOf("pc-2", "windows")).toBe("windows");
});
