// P1.SS2.SH1.T10: on a Mac the Herdr window (and every program it starts) may not read ~/Documents, where every Mac
// spacedock lives, so each local spacedock showed empty. FleetView runs this computer's fleetctl calls and reads
// files in those folders through herdr-core (`hc exec`, `hc file read`), which may.
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  hcThrough,
  resetReadTextFileHandler,
  setExecHandler,
  setHomes,
  setReadTextFileHandler,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
let lib: any;
const MAC = "/Users/someone";
const LEDGER = `${MAC}/Documents/GitHub/App/.fleet/ledger/events.jsonl`;

describe("FleetView reaches ~/Documents through herdr-core on a Mac (P1.SS2.SH1.T10)", () => {
  beforeAll(async () => {
    lib = await import(pathToFileURL(joinPath(p, dir, "lib.js")).href);
  });
  afterEach(() => {
    setHomes({ home: null });
    resetReadTextFileHandler();
    hcThrough.length = 0;
  });

  it("the kept folders are ~/Documents, ~/Desktop and ~/Downloads, on a Mac only", () => {
    expect(lib.keptFolder(LEDGER, MAC)).toBe(true);
    expect(lib.keptFolder(`${MAC}/Desktop/x`, MAC)).toBe(true);
    expect(lib.keptFolder(`${MAC}/Downloads`, MAC)).toBe(true);
    expect(
      lib.keptFolder(`${MAC}/Library/Application Support/FleetCommand/x`, MAC),
    ).toBe(false);
    expect(lib.keptFolder(`${MAC}/DocumentsOld/x`, MAC)).toBe(false);
    expect(lib.keptFolder("C:/Users/p/Documents/x", "C:\\Users\\p")).toBe(
      false,
    );
    expect(lib.throughCore("/home/p")).toBe(false);
  });

  it("hc exec gets the limit in whole seconds (at most 600) and the folder", () => {
    expect(
      lib.coreExecArgs("fleetctl", ["screen", "fleet"], { timeout: 90000 }),
    ).toEqual(["exec", "--timeout", "90", "--", "fleetctl", "screen", "fleet"]);
    expect(lib.coreExecArgs("f", [], { timeout: 2500, cwd: "/w" })).toEqual([
      "exec",
      "--timeout",
      "3",
      "--cwd",
      "/w",
      "--",
      "f",
    ]);
    expect(lib.coreExecArgs("f", [], { timeout: 3_600_000 })[2]).toBe("600");
  });

  it("on a Mac a fleetctl read runs through herdr-core; a call with standard input still starts here", async () => {
    setHomes({ home: MAC });
    const seen: string[][] = [];
    setExecHandler(
      async (_c, args) => {
        seen.push(args ?? []);
        return { code: 0, stdout: "{}", stderr: "" };
      },
      { raw: true },
    );
    await lib.execFleetctl(
      [
        "screen",
        "snapshot",
        "--json",
        "--root",
        `${MAC}/Documents/GitHub/wipEout`,
      ],
      { timeout: 30000 },
    );
    expect(hcThrough.length).toBe(1);
    expect(hcThrough[0]?.slice(0, 3)).toEqual(["exec", "--timeout", "30"]);
    expect(hcThrough[0]).toContain(`${MAC}/Documents/GitHub/wipEout`);
    await lib.execFleetctl(["secret", "set", "k"], {
      timeout: 30000,
      stdin: "s3cret",
    });
    expect(hcThrough.length).toBe(1);
    expect(hcThrough.flat()).not.toContain("s3cret");
    expect(seen.length).toBe(2);
  });

  it("on Windows the call starts here, as before", async () => {
    setHomes({ home: "C:\\Users\\p" });
    setExecHandler(async () => ({ code: 0, stdout: "{}", stderr: "" }), {
      raw: true,
    });
    await lib.execFleetctl(["screen", "fleet", "--json"], { timeout: 30000 });
    expect(hcThrough.length).toBe(0);
  });

  it("a program that runs past its limit, or cannot start, throws as exec does", async () => {
    setExecHandler(
      async () => ({
        code: 124,
        stdout: "",
        stderr: "[hc] timed out after 30006 ms: ended",
      }),
      { raw: true },
    );
    await expect(
      lib.coreExec("fleetctl", ["x"], { timeout: 30000 }),
    ).rejects.toThrow(/took longer than 30 s/);
    expect(
      lib.isTimeoutError("fleetctl took longer than 30 s and was stopped"),
    ).toBe(true);
    setExecHandler(
      async () => ({
        code: 1,
        stdout: JSON.stringify({
          error: {
            kind: "spawn_failed",
            message: "cannot start fleetctl: No such file",
          },
        }),
        stderr: "",
      }),
      { raw: true },
    );
    await expect(lib.coreExec("fleetctl", [])).rejects.toThrow(
      /cannot start fleetctl/,
    );
    setExecHandler(
      async () => ({
        code: 2,
        stdout: "",
        stderr: "fleetctl: unknown spacedock",
      }),
      { raw: true },
    );
    expect((await lib.coreExec("fleetctl", [])).code).toBe(2);
  });

  it("the local chat's ledger in ~/Documents is read through herdr-core; a missing one is null", async () => {
    setHomes({ home: MAC });
    const line = `${JSON.stringify({ kind: "say", text: "hi" })}\n`;
    setReadTextFileHandler(async (path) => (path === LEDGER ? line : null));
    expect(await lib.readBig(LEDGER)).toBe(line);
    expect(hcThrough).toEqual([["file", "read", LEDGER]]);
    expect(await lib.readBig(`${MAC}/Documents/none.jsonl`)).toBeNull();
    hcThrough.length = 0;
    await lib.readBig(
      `${MAC}/Library/Application Support/FleetCommand/locks.json`,
    );
    expect(hcThrough.length).toBe(0);
  });

  it("a firstmate home in ~/Documents is read and written by its script through herdr-core, not by fs here", async () => {
    setHomes({ home: MAC });
    const ran: string[] = [];
    setExecHandler(
      async (c, args) => {
        ran.push(`${c} ${(args ?? []).join(" ")}`);
        return { code: 0, stdout: "ok\n", stderr: "" };
      },
      { raw: true },
    );
    let touched = false;
    const out = await lib.fmExec(
      { machine: null, home: `${MAC}/Documents/GitHub/firstmate` },
      async () => {
        touched = true;
        return "fs";
      },
      'echo "$d"',
    );
    expect(out).toBe("ok\n");
    expect(touched).toBe(false);
    expect(hcThrough.length).toBe(1);
    expect(ran[0]).toContain(`d=${MAC}/Documents/GitHub/firstmate; echo "$d"`);
  });

  it("a firstmate home on another machine still goes over that machine, not through this core", async () => {
    setHomes({ home: MAC });
    setExecHandler(async () => ({ code: 0, stdout: "x", stderr: "" }), {
      raw: true,
    });
    await lib.fmExec({ machine: "pc", home: "~/firstmate" }, null, "echo a");
    expect(hcThrough.length).toBe(0);
  });

  it("the editor's branch read and Artifacts use the routed reads", async () => {
    setHomes({ home: MAC });
    const head = `${MAC}/Documents/GitHub/App/.git/HEAD`;
    setReadTextFileHandler(async (path) =>
      path === head ? "ref: refs/heads/main\n" : null,
    );
    expect(await lib.readHere(head)).toBe("ref: refs/heads/main\n");
    expect(hcThrough).toEqual([["file", "read", head]]);
    const { readFileSync } = await import("node:fs");
    const ed = readFileSync(joinPath(p, dir, "editor.js"), "utf8");
    expect(ed).toContain("await readHere(`${p}/.git/HEAD`)");
    const art = readFileSync(joinPath(p, dir, "artifacts.js"), "utf8");
    expect(art).toContain("fmExec(h, local, sh");
    expect(art).toContain("fmExec(a.h, local, sh");
  });
});

describe("the mod calls only the fs functions the app has (P1.SS2.SH1.T10)", () => {
  // The app's fs/promises (gpui-kit.d.ts) has no rm: editor.js called fs.rm on a Mac and the editor never opened.
  it("every fs.<name>( in the mod is declared by the app, or guarded", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const kit = readFileSync(joinPath(p, dir, "gpui-kit.d.ts"), "utf8");
    const mod = kit.slice(kit.indexOf('declare module "fs/promises"'));
    const block = mod.slice(0, mod.indexOf("\ndeclare module", 1));
    const have = new Set(
      [...block.matchAll(/export function (\w+)/g)].map((m) => m[1]),
    );
    expect(have.has("unlink")).toBe(true);
    const bad: string[] = [];
    for (const f of readdirSync(dir).filter((x: string) => x.endsWith(".js"))) {
      const src = readFileSync(joinPath(p, dir, f), "utf8");
      for (const m of src.matchAll(/\bfs\.(\w+)\(/g)) {
        const name = m[1] ?? "";
        if (
          !have.has(name) &&
          !src.includes(`typeof fs.${name} === "function"`)
        )
          bad.push(`${f}: fs.${name}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("the app's fs refusals reach .catch (P1.SS2.SH1.T10)", () => {
  // The app's fs throws at once for a path outside the mod's folders; the Editor's fs.exists(...).catch() missed it.
  it("a function that throws at once gives a rejected promise", async () => {
    const safe = await import(
      pathToFileURL(joinPath(p, dir, "safefs.js")).href
    );
    const refused = safe.settle(() => {
      throw new Error(
        "`/opt/homebrew/bin/nvim` is outside every granted read root",
      );
    });
    expect(await refused("/opt/homebrew/bin/nvim").catch(() => false)).toBe(
      false,
    );
    expect(await safe.settle(async (x: string) => `ok ${x}`)("a")).toBe("ok a");
  });
  it("every mod file takes fs from safefs.js, and the editor removes its socket with rm -f", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const files = readdirSync(dir).filter(
      (x: string) => x.endsWith(".js") && x !== "safefs.js",
    );
    const direct = files.filter((f: string) =>
      readFileSync(joinPath(p, dir, f), "utf8").includes('from "fs/promises"'),
    );
    expect(direct).toEqual([]);
    const ed = readFileSync(joinPath(p, dir, "editor.js"), "utf8");
    expect(ed).toContain('exec("rm", ["-f", c.pipe]');
    expect(ed).not.toContain("fs.unlink(c.pipe)");
  });
});
