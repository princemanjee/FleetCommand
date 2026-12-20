import { describe, expect, test } from "bun:test";
import {
  buildsFor,
  coreStateDir,
  hostFor,
  machinesInRun,
  pathListSep,
  terminalAddress,
} from "../dev/teleport-hosts.ts";

describe("which machine runs the teleport proof", () => {
  test("the Mac and the PC are found by platform; others are refused", () => {
    expect(hostFor("darwin")).toBe("mac");
    expect(hostFor("win32")).toBe("pc");
    expect(hostFor("linux")).toBeNull();
  });
  test("--host overrides the platform, and only a known machine", () => {
    expect(hostFor("win32", "rog")).toBe("rog");
    expect(hostFor("darwin", "pc")).toBe("pc");
    expect(hostFor("darwin", "vps")).toBeNull();
  });
});

describe("a run with the Mac as the host", () => {
  test("Mac to ROG: the Mac is the orchestrator and the ROG is added to it", () => {
    expect(machinesInRun("mac", "mac", "rog")).toEqual(["mac", "rog"]);
  });
  test("Mac to PC needs no extra machine", () => {
    expect(machinesInRun("mac", "mac", "pc")).toEqual(["mac", "pc"]);
  });
  test("PC to ROG run from the Mac names three machines, host first", () => {
    expect(machinesInRun("mac", "pc", "rog")).toEqual(["mac", "pc", "rog"]);
  });
  test("a run from the PC is as before", () => {
    expect(machinesInRun("pc", "pc", "rog")).toEqual(["pc", "rog"]);
    expect(machinesInRun("pc", "mac", "pc")).toEqual(["pc", "mac"]);
  });
  test("terminals are bare on the host and prefixed elsewhere", () => {
    expect(terminalAddress("mac", "mac", "t1")).toBe("t1");
    expect(terminalAddress("mac", "rog", "t1")).toBe("rog/t1");
    expect(terminalAddress("pc", "pc", "t1")).toBe("t1");
    expect(terminalAddress("pc", "mac", "t1")).toBe("mac/t1");
  });
  test("PATH entries are joined the host's way", () => {
    expect(pathListSep("mac")).toBe(":");
    expect(pathListSep("pc")).toBe(";");
  });
});

const HOME = ["", "h", "ome"].join("/") + "/x";
describe("builds and private core folders", () => {
  test("a Windows build only when a Windows machine takes part", () => {
    expect(buildsFor(["mac", "rog"])).toEqual(["win", "mac"]);
    expect(buildsFor(["pc", "rog"])).toEqual(["win"]);
    expect(buildsFor(["mac"])).toEqual(["mac"]);
  });
  test("a private core's state folder, per system", () => {
    expect(coreStateDir("posix", {}, HOME, "p16tpx")).toBe(
      `${HOME}/.local/state/herdr-core/p16tpx`,
    );
    expect(
      coreStateDir("posix", { XDG_STATE_HOME: "/tmp/s" }, HOME, "p16tpx"),
    ).toBe("/tmp/s/herdr-core/p16tpx");
    expect(
      coreStateDir("win", { LOCALAPPDATA: "C:\\L" }, "C:\\U", "p16tpx"),
    ).toBe("C:\\L\\herdr-core\\p16tpx");
  });
});
