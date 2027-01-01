// Plan task 58: other fleets. The unit tests run `fleetctl fleet ls` and
// `fleetctl --fleet <sector>` against a fake core whose Sectors answer for their
// own fleetctl; the live test asks a private core (never the default session).
// The same command on macOS and Windows: bun test test/fleets.test.ts

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli.ts";
import {
  carryValueFile,
  extractFleetFlag,
  runFleetCommand,
  runInFleet,
} from "../src/fleets.ts";
import type { HcTransport } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { hcRemote } from "../src/screen-fleet.ts";
import { getVersion } from "../src/version.ts";
import { findHc, startPrivateCore } from "./private-core.ts";

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");

interface Sector {
  name: string;
  state?: string;
  /** What its fleetctl prints for --version; null: no answer (not installed). */
  version: string | null;
  /** Reply of its fleetctl to any other command. */
  stdout?: string;
  code?: number;
  /** herdr-core cut that reply at its size limit. */
  truncated?: boolean;
}

function core(sectors: Sector[]) {
  const execs: { on: string; argv: string[]; cwd: unknown; input?: unknown }[] =
    [];
  const transport: HcTransport = {
    request: async (method, params) => {
      const p = params as Record<string, unknown>;
      if (method === "hello") return { generation: 1 };
      if (method === "machine.list")
        return {
          machines: sectors.map((s) => ({
            host: s.name,
            id: s.name,
            name: s.name,
            state: s.state ?? "connected",
            target: s.name,
          })),
        };
      if (method === "machine.exec") {
        const argv = p.argv as string[];
        const s = sectors.find((x) => x.name === p.on) as Sector;
        execs.push({ on: s.name, argv, cwd: p.cwd, input: p.input });
        const reply = (stdout: string, code: number, truncated = false) => ({
          code,
          signal: null,
          ms: 1,
          stdout: b64(stdout),
          stderr: b64(""),
          timed_out: false,
          truncated,
        });
        if (argv[1] === "--version")
          return s.version === null
            ? reply("", 127)
            : reply(`${s.version}\n`, 0);
        return reply(s.stdout ?? "{}", s.code ?? 0, s.truncated ?? false);
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const session: HcSession = {
    request: (m, p) => transport.request(m, p ?? {}),
    close: () => {},
  };
  return { execs, connect: async () => session };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  const stdout: string[] = [];
  return {
    out,
    err,
    stdout,
    opts: {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      writeOut: (b: Uint8Array) => stdout.push(Buffer.from(b).toString()),
      writeErr: () => {},
    },
  };
}

const V = getVersion();

describe("fleetctl fleet ls", () => {
  test("lists this fleet and each Sector whose fleetctl answers", async () => {
    const c = core([
      { name: "windows-pc", version: V },
      { name: "old-box", version: "0.0.1" },
      { name: "bare", version: null },
      { name: "asleep", state: "disconnected", version: V },
    ]);
    const cap = capture();
    const code = await runFleetCommand(["ls", "--json"], {
      ...cap.opts,
      connect: c.connect,
    });
    expect(code).toBe(0);
    const listing = JSON.parse(cap.out[0] as string);
    expect(listing.fleets.map((f: { name: string }) => f.name)).toEqual([
      "local",
      "windows-pc",
      "old-box",
    ]);
    expect(listing.fleets[1]).toMatchObject({
      version: V,
      reachable: true,
      compatible: true,
    });
    // Task P10.SS1.SH1.T131: another release of the same major is commanded, and marked degraded for being behind.
    expect(listing.fleets[2]).toMatchObject({
      version: "0.0.1",
      compatible: true,
      differs: true,
    });
    expect(listing.fleets[2].degraded).toContain("behind");
    expect(listing.unreachable.map((u: { name: string }) => u.name)).toEqual([
      "bare",
      "asleep",
    ]);
    // the disconnected Sector is never asked
    expect(c.execs.some((e) => e.on === "asleep")).toBe(false);
  });

  // `--version` names the build too; the same release built from another commit or day, or
  // run from source, is the same version for commanding.
  test("a fleet on the same release but another build is compatible", async () => {
    const release = V.split(" ")[0] as string;
    const c = core([
      { name: "mac", version: `${release} (abc1234 2026-11-20)` },
    ]);
    const cap = capture();
    expect(
      await runFleetCommand(["ls", "--json"], {
        ...cap.opts,
        connect: c.connect,
      }),
    ).toBe(0);
    const listing = JSON.parse(cap.out[0] as string);
    expect(listing.fleets[1]).toMatchObject({
      name: "mac",
      compatible: true,
    });
  });

  test("plain output says which fleet is not commanded (a protocol break only)", async () => {
    const c = core([{ name: "new-box", version: "1.0.0" }]);
    const cap = capture();
    await runFleetCommand(["ls"], { ...cap.opts, connect: c.connect });
    expect(cap.out.join("\n")).toContain("protocol break: not commanded");
  });

  test("bad usage exits 1", async () => {
    const cap = capture();
    expect(await runFleetCommand(["rm"], cap.opts)).toBe(1);
    expect(cap.err[0]).toContain("Usage: fleetctl fleet ls");
  });
});

describe("--fleet", () => {
  test("extractFleetFlag leaves words after -- alone", () => {
    expect(
      extractFleetFlag(["--fleet", "m", "dispatch", "t1", "--json"]),
    ).toEqual({
      fleet: "m",
      cwd: undefined,
      rest: ["dispatch", "t1", "--json"],
    });
    expect(
      extractFleetFlag(["exec", "--on", "x", "--", "prog", "--fleet", "y"])
        .fleet,
    ).toBeUndefined();
    expect(extractFleetFlag(["--fleet"]).error).toBeDefined();
  });

  test("runs the command in that fleet and returns its output and code unchanged", async () => {
    const reply = '{"task":"t1","state":"running"}\n';
    const c = core([
      { name: "windows-pc", version: V, stdout: reply, code: 3 },
    ]);
    const cap = capture();
    const code = await runInFleet("windows-pc", ["dispatch", "t1", "--json"], {
      ...cap.opts,
      connect: c.connect,
      cwd: "R:/repo",
    });
    expect(code).toBe(3);
    expect(cap.stdout.join("")).toBe(reply);
    const last = c.execs.at(-1);
    expect(last?.argv).toEqual(["fleetctl", "dispatch", "t1", "--json"]);
    expect(last?.cwd).toBe("R:/repo");
  });

  // Task P30.SS1.SH1.T62: a plan item's details are typed on one machine and kept on another.
  test("words of several lines reach that fleet as they were typed", async () => {
    const desc = 'First line.\n\n"Quoted" & 100% of $HOME\n- last';
    const c = core([{ name: "mac", version: V, stdout: "", code: 0 }]);
    const words = ["plan", "set", "P1", "--desc", desc, "--root", "/x"];
    await runInFleet("mac", words, { ...capture().opts, connect: c.connect });
    expect(c.execs.at(-1)?.argv).toEqual(["fleetctl", ...words]);
  });

  test("task P10.SS1.SH1.T93: an answer herdr-core cut at its size limit fails and says so, not a success", async () => {
    const c = core([
      {
        name: "rog",
        version: V,
        stdout: '{"plan":[{"id":"P1"',
        truncated: true,
      },
    ]);
    const cap = capture();
    const code = await runInFleet("rog", ["screen", "fleet", "--json"], {
      ...cap.opts,
      connect: c.connect,
    });
    expect(code).toBe(1);
    expect(cap.err.join("\n")).toContain("cut off at herdr-core's size limit");
  });

  test("bug B49: waits for the reply as long as the command may run, not the session's 10 s", async () => {
    // The PC's screen check asked the Mac `--fleet macstudios-mac-studio screen check --here` and, failing
    // that, drew the Mac's Decisions page with `--fleet macstudios-mac-studio screen fleet`. Both run longer
    // than 10 s, so the session gave up on the reply and the Mac counted 1 decision where the PC counted 26.
    const c = core([{ name: "mac", version: V, stdout: "{}" }]);
    const asked: (number | undefined)[] = [];
    const cap = capture();
    const code = await runInFleet("mac", ["screen", "fleet", "--json"], {
      ...cap.opts,
      connect: async (opts) => {
        asked.push(opts?.timeoutMs);
        return c.connect();
      },
    });
    expect(code).toBe(0);
    expect(asked).toHaveLength(1);
    // The core lets a remote command run 600 s; the reply is waited for longer than that.
    expect(asked[0] ?? 10_000).toBeGreaterThan(600_000);
    const short: (number | undefined)[] = [];
    await runInFleet("mac", ["hq"], {
      ...cap.opts,
      commandTimeout: 30,
      connect: async (opts) => {
        short.push(opts?.timeoutMs);
        return c.connect();
      },
    });
    expect(short[0] ?? 10_000).toBeGreaterThan(30_000);
  });

  test("bug B49: screen fleet's reads of other fleets wait as long as one may run", async () => {
    const c = core([{ name: "fc-fedora", version: V, stdout: "[]" }]);
    const asked: (number | undefined)[] = [];
    const remote = hcRemote({
      version: V,
      connect: async (opts) => {
        asked.push(opts?.timeoutMs);
        return c.connect();
      },
    });
    try {
      const r = await remote.run("fc-fedora", ["spacedock", "ls", "--json"]);
      expect(r.code).toBe(0);
    } finally {
      remote.close();
    }
    // One read may run 120 s there; the reply is waited for longer than that.
    expect(asked[0] ?? 10_000).toBeGreaterThan(120_000);
  });

  test("carries any command, hq and status included", async () => {
    const c = core([{ name: "windows-pc", version: V, stdout: "ok\n" }]);
    for (const cmd of [["hq"], ["status", "--json"]]) {
      const cap = capture();
      expect(
        await runInFleet("windows-pc", cmd, {
          ...cap.opts,
          connect: c.connect,
        }),
      ).toBe(0);
    }
    expect(
      c.execs.filter((e) => e.argv[1] !== "--version").map((e) => e.argv[1]),
    ).toEqual(["hq", "status"]);
  });

  test("refuses a fleet with a protocol break (another major release), without running the command", async () => {
    const c = core([{ name: "old-box", version: "1.0.0" }]);
    const cap = capture();
    expect(
      await runInFleet("old-box", ["dispatch", "t1"], {
        ...cap.opts,
        connect: c.connect,
      }),
    ).toBe(1);
    expect(cap.err[0]).toContain("protocol break");
    expect(c.execs.every((e) => e.argv[1] === "--version")).toBe(true);
  });

  // Bug B18: the New Secret form saves on another fleet with `--fleet <sector> secret set <name> --value-file <path>`.
  // The path is on this machine; the value goes to the other fleetctl on standard input, never on a command line.
  test("carries a secret's value file to the other fleet on standard input", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fc-b18-"));
    try {
      const file = join(dir, "v.tmp");
      writeFileSync(file, "sk-secret-value");
      const c = core([{ name: "mac-studio", version: V, stdout: "set k\n" }]);
      const cap = capture();
      const code = await runInFleet(
        "mac-studio",
        ["secret", "set", "k", "--value-file", file, "--kind", "openai"],
        { ...cap.opts, connect: c.connect },
      );
      expect(code).toBe(0);
      const last = c.execs.at(-1);
      expect(last?.argv).toEqual([
        "fleetctl",
        "secret",
        "set",
        "k",
        "-",
        "--kind",
        "openai",
      ]);
      expect(JSON.stringify(last?.argv)).not.toContain("sk-secret-value");
      expect(Buffer.from(String(last?.input), "base64").toString()).toBe(
        "sk-secret-value",
      );
      // the file this machine made is gone
      expect(existsSync(file)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Task P33.SS1.SH2.T9: the dialog that splits a ticket of a plan on another machine makes its file here.
  test("carries the file of a split on standard input, and leaves it where it is", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fc-p33-"));
    try {
      const file = join(dir, "split.json");
      writeFileSync(file, '{"tickets":["é"]}');
      const c = core([{ name: "mac-studio", version: V, stdout: "{}\n" }]);
      const cap = capture();
      const args = ["task", "split", "P1", "--file", file, "--root", "/r"];
      expect(
        await runInFleet("mac-studio", args, {
          ...cap.opts,
          connect: c.connect,
        }),
      ).toBe(0);
      const last = c.execs.at(-1);
      expect(last?.argv.slice(3)).toEqual([
        "P1",
        "--file",
        "-",
        "--root",
        "/r",
      ]);
      expect(Buffer.from(String(last?.input), "base64").toString("utf8")).toBe(
        '{"tickets":["é"]}',
      );
      expect(existsSync(file)).toBe(true);
      // The file of a split Planet too (task P33.SS1.SH2.T6).
      expect(carryValueFile(["plan", "regroup", "--file", file])).toMatchObject(
        { args: ["plan", "regroup", "--file", "-"] },
      );
      expect(carryValueFile(["task", "split", "P1", "--file", "/no"])).toEqual({
        error: "cannot read --file /no",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("carryValueFile leaves other commands alone and names an unreadable file", () => {
    expect(carryValueFile(["secret", "set", "k", "v"])).toEqual({
      args: ["secret", "set", "k", "v"],
    });
    expect(carryValueFile(["dispatch", "--value-file", "x"])).toEqual({
      args: ["dispatch", "--value-file", "x"],
    });
    expect(
      carryValueFile([
        "secret",
        "set",
        "--kind",
        "x",
        "k",
        "--value-file",
        "/no/such/file",
      ]),
    ).toEqual({ error: "cannot read --value-file /no/such/file" });
  });

  test("refuses a fleet that does not answer", async () => {
    const c = core([{ name: "bare", version: null }]);
    const cap = capture();
    expect(
      await runInFleet("bare", ["hq"], { ...cap.opts, connect: c.connect }),
    ).toBe(1);
    expect(cap.err[0]).toContain("not reachable");
  });

  test("main routes --fleet and rejects a missing sector name", async () => {
    const err: string[] = [];
    expect(
      await main(
        ["--fleet"],
        () => {},
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(err[0]).toContain("--fleet needs a sector name");
  });
});

// Live: a private core has no Sectors, so only this machine's own fleet is listed.
const hc = findHc();
describe("fleet ls against a private core", () => {
  test.skipIf(hc === undefined)("lists only this machine's fleet", async () => {
    const pc = startPrivateCore(hc as string);
    try {
      const cap = capture();
      const code = await runFleetCommand(["ls", "--json"], {
        ...cap.opts,
        connectOptions: { env: pc.env },
      });
      expect(code).toBe(0);
      const listing = JSON.parse(cap.out[0] as string);
      expect(listing.fleets).toHaveLength(1);
      expect(listing.fleets[0]).toMatchObject({ name: "local", version: V });
      expect(listing.unreachable).toEqual([]);
    } finally {
      pc.stop();
    }
  });
});

describe("another fleet's output reaches a pipe whole (P1.SS2.SH1.T11)", () => {
  // process.stdout.write into a pipe is asynchronous in Bun; process.exit cut the PC's 172 KB
  // `shipslog --json` at 131072 bytes and the Ship's Log could not parse it.
  // Through a shell pipe, as the screens and `| wc -c` read it (a direct reader drains too fast to show it).
  test.skipIf(process.platform === "win32")(
    "writeStdout has written everything before the process exits",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "fleet-pipe-"));
      // Not .pathname: Bun 1.5 writes a "~" in the folder's name as %7E there.
      const sector = fileURLToPath(
        new URL("../src/sector.ts", import.meta.url),
      );
      const script = join(dir, "w.ts");
      writeFileSync(
        script,
        `import { writeStdout } from ${JSON.stringify(sector)};
await writeStdout(new TextEncoder().encode("x".repeat(300000)));
process.exit(0);
`,
      );
      const r = Bun.spawnSync([
        "sh",
        "-c",
        `"${process.execPath}" "${script}" | wc -c`,
      ]);
      rmSync(dir, { recursive: true, force: true });
      expect(Number(r.stdout.toString().trim())).toBe(300000);
    },
  );
});

describe("the screens' fleet data commands a fleet on the same release (P1.SS2.SH1.T11)", () => {
  // The Mac was upgraded to another build than the PC; `screen fleet` refused the PC
  // ("runs fleetctl 0.1.0 (2fc6c4f …), this is 0.1.0 (e8b0c4c …)") while `--fleet` commanded it,
  // so the window listed none of the PC's spacedocks.
  test("another build of the same release answers; only a protocol break is refused (T131)", async () => {
    const release = V.split(" ")[0] as string;
    const c = core([
      { name: "pc", version: `${release} (abc1234 2026-11-20)`, stdout: "[]" },
      { name: "old", version: "1.0.0", stdout: "[]" },
    ]);
    const remote = hcRemote({ connect: c.connect, version: V });
    try {
      const ok = await remote.run("pc", ["spacedock", "ls", "--json"]);
      expect(ok.code).toBe(0);
      expect(ok.stdout).toBe("[]");
      const old = await remote.run("old", ["spacedock", "ls", "--json"]);
      expect(old.code).toBe(1);
      expect(old.stderr).toContain("protocol break");
    } finally {
      remote.close();
    }
  });
});
