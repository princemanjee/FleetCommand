// Task P10.SS1.SH1.T10: a Sector's herdr-core is started by the system (launchd on the Mac), so
// its PATH is only /usr/bin:/bin:/usr/sbin:/sbin and the bare name `fleetctl` cannot start there
// (spawn_failed); the Mac's fleetctl lives in ~/.local/bin. These tests run `fleet ls`, `--fleet`
// and FleetView's remote reads (the spend totals path) against a fake core whose Sector behaves
// like that Mac, and check the install path is found and used.
// The same command on macOS and Windows: bun test test/remote-fleetctl-path.test.ts

import { describe, expect, test } from "bun:test";
import {
  askVersion,
  findFleetctlLine,
  runFleetCommand,
  runInFleet,
} from "../src/fleets.ts";
import { createHcClient, HcRpcError } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { hcRemote } from "../src/screen-fleet.ts";
import { getVersion } from "../src/version.ts";

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
const V = getVersion();
// What the shell line printed for "$HOME/.local/bin/fleetctl" (any full path will do here).
const MAC_FLEETCTL = "/var/fleet-home/.local/bin/fleetctl";

interface FakeSector {
  name: string;
  /** Programs this Sector's core can start by argv[0] (its PATH and full paths). */
  starts: string[];
  /** What its shell line finds among the install paths; undefined: none. */
  installed?: string;
}

function core(sectors: FakeSector[]) {
  const execs: { on: string; argv?: string[]; line?: string }[] = [];
  const reply = (stdout: string, code = 0) => ({
    code,
    signal: null,
    ms: 1,
    stdout: b64(stdout),
    stderr: b64(""),
    timed_out: false,
    truncated: false,
  });
  const request = async (method: string, params?: unknown) => {
    const p = (params ?? {}) as Record<string, unknown>;
    if (method === "hello") return { generation: 1 };
    if (method === "machine.list")
      return {
        machines: sectors.map((s) => ({
          host: s.name,
          id: s.name,
          name: s.name,
          state: "connected",
          target: s.name,
        })),
      };
    if (method === "machine.exec") {
      const s = sectors.find((x) => x.name === p.on) as FakeSector;
      if (typeof p.line === "string") {
        execs.push({ on: s.name, line: p.line });
        return s.installed === undefined
          ? reply("", 1)
          : reply(`${s.installed}`, 0);
      }
      const argv = p.argv as string[];
      execs.push({ on: s.name, argv });
      if (!s.starts.includes(argv[0] as string))
        throw new HcRpcError({
          code: -32000,
          message: `cannot start ${argv[0]}: No such file or directory (os error 2)`,
          data: { kind: "spawn_failed" },
        });
      if (argv[1] === "--version") return reply(`${V}\n`);
      return reply('{"spend":"mac"}');
    }
    throw new Error(`unexpected ${method}`);
  };
  const session: HcSession = { request, close: () => {} };
  return { execs, connect: async () => session, session };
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

const mac: FakeSector = {
  name: "mac",
  starts: [MAC_FLEETCTL],
  installed: MAC_FLEETCTL,
};

describe("fleetctl not on the other Sector's core PATH", () => {
  test("the shell line looks in ~/.local/bin first and prints a full path", () => {
    const line = findFleetctlLine();
    expect(line).toContain('"$HOME/.local/bin/fleetctl"');
    expect(line.indexOf(".local/bin")).toBeLessThan(
      line.indexOf("/opt/homebrew"),
    );
  });

  test("fleet ls lists the Mac as reachable, not spawn_failed", async () => {
    const c = core([mac]);
    const cap = capture();
    expect(
      await runFleetCommand(["ls", "--json"], {
        ...cap.opts,
        connect: c.connect,
      }),
    ).toBe(0);
    const listing = JSON.parse(cap.out[0] as string);
    expect(listing.unreachable).toEqual([]);
    expect(listing.fleets.map((f: { name: string }) => f.name)).toEqual([
      "local",
      "mac",
    ]);
    expect(listing.fleets[1]).toMatchObject({ version: V, compatible: true });
  });

  test("--fleet runs the command through the full path", async () => {
    const c = core([mac]);
    const cap = capture();
    expect(
      await runInFleet("mac", ["spend", "--json"], {
        ...cap.opts,
        connect: c.connect,
      }),
    ).toBe(0);
    expect(c.execs.at(-1)?.argv).toEqual([MAC_FLEETCTL, "spend", "--json"]);
    expect(cap.stdout.join("")).toBe('{"spend":"mac"}');
  });

  test("FleetView's remote reads (the totals) use the full path, found once", async () => {
    const c = core([mac]);
    const remote = hcRemote({ connect: c.connect, version: V });
    try {
      const a = await remote.run("mac", ["screen", "snapshot", "--json"]);
      const b = await remote.run("mac", ["spend", "--json"]);
      expect(a.code).toBe(0);
      expect(b.code).toBe(0);
      expect(b.stdout).toBe('{"spend":"mac"}');
    } finally {
      remote.close();
    }
    const lines = c.execs.filter((e) => e.line !== undefined);
    expect(lines.length).toBe(1);
    const commands = c.execs.filter(
      (e) => e.argv !== undefined && e.argv[1] !== "--version",
    );
    expect(commands.map((e) => e.argv?.[0])).toEqual([
      MAC_FLEETCTL,
      MAC_FLEETCTL,
    ]);
  });

  test("a Sector whose fleetctl is on PATH keeps the bare name and is never searched", async () => {
    const c = core([{ name: "pc", starts: ["fleetctl"] }]);
    const a = await askVersion(createHcClient(c.session), "pc", "fleetctl");
    expect(a).toEqual({ version: V, program: "fleetctl" });
    expect(c.execs.some((e) => e.line !== undefined)).toBe(false);
  });

  test("no fleetctl installed anywhere stays unreachable with the core's reason", async () => {
    const c = core([{ name: "bare", starts: [] }]);
    const a = await askVersion(createHcClient(c.session), "bare", "fleetctl");
    expect("reason" in a && a.reason).toContain("spawn_failed");
  });

  test("a program named by FLEETCTL_REMOTE_PROGRAM is used as given, never replaced", async () => {
    const c = core([mac]);
    const a = await askVersion(
      createHcClient(c.session),
      "mac",
      "/custom/fleetctl",
    );
    expect("reason" in a).toBe(true);
    expect(c.execs.some((e) => e.line !== undefined)).toBe(false);
  });
});
