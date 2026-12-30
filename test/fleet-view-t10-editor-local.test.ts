// Task P8.SS1.SH1.T10, seen in the owner's window right after the T32 install: Notepad++ picked for this computer
// ("windows") gave "Notepad++ is chosen for windows but was not found on this computer". The Editor tab built its
// context before it learned the machine is this computer, so on the first open after the mod loaded it asked
// fleetctl over SSH (`screen editor open windows --ssh windows`), where an app editor with no remote mode is dropped.
// A new file: the module's reach map starts empty, as after a reload.
import { afterAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setHcHandler,
  setReadTextFileHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");

describe("the chosen editor on this computer is opened here, not over SSH (T10)", () => {
  it("the first open after a reload sends no --ssh for this computer", async () => {
    resetSharedStore();
    const calls: string[][] = [];
    setExecHandler(async (_cmd, args) => {
      const a = args ?? [];
      calls.push(a);
      if (a.includes("sector") && a.includes("here"))
        return {
          code: 0,
          stdout: JSON.stringify({ name: "windows", host: "PRINCE-Desktop" }),
          stderr: "",
        };
      if (a.includes("sector") && a.includes("ls"))
        return {
          code: 0,
          stdout: JSON.stringify({ machines: [] }),
          stderr: "",
        };
      const i = a.indexOf("editor");
      if (i > 0 && a[i - 1] === "screen" && a[i + 1] === "open")
        return {
          code: 0,
          stdout: JSON.stringify({
            action: "gui",
            name: "Notepad++",
            argv: ["C:\\Program Files\\Notepad++\\notepad++.exe"],
            launched: true,
            chosen: true,
            where: "this computer",
          }),
          stderr: "",
        };
      return { code: 1, stdout: "", stderr: "not here" };
    });
    setReadTextFileHandler(async (path: string) =>
      String(path).replace(/\\/g, "/").endsWith("/settings.json")
        ? JSON.stringify({
            schema_version: 1,
            fleet_name: "f",
            editors: { windows: { id: "notepadpp" } },
          })
        : null,
    );
    setHcHandler(async (args) => {
      if (args[0] === "run")
        return {
          code: 0,
          stdout: JSON.stringify({ address: "T1" }),
          stderr: "",
        };
      if (args[0] === "machine")
        return { code: 0, stdout: '{"machines":[]}', stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    });
    const ed = await import(
      pathToFileURL(joinPath(p, modDir, "editor.js")).href
    );
    await ed.openEditor("windows");
    const open =
      calls.find((a) => a.includes("editor") && a.includes("open")) ?? [];
    expect(open.slice(open.indexOf("screen"))).toEqual([
      "screen",
      "editor",
      "open",
      "windows",
    ]);
    expect(sharedStore.get("mp.vmterm")).toMatchObject({
      vm: "windows",
      state: "gui",
      plain: "Notepad++",
    });
  });
});

afterAll(() => {
  resetReadTextFileHandler();
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
});
