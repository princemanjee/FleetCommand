import { expect, test } from "bun:test";
import {
  findCheckouts,
  fleetctlArgvs,
  jsonIn,
  pickCheckout,
} from "../src/sector-checkout.ts";
import type { SectorSettings } from "../src/sector-names.ts";
import {
  type Config,
  configFor,
  type Exec,
  formatLines,
  main,
  posixQuote,
  REMOTE_STAGES,
  readRepoFile,
  remoteArgv,
  resolveConfig,
  sectorOf,
  TEST_SLICES,
  UNTRACKED_EXIT,
  UNTRACKED_MARK,
  untrackedIn,
  verifySectors,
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
  expect(r.out).toEqual([
    "windows: fail (install or static checks failed)",
    "macos: pass",
  ]);
  expect(r.code).toBe(1);
  expect(r.calls.find((c) => c.cmd === "hc")?.args).toContain("powershell");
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
  expect([...new Set(on)].sort()).toEqual(["macos", "windows"]);
  expect(r.calls.filter((c) => c.cmd === "bun")).toEqual([]);
});

test("a paired Sector neither the file nor the fleet places exits 2 without running the check", async () => {
  const r = await run("linux", 0, 0, {
    args: ["--config", "no-such-file.json"],
    settings: { name: "fc-ubuntu", paired_sectors: ["fc-ubuntu", "macos"] },
  });
  expect(r.code).toBe(2);
  expect(r.err.join("")).toContain("macos Sector");
  expect(r.err.join("")).toContain("herdr-core did not list its machines");
  expect(r.calls.filter((c) => c.cmd === "bun")).toEqual([]);
  expect(r.calls.some((c) => c.args.join(" ").includes("bun run check"))).toBe(
    false,
  );
});

test("a Linux Sector in paired_sectors runs here and checks macOS remotely (ADR 0003)", async () => {
  const r = await run("linux", 0, 0, {
    settings: { name: "fc-ubuntu", paired_sectors: ["fc-ubuntu", "macos"] },
  });
  expect(r.out).toEqual(["fc-ubuntu: pass", "macos: pass"]);
  expect(r.code).toBe(0);
  const hc = r.calls.filter((c) => c.cmd === "hc");
  expect(hc).toHaveLength(REMOTE_STAGES.length);
  expect(hc[0]?.args.slice(0, 3)).toEqual(["exec", "--on", "peer"]);
  expect(hc[0]?.args).toContain("zsh");
  expect(r.calls.filter((c) => c.cmd === "bun").length).toBe(2);
});

test("from macOS, a Linux paired Sector runs in sh on its own machine name", async () => {
  const r = await run("darwin", 0, 1, {
    args: ["--sectors", "macos,fc-fedora", "--remote-path", "/srv/fc"],
  });
  expect(r.out).toEqual([
    "macos: pass",
    "fc-fedora: fail (install or static checks failed)",
  ]);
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
  expect(remoteArgv("box", { ...cfg, os: "windows" }).args).toContain(
    "powershell",
  );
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

// Bug B34: with no flags and no .verify-sectors.json, the Sectors come from the fleet.

const MACHINES = JSON.stringify({
  machines: [
    { name: "prince-desktop", state: "connected" },
    { name: "studio", state: "connected" },
    { name: "fc-ubuntu", state: "connected" },
    { name: "gone-box", state: "disconnected" },
  ],
});

/** A fake fleet: herdr-core's machines and each machine's fleetctl answers. */
function fleetStub(o: {
  checkCode?: number;
  checkOutput?: string;
  /** Machines where only the install-path shell (`sh -c`) starts fleetctl. */
  shOnly?: string[];
  docks?: Record<string, unknown>;
}) {
  const calls: { cmd: string; args: string[] }[] = [];
  const here: Record<string, unknown> = {
    "prince-desktop": { name: "windows", os: "Windows" },
    studio: { name: "macos", os: "macOS" },
  };
  const docks: Record<string, unknown> = o.docks ?? {
    "prince-desktop": [
      {
        name: "wipEout",
        path: "W:\\Code\\wipEout",
        remote: "github.com/p/wipeout",
      },
      {
        name: "FleetCommand",
        path: "W:\\Code\\FleetCommand",
        remote: "github.com/p/fleetcommand",
      },
    ],
    studio: [
      {
        name: "FleetCommand",
        path: "/opt/studio/FleetCommand",
        remote: "github.com/p/fleetcommand",
      },
    ],
  };
  const exec: Exec = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "git")
      return { code: 0, output: "git@github.com:p/FleetCommand.git\n" };
    if (cmd !== "hc") return { code: 0, output: "" };
    if (args[0] === "machine") return { code: 0, output: MACHINES };
    const machine = args[2] as string;
    const rest = args.slice(6);
    const text = rest.join(" ");
    if (/bun (install|run)/.test(text))
      return { code: o.checkCode ?? 0, output: o.checkOutput ?? "ok\n" };
    if (machine === "fc-ubuntu") return { code: 127, output: "spawn_failed" };
    const viaSh = rest[0] === "sh";
    if (o.shOnly?.includes(machine) && !viaSh)
      return { code: 127, output: "cannot start fleetctl" };
    if (text.includes("sector here"))
      return { code: 0, output: `${JSON.stringify(here[machine])}\n` };
    if (text.includes("spacedock ls"))
      return { code: 0, output: JSON.stringify(docks[machine] ?? []) };
    return { code: 1, output: "" };
  };
  return { exec, calls };
}

async function runFleet(platform: string, stub: ReturnType<typeof fleetStub>) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    [],
    (l) => out.push(l),
    (t) => err.push(t),
    stub.exec,
    platform,
    null,
    () => null,
  );
  const checks = stub.calls.filter(
    (c) => c.cmd === "hc" && /bun (install|run)/.test(c.args.join(" ")),
  );
  return { code, out, err: err.join(""), checks };
}

test("B34: from the Mac with no config file, Windows is found from the fleet", async () => {
  const r = await runFleet("darwin", fleetStub({}));
  expect(r.code).toBe(0);
  expect(r.out).toEqual(["windows: pass", "macos: pass"]);
  expect(r.checks).toHaveLength(REMOTE_STAGES.length);
  const args = r.checks[0]?.args ?? [];
  expect(args.slice(0, 3)).toEqual(["exec", "--on", "prince-desktop"]);
  expect(args).toContain("powershell");
  expect(args.at(-1)).toContain(`'W:${BS}Code${BS}FleetCommand'`);
  expect(r.err).toContain("windows is machine prince-desktop");
});

test("B34: from the PC, the Mac's fleetctl is started from its install path", async () => {
  const stub = fleetStub({ shOnly: ["studio"] });
  const r = await runFleet("win32", stub);
  expect(r.code).toBe(0);
  expect(r.out).toEqual(["windows: pass", "macos: pass"]);
  const args = r.checks[0]?.args ?? [];
  expect(args.slice(0, 3)).toEqual(["exec", "--on", "studio"]);
  expect(args).toContain("zsh");
  expect(args.at(-1)).toContain("'/opt/studio/FleetCommand'");
});

test("B34: a fleet with no FleetCommand Spacedock exits 2 naming the machine", async () => {
  const r = await runFleet("darwin", fleetStub({ docks: {} }));
  expect(r.code).toBe(2);
  expect(r.err).toContain("windows Sector");
  expect(r.err).toContain("no FleetCommand Spacedock registered");
  expect(r.checks).toEqual([]);
});

test("B34: flags or the file still win; the fleet is not asked", async () => {
  const stub = fleetStub({});
  const out: string[] = [];
  const code = await main(
    [],
    (l) => out.push(l),
    () => {},
    stub.exec,
    "darwin",
    null,
    () => JSON.stringify({ machine: "pc", remotePath: "C:/fc" }),
  );
  expect(code).toBe(0);
  expect(stub.calls.some((c) => c.args[0] === "machine")).toBe(false);
  expect(stub.calls.find((c) => c.cmd === "hc")?.args[2]).toBe("pc");
});

test("pickCheckout prefers the Spacedock with this origin, then the name FleetCommand", () => {
  const list = [
    { name: "FleetCommand", path: "/old", remote: "github.com/x/other" },
    { name: "fc", path: "/mine", remote: "github.com/p/fleetcommand" },
    { name: "gone", path: "/gone", exists: false },
  ];
  expect(pickCheckout(list, "https://github.com/p/FleetCommand.git")).toBe(
    "/mine",
  );
  expect(pickCheckout(list, "")).toBe("/old");
  expect(pickCheckout(list.slice(2), "")).toBeUndefined();
  expect(pickCheckout(null, "")).toBeUndefined();
});

test("jsonIn skips text printed around the JSON", () => {
  expect(jsonIn('warning\n{"name":"macos"}\n')).toEqual({ name: "macos" });
  expect(jsonIn("no json")).toBeUndefined();
});

test("fleetctlArgvs tries the bare name, then the install paths, then PowerShell with the registry PATH", () => {
  const ways = fleetctlArgvs("m", ["sector", "here", "--json"]);
  expect(ways[0]?.slice(-4)).toEqual(["fleetctl", "sector", "here", "--json"]);
  expect(ways[1]?.at(-1)).toContain("/opt/homebrew/bin/fleetctl");
  expect(ways[2]).toContain("powershell");
});

// Bug B34: untracked files in the remote checkout are named as the cause, not a test failure.

test("untracked files in the remote checkout are a clear cause", async () => {
  const output = `${UNTRACKED_MARK}\n?? herdr-shot.png\n?? "${BS}private${BS}var${BS}init-test"/\n`;
  const r = await runFleet(
    "darwin",
    fleetStub({ checkCode: UNTRACKED_EXIT, checkOutput: output }),
  );
  expect(r.code).toBe(1);
  expect(r.out[0]).toStartWith("windows: fail (untracked files in W:");
  expect(r.out[0]).toContain("herdr-shot.png");
  expect(r.out[0]).toContain("init-test");
  expect(r.out[1]).toBe("macos: pass");
});

test("untrackedIn reads only a guarded stop", () => {
  expect(
    untrackedIn({
      code: UNTRACKED_EXIT,
      output: `${UNTRACKED_MARK}\n?? a.png\n`,
    }),
  ).toEqual(["a.png"]);
  expect(
    untrackedIn({ code: 1, output: `${UNTRACKED_MARK}\n?? a.png\n` }),
  ).toBeNull();
  expect(
    untrackedIn({ code: UNTRACKED_EXIT, output: "test failed" }),
  ).toBeNull();
});

test("remoteArgv guards untracked files only when asked, in both shells", () => {
  expect(remoteArgv("macos", cfg).args.at(-1)).not.toContain("git status");
  const mac = remoteArgv("macos", cfg, undefined, { guardUntracked: true });
  expect(mac.args.at(-1)).toContain("git status --porcelain");
  expect(mac.args.at(-1)).toContain(`exit ${UNTRACKED_EXIT}`);
  const win = remoteArgv("windows", cfg, undefined, { guardUntracked: true });
  expect(win.args.at(-1)).toContain("git status --porcelain");
  expect(win.args.at(-1)).toContain(`exit ${UNTRACKED_EXIT}`);
});

// Task P10.SS1.SH1.T101: the PC and the ROG both call themselves `windows`; only the PC has the Spacedock.
function sharedNameExec(docks: Record<string, unknown>): Exec {
  return async (_cmd, args) => {
    if (args[0] === "machine")
      return {
        code: 0,
        output: JSON.stringify({
          machines: [{ name: "rog" }, { name: "prince-desktop" }],
        }),
      };
    const text = args.join(" ");
    if (text.includes("sector here"))
      return {
        code: 0,
        output: JSON.stringify({ name: "windows", os: "Windows" }),
      };
    return { code: 0, output: JSON.stringify(docks[args[2] as string] ?? []) };
  };
}

test("T101: of two machines with one Sector name, the one with the checkout is used", async () => {
  const exec = sharedNameExec({
    "prince-desktop": [{ name: "FleetCommand", path: "W:/fc" }],
  });
  const map = await findCheckouts(["windows"], { exec, repoRemote: "" });
  expect(map.get("windows")).toEqual({
    machine: "prince-desktop",
    remotePath: "W:/fc",
    os: "windows",
  });
});

test("T101: two machines with one Sector name and no checkout are both named", async () => {
  const map = await findCheckouts(["windows"], {
    exec: sharedNameExec({}),
    repoRemote: "",
  });
  expect(map.get("windows")).toContain(
    "the fleet on rog, prince-desktop has no FleetCommand Spacedock registered",
  );
});

// Task P10.SS1.SH1.T101: the check takes longer on Windows than herdr-core's 600 s cap on one exec.
test("T101: the remote stages run every step of `bun run check`, the tests in slices", () => {
  const pkg = JSON.parse(readRepoFile("package.json") as string) as {
    scripts: { check: string };
  };
  const steps = REMOTE_STAGES.flat();
  const slices = steps.filter((s) => s.startsWith("bun run test "));
  expect(slices).toEqual(
    Array.from(
      { length: TEST_SLICES },
      (_, i) => `bun run test --slice=${i + 1}/${TEST_SLICES}`,
    ),
  );
  const rest = steps.filter((s) => !slices.includes(s));
  expect(rest.sort()).toEqual(
    [
      "bun install",
      ...pkg.scripts.check.split(" && ").filter((s) => s !== "bun run test"),
    ].sort(),
  );
});

test("T101: a remote check is one exec per stage, untracked files guarded once", async () => {
  const stub = fleetStub({});
  const r = await runFleet("darwin", stub);
  expect(r.code).toBe(0);
  const all = stub.calls.filter(
    (c) => c.cmd === "hc" && /bun (install|run)/.test(c.args.join(" ")),
  );
  expect(all).toHaveLength(REMOTE_STAGES.length);
  expect(
    all.filter((c) => c.args.join(" ").includes("git status")),
  ).toHaveLength(1);
  expect(all[0]?.args.join(" ")).toContain("git status");
});

test("T101: a test slice that fails is named, and the later slices still run", async () => {
  let execs = 0;
  const exec: Exec = async (cmd, args) => {
    if (cmd !== "hc") return { code: 0, output: "" };
    execs++;
    return args.join(" ").includes("--slice=2/")
      ? { code: 124, output: "[hc] timed out after 600098 ms: ended" }
      : { code: 0, output: "" };
  };
  const [res] = await verifySectors({
    local: "macos",
    sectors: ["windows"],
    source: { machine: "pc", remotePath: "C:/fc" },
    repoRoot: ".",
    exec,
  });
  expect(res?.pass).toBe(false);
  expect(res?.cause).toBe(`failed: bun run test --slice=2/${TEST_SLICES}`);
  expect(execs).toBe(REMOTE_STAGES.length);
});

test("T101: a failing install or static check stops that Sector before the tests", async () => {
  let execs = 0;
  const exec: Exec = async () => {
    execs++;
    return { code: 1, output: "" };
  };
  const [res] = await verifySectors({
    local: "macos",
    sectors: ["windows"],
    source: { machine: "pc", remotePath: "C:/fc" },
    repoRoot: ".",
    exec,
  });
  expect(res?.cause).toBe("install or static checks failed");
  expect(execs).toBe(1);
});
