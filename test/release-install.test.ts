import { describe, expect, it } from "bun:test";
import {
  isReleaseInstall,
  releaseBinFolder,
  releaseFolder,
  releaseUpgradeCommand,
} from "../src/release-install.ts";

describe("release install (D24)", () => {
  it("names the folders the download scripts use", () => {
    expect(releaseFolder({ platform: "darwin", home: "/h" })).toBe(
      "/h/.local/share/fleetcommand/release",
    );
    expect(releaseBinFolder({ platform: "darwin", home: "/h" })).toBe(
      "/h/.local/bin",
    );
    const env = { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" };
    expect(
      releaseFolder({ platform: "win32", home: "C:\\Users\\u", env }),
    ).toBe("C:\\Users\\u\\AppData\\Local\\Programs\\fleetctl-release");
    expect(
      releaseBinFolder({ platform: "win32", home: "C:\\Users\\u", env }),
    ).toBe("C:\\Users\\u\\AppData\\Local\\Programs\\fleetctl");
  });

  it("is a release install only for a compiled build with the release folder present", () => {
    const o = { platform: "darwin" as const, home: "/h" };
    const there = (p: string) => p === "/h/.local/share/fleetcommand/release";
    expect(isReleaseInstall({ ...o, fromSource: false, exists: there })).toBe(
      true,
    );
    expect(isReleaseInstall({ ...o, fromSource: true, exists: there })).toBe(
      false,
    );
    expect(
      isReleaseInstall({ ...o, fromSource: false, exists: () => false }),
    ).toBe(false);
  });

  it("gives the download command per platform", () => {
    expect(releaseUpgradeCommand("darwin")).toBe(
      "zsh new-machine.sh --download",
    );
    expect(releaseUpgradeCommand("win32")).toContain(
      "new-machine.ps1 -Download",
    );
  });
});
