// P8.SS1.SH1.T21: a read FleetView runs on another machine (herdr-core exec --on) is cached for a
// short while and shared by callers asking at once, so a steady FleetView starts few of them;
// a refresh after a write reads again.
import { beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { setExecHandler } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const lib = await import(
  pathToFileURL(
    joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "lib.js"),
  ).href
);

let calls: { command: string; on?: string | null }[] = [];
beforeEach(() => {
  calls = [];
  lib.fmRefresh();
  setExecHandler(
    async (
      command: string,
      _args?: string[],
      options?: { on?: string; timeout?: number },
    ) => {
      calls.push({ command, on: options?.on });
      return { code: 0, stdout: "ok\n", stderr: "", ms: 1 };
    },
    { raw: true },
  );
});

const mac = { machine: "mac", home: "~/firstmate" };
const local = { machine: null, home: "/nonexistent-fc-home" };

describe("remote reads", () => {
  it("callers asking at once share one exec", async () => {
    const r = await Promise.all([
      lib.fmExec(mac, null, "echo a", 14000, 30000),
      lib.fmExec(mac, null, "echo a", 14000, 30000),
      lib.fmExec(mac, null, "echo a", 14000, 30000),
    ]);
    expect(r).toEqual(["ok\n", "ok\n", "ok\n"]);
    expect(calls.length).toBe(1);
  });
  it("a second ask inside the window starts nothing", async () => {
    await lib.fmExec(mac, null, "echo b", 14000, 30000);
    await lib.fmExec(mac, null, "echo b", 14000, 30000);
    expect(calls.length).toBe(1);
  });
  it("a different command or machine is its own read", async () => {
    await lib.fmExec(mac, null, "echo c", 14000, 30000);
    await lib.fmExec(mac, null, "echo d", 14000, 30000);
    await lib.fmExec(
      { ...mac, machine: "other" },
      null,
      "echo c",
      14000,
      30000,
    );
    expect(calls.length).toBe(3);
  });
  it("without a cache time every call runs (writes are never cached)", async () => {
    await lib.fmExec(mac, null, "echo e");
    await lib.fmExec(mac, null, "echo e");
    expect(calls.length).toBe(2);
  });
  it("fmRefresh makes the next read run again", async () => {
    await lib.fmExec(mac, null, "echo f", 14000, 30000);
    lib.fmRefresh();
    await lib.fmExec(mac, null, "echo f", 14000, 30000);
    expect(calls.length).toBe(2);
  });
  it("a failed read is not kept", async () => {
    setExecHandler(
      async () => {
        calls.push({ command: "x" });
        return { code: 1, stdout: "", stderr: "down", ms: 1 };
      },
      { raw: true },
    );
    await expect(
      lib.fmExec(mac, null, "echo g", 14000, 30000),
    ).rejects.toThrow();
    await expect(
      lib.fmExec(mac, null, "echo g", 14000, 30000),
    ).rejects.toThrow();
    expect(calls.length).toBe(2);
  });
  it("this computer is never cached", async () => {
    await lib.fmExec(local, null, "echo h", 14000, 30000);
    await lib.fmExec(local, null, "echo h", 14000, 30000);
    expect(calls.length).toBe(2);
  });
});
