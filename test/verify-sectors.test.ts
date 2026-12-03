import { expect, test } from "bun:test";
import {
  type Config,
  configFor,
  type Exec,
  formatLines,
  main,
  posixQuote,
  remoteArgv,
  resolveConfig,
  sectorOf,
} from "../src/verify-sectors.ts";
import type { SectorSettings } from "../src/sector-names.ts";

const BS = String.fromCharCode(92);
const cfg: Config = { machine: "peer", remotePath: "~/FleetCommand" };

/** A stub that records calls; `hc` results and local results are set apart. */
function stub(localCode: number, remoteCode: number) {
  const calls: { cmd: string; args: string[] }[] = [];
  const exec: Exec = async (cmd, args) => {
    calls.push({ cmd, args });
    return { code: cmd === "hc" ? remoteCode : localCode, output: `${cmd}\n` };
  };
  return { exec, calls };
}

async function run(
  platform: string,
  localCode: number,
  remoteCode: number,
  o: {
    args?: string[];
    settings?: SectorSettings | null;
    readConfig?: (p: string) => string | null;
  } = {},
) {
  const { exec, calls } = stub(localCode, remoteCode);
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    o.args ?? ["--machine", "peer", "--remote-path", "~/FleetCommand"],
    (l) => out.push(l),
    (t) => err.push(t),
    exec,
    platform,
    o.settings ?? null,
    o.readConfig ?? (() => null),
  );
  return { code, out, err, calls };
}

/** A real .verify-sectors.json with a sectors map for Sectors these tests never reach. */
const REAL_FILE_WITH_SECTORS = JSON.stringify({
  sectors: {
    "other-box": { machine: "pc", remotePath: "C:/fc", os: "windows" },
  },
});

test("sectorOf maps platforms", () => {
  expect(sectorOf("win32")).toBe("windows");
  expect(sectorOf("darwin")).toBe("macos");
  expect(sectorOf("linux")).toBeNull();
});

test("from Windows: both pass prints two lines, exits 0, targets macOS remotely", async () => {
  const r = await run("win32", 0, 0);
  expect(r.out).toEqual(["windows: pass", "macos: pass"]);
  expect(r.code).toBe(0);
  const hc = r.calls.find((c) => c.cmd === "hc");
  expect(hc?.args.slice(0, 3)).toEqual(["exec", "--on", "peer"]);
  expect(hc?.args).toContain("zsh");
  expect(r.calls.filter((c) => c.cmd === "bun").length).toBe(2);
});

test("from macOS: local is macOS, remote is Windows, order stays windows then macos", async () => {
  const r = await run("darwin", 0, 1);
  expect(r.out).toEqual(["windows: fail", "macos: pass"]);
  expect(r.code).toBe(1);
  expect(r.calls.find((c) => c.cmd === "hc")?.args).toContain("pwsh");
  expect(r.err.join("")).toContain("windows output");
});

test("a local failure stops the local steps and exits non-zero", async () => {
  const r = await run("win32", 3, 0);
  expect(r.out).toEqual(["windows: fail", "macos: pass"]);
  expect(r.code).toBe(1);
  expect(r.calls.filter((c) => c.cmd === "bun").length).toBe(1);
});

test("Linux outside the paired list checks windows and macos remotely, each by its own name", async () => {
  const r = await run("linux", 0, 0, {
    args: ["--remote-path", "~/FleetCommand"],
    settings: { name: "fc-ubuntu" },
  });
  expect(r.out).toEqual(["windows: pass", "macos: pass"]);
  expect(r.code).toBe(0);
  const on = r.calls.filter((c) => c.cmd === "hc").map((c) => c.args[2]);
  expect(on.sort()).toEqual(["macos", "windows"]);
  expect(r.calls.filter((c) => c.cmd === "bun")).toEqual([]);
});

test("a paired Sector with no way to reach it exits 2 without running anything", async () => {
  const r = await run("linux", 0, 0, {
    args: ["--config", "no-such-file.json"],
    settings: { name: "fc-ubuntu", paired_sectors: ["fc-ubuntu", "macos"] },
  });
  expect(r.code).toBe(2);
  expect(r.err.join("")).toContain("macos Sector");
  expect(r.calls).toEqual([]);
});

test("a Linux Sector in paired_sectors runs here and checks macOS remotely (ADR 0003)", async () => {
  const r = await run("linux", 0, 0, {
    settings: { name: "fc-ubuntu", paired_sectors: ["fc-ubuntu", "macos"] },
  });
  expect(r.out).toEqual(["fc-ubuntu: pass", "macos: pass"]);
  expect(r.code).toBe(0);
  const hc = r.calls.filter((c) => c.cmd === "hc");
  expect(hc).toHaveLength(1);
  expect(hc[0]?.args.slice(0, 3)).toEqual(["exec", "--on", "peer"]);
  expect(hc[0]?.args).toContain("zsh");
  expect(r.calls.filter((c) => c.cmd === "bun").length).toBe(2);
});

test("from macOS, a Linux paired Sector runs in sh on its own machine name", async () => {
  const r = await run("darwin", 0, 1, {
    args: ["--sectors", "macos,fc-fedora", "--remote-path", "/srv/fc"],
  });
  expect(r.out).toEqual(["macos: pass", "fc-fedora: fail"]);
  expect(r.code).toBe(1);
  const hc = r.calls.find((c) => c.cmd === "hc");
  expect(hc?.args.slice(0, 3)).toEqual(["exec", "--on", "fc-fedora"]);
  expect(hc?.args).toContain("sh");
  expect(r.err.join("")).toContain("fc-fedora output");
});

test("configFor reads the sectors map; machine defaults to the Sector name", () => {
  const file = {
    sectors: {
      windows: { machine: "pc", remotePath: "C:/fc" },
      macos: { remotePath: "~/fc" },
    },
  };
  expect(configFor(file, "windows", ["windows", "macos"])).toEqual({
    machine: "pc",
    remotePath: "C:/fc",
  });
  expect(configFor(file, "macos", ["windows", "macos"])).toEqual({
    machine: "macos",
    remotePath: "~/fc",
  });
});

test("configFor: the old one-machine form names only a single other Sector", () => {
  const src = { machine: "peer", remotePath: "/r" };
  expect(configFor(src, "macos", ["macos"])).toEqual({
    machine: "peer",
    remotePath: "/r",
  });
  // Two remotes: the old machine name applies to neither; each is reached by its own name.
  expect(configFor(src, "macos", ["windows", "macos"]).machine).toBe("macos");
  expect(() => configFor({}, "macos")).toThrow(/macos Sector/);
  expect(
    configFor({ sectors: { box: { remotePath: "/b", os: "windows" } } }, "box"),
  ).toEqual({ machine: "box", remotePath: "/b", os: "windows" });
});

test("remoteArgv picks the shell from the Sector's system", () => {
  expect(remoteArgv("fc-ubuntu", cfg).args).toContain("sh");
  expect(remoteArgv("box", { ...cfg, os: "windows" }).args).toContain("pwsh");
  expect(remoteArgv("macos", cfg).args).toContain("zsh");
});

test("config comes from flags or file, flags win, missing is an error", () => {
  const file = JSON.stringify({ machine: "f", remotePath: "/f" });
  expect(resolveConfig([], () => file)).toEqual({
    machine: "f",
    remotePath: "/f",
  });
  expect(resolveConfig(["--machine", "x"], () => file).machine).toBe("x");
  expect(() => resolveConfig([], () => null)).toThrow(/--machine/);
});

test("posixQuote keeps ~ expandable and escapes quotes", () => {
  expect(posixQuote("~/a b")).toBe(`"$HOME"/'a b'`);
  expect(posixQuote("/x'y")).toBe(`'/x'${BS}''y'`);
});

test("remote command runs install then check", () => {
  const mac = remoteArgv("macos", cfg).args.at(-1) ?? "";
  expect(mac).toContain("bun install && bun run check");
  const win = remoteArgv("windows", { ...cfg, remotePath: `C:${BS}it's` });
  expect(win.args.at(-1)).toContain(`'C:${BS}it''s'`);
});

test("formatLines prints one line per sector", () => {
  expect(formatLines([{ sector: "windows", pass: true, output: "" }])).toEqual([
    "windows: pass",
  ]);
});

test("a real .verify-sectors.json with a sectors map does not change the results", async () => {
  const args = ["--sectors", "macos,fc-fedora", "--remote-path", "/srv/fc"];
  const without = await run("darwin", 0, 1, { args });
  const withFile = await run("darwin", 0, 1, {
    args,
    readConfig: () => REAL_FILE_WITH_SECTORS,
  });
  expect(withFile.out).toEqual(without.out);
  expect(withFile.code).toBe(without.code);
  expect(withFile.calls).toEqual(without.calls);
});
