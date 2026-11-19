import { expect, test } from "bun:test";
import {
  type Config,
  type Exec,
  formatLines,
  main,
  posixQuote,
  remoteArgv,
  resolveConfig,
  sectorOf,
} from "../src/verify-sectors.ts";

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

async function run(platform: string, localCode: number, remoteCode: number) {
  const { exec, calls } = stub(localCode, remoteCode);
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    ["--machine", "peer", "--remote-path", "~/FleetCommand"],
    (l) => out.push(l),
    (t) => err.push(t),
    exec,
    platform,
  );
  return { code, out, err, calls };
}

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

test("an unsupported platform exits 2 without running anything", async () => {
  const r = await run("linux", 0, 0);
  expect(r.code).toBe(2);
  expect(r.calls).toEqual([]);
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
