// Task P10.SS1.SH1.T237: `fleetctl --fleet <machine> <command>` asked that machine's `fleetctl --version` before every
// command, so each FleetView read of another machine started two programs there (on 24 Dec the PC's herdr-core started
// 18 of `--version` beside 19 of `stats --json` in 40 s). The answer is now kept per machine in the fleet home and
// asked again only when the program there changed: the kept version rides along as `--expect-version`, and a fleetctl
// that is no longer that build refuses before doing anything, so the caller asks once more and sends again.
// bun test test/t237-kept-versions.test.ts

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { runInFleet } from "../src/fleets.ts";
import type { HcTransport } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import {
  EXPECT_FLAG,
  fileKeptVersions,
  memoryKeptVersions,
  UNCHECKED_KEEP_MS,
  VERSION_CHANGED_CODE,
} from "../src/kept-versions.ts";
import { getVersion } from "../src/version.ts";

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
const V = getVersion();

/** A fake core with one machine whose fleetctl is `box.version`; `box.knowsFlag` false: a fleetctl from before the flag. */
function core(box: { version: string; knowsFlag: boolean; gone?: boolean }) {
  const execs: string[][] = [];
  const reply = (stdout: string, code: number, stderr = "") => ({
    code,
    signal: null,
    ms: 1,
    stdout: b64(stdout),
    stderr: b64(stderr),
    timed_out: false,
    truncated: false,
  });
  const transport: HcTransport = {
    request: async (method, params) => {
      const p = params as Record<string, unknown>;
      if (method === "hello") return { generation: 1 };
      if (method === "machine.list")
        return {
          machines: [
            {
              host: "pc",
              id: "pc",
              name: "pc",
              state: "connected",
              target: "pc",
            },
          ],
        };
      if (method === "machine.exec") {
        const argv = [...(p.argv as string[])];
        execs.push([...argv]);
        if (argv[1] === "--version") return reply(`${box.version}\n`, 0);
        if (argv[1] === EXPECT_FLAG) {
          if (!box.knowsFlag)
            return reply("", 1, "Usage: fleetctl <command> [options]\n");
          if (argv[2] !== box.version)
            return reply(
              "",
              VERSION_CHANGED_CODE,
              "fleetctl: the installed fleetctl changed\n",
            );
          argv.splice(1, 2);
        }
        return reply(`ran ${argv.slice(1).join(" ")}\n`, 0);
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
  const err: string[] = [];
  const stdout: string[] = [];
  return {
    err,
    stdout,
    opts: {
      out: () => {},
      err: (l: string) => err.push(l),
      writeOut: (b: Uint8Array) => stdout.push(Buffer.from(b).toString()),
      writeErr: () => {},
    },
  };
}

const versionAsks = (execs: string[][]) =>
  execs.filter((a) => a[1] === "--version").length;

describe("the other machine's version is kept", () => {
  test("ten reads ask --version once, and each read starts one program there", async () => {
    const c = core({ version: V, knowsFlag: true });
    const kept = memoryKeptVersions();
    for (let i = 0; i < 10; i++) {
      const cap = capture();
      const code = await runInFleet("pc", ["stats", "--json"], {
        ...cap.opts,
        connect: c.connect,
        keptVersions: kept,
      });
      expect(code).toBe(0);
      expect(cap.stdout.join("")).toBe("ran stats --json\n");
    }
    expect(versionAsks(c.execs)).toBe(1);
    expect(c.execs).toHaveLength(11);
    expect(c.execs.at(-1)).toEqual([
      "fleetctl",
      EXPECT_FLAG,
      V,
      "stats",
      "--json",
    ]);
  });

  test("a new program there is noticed on the next read: asked again once, and the read still answers", async () => {
    const box = { version: V, knowsFlag: true };
    const c = core(box);
    const kept = memoryKeptVersions();
    await runInFleet("pc", ["stats", "--json"], {
      ...capture().opts,
      connect: c.connect,
      keptVersions: kept,
    });
    box.version = `${V.split(" ")[0]} (newbuild 2026-12-25)`;
    const cap = capture();
    const code = await runInFleet("pc", ["stats", "--json"], {
      ...cap.opts,
      connect: c.connect,
      keptVersions: kept,
    });
    expect(code).toBe(0);
    expect(cap.stdout.join("")).toBe("ran stats --json\n");
    expect(versionAsks(c.execs)).toBe(2);
    expect(kept.get("pc")?.version).toBe(box.version);
  });

  test("a fleetctl from before the flag: sent once more without it, then kept for a while without the check", async () => {
    const c = core({ version: V, knowsFlag: false });
    const kept = memoryKeptVersions();
    for (let i = 0; i < 3; i++) {
      const cap = capture();
      expect(
        await runInFleet("pc", ["stats", "--json"], {
          ...cap.opts,
          connect: c.connect,
          keptVersions: kept,
        }),
      ).toBe(0);
      expect(cap.stdout.join("")).toBe("ran stats --json\n");
    }
    expect(versionAsks(c.execs)).toBe(1);
    // One refused try with the flag; every other read is one program.
    expect(c.execs.filter((a) => a[1] === EXPECT_FLAG)).toHaveLength(1);
    expect(c.execs).toHaveLength(1 + 1 + 3);
    expect(kept.get("pc")?.checks).toBe(false);
  });

  test("an unchecked answer is asked again after UNCHECKED_KEEP_MS", async () => {
    let now = 1_000_000;
    const c = core({ version: V, knowsFlag: false });
    const kept = memoryKeptVersions(() => now);
    await runInFleet("pc", ["stats"], {
      ...capture().opts,
      connect: c.connect,
      keptVersions: kept,
    });
    now += UNCHECKED_KEEP_MS - 1;
    await runInFleet("pc", ["stats"], {
      ...capture().opts,
      connect: c.connect,
      keptVersions: kept,
    });
    expect(versionAsks(c.execs)).toBe(1);
    now += 2;
    await runInFleet("pc", ["stats"], {
      ...capture().opts,
      connect: c.connect,
      keptVersions: kept,
    });
    expect(versionAsks(c.execs)).toBe(2);
  });

  test("the kept answers are shared by every fleetctl on this machine (a file in the fleet home)", async () => {
    const home = mkdtempSync(join(tmpdir(), "t237-kept-"));
    try {
      const c = core({ version: V, knowsFlag: true });
      await runInFleet("pc", ["stats"], {
        ...capture().opts,
        connect: c.connect,
        keptVersions: fileKeptVersions(home),
      });
      await runInFleet("pc", ["stats"], {
        ...capture().opts,
        connect: c.connect,
        keptVersions: fileKeptVersions(home),
      });
      expect(versionAsks(c.execs)).toBe(1);
      expect(fileKeptVersions(home).get("pc")?.version).toBe(V);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("with no kept answers given, every command asks as before", async () => {
    const c = core({ version: V, knowsFlag: true });
    await runInFleet("pc", ["stats"], {
      ...capture().opts,
      connect: c.connect,
    });
    await runInFleet("pc", ["stats"], {
      ...capture().opts,
      connect: c.connect,
    });
    expect(versionAsks(c.execs)).toBe(2);
    expect(c.execs.at(-1)).toEqual(["fleetctl", "stats"]);
  });
});

describe(`fleetctl ${EXPECT_FLAG}`, () => {
  const out: string[] = [];
  const err: string[] = [];
  afterAll(() => {});
  test("this build: the command runs as without it", async () => {
    out.length = 0;
    const code = await main(
      [EXPECT_FLAG, V, "--version"],
      (l) => out.push(l),
      (l) => err.push(l),
    );
    expect(code).toBe(0);
    expect(out).toEqual([V]);
  });
  test("another build: refuses before doing anything, with its own exit code", async () => {
    err.length = 0;
    out.length = 0;
    const code = await main(
      [EXPECT_FLAG, "0.0.1 (old 2026-01-01)", "--version"],
      (l) => out.push(l),
      (l) => err.push(l),
    );
    expect(code).toBe(VERSION_CHANGED_CODE);
    expect(out).toEqual([]);
    expect(err.join("\n")).toContain("the installed fleetctl changed");
  });
  test("with no version after it: a usage error", async () => {
    err.length = 0;
    expect(
      await main(
        [EXPECT_FLAG],
        () => {},
        (l) => err.push(l),
      ),
    ).toBe(1);
  });
});
