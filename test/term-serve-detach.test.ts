// `fleetctl term serve --detach` and `--stop` (task P22.SS2.SH1.T3). The detached child is run in this
// process (the stand-in spawn calls runTermServeCommand with the argv --detach built), against a fake
// core, so the record file, the reuse, the fleet.bridge label and the self-ending are all checked
// without starting a real program. The bridge itself is the real one, on a real loopback port.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HcSession } from "../src/herdr/transport.ts";
import {
  BRIDGE_LABEL,
  type BridgeRecord,
  bridgeRecordFile,
  forwardRecordFile,
  readBridgeRecord,
  runTermServeCommand,
  type TermDeps,
} from "../src/term-cli.ts";

const tmp = mkdtempSync(join(tmpdir(), "fleet-term-detach-"));
const stops: AbortController[] = [];
const runs: Promise<number>[] = [];

afterEach(async () => {
  for (const c of stops.splice(0)) c.abort();
  await Promise.all(runs.splice(0));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

interface Call {
  method: string;
  params: Record<string, unknown>;
}

// A fake herdr-core with one terminal; `state` can be changed to finish it.
function fakeCore(address = "t7") {
  const calls: Call[] = [];
  const term = { state: "live" as string };
  const session = (): HcSession => ({
    request: async (method, params = {}) => {
      const p = params as Record<string, unknown>;
      calls.push({ method, params: p });
      if (method === "hello") return { generation: 1 };
      if (method === "terminal.list")
        return {
          terminals: [
            {
              address,
              name: "shell",
              state: term.state,
              labels: { "fleet.role": "shell" },
            },
          ],
        };
      if (method === "terminal.get")
        return { address, state: term.state, cwd: "/w", argv: ["zsh"] };
      if (method === "terminal.read")
        return { text: "hello from t7\n", complete: true };
      if (method === "terminal.label") return { address };
      throw new Error(`unexpected ${method}`);
    },
    close: () => {},
  });
  const labels = () =>
    calls
      .filter((c) => c.method === "terminal.label")
      .map((c) => c.params.labels as Record<string, string>);
  return { calls, term, session, labels };
}

function deps(
  fleetHome: string,
  core: ReturnType<typeof fakeCore>,
  extra: Partial<TermDeps> = {},
): TermDeps & { outLines: string[]; errLines: string[]; spawned: string[][] } {
  const outLines: string[] = [];
  const errLines: string[] = [];
  const spawned: string[][] = [];
  const d: TermDeps & {
    outLines: string[];
    errLines: string[];
    spawned: string[][];
  } = {
    outLines,
    errLines,
    spawned,
    out: (l) => outLines.push(l),
    err: (l) => errLines.push(l),
    fleetHome,
    connect: async () => core.session(),
    pollMs: 0,
    infoEveryMs: 0,
    self: ["fleetctl-under-test"],
    timeoutMs: 5000,
    // The child runs here: same pid as this process, so "alive" holds until it is stopped.
    spawnSelf: (argv) => {
      spawned.push(argv);
      const stop = new AbortController();
      stops.push(stop);
      const childErr: string[] = [];
      runs.push(
        runTermServeCommand(argv.slice(3), {
          out: () => {},
          err: (l) => childErr.push(l),
          fleetHome,
          connect: async () => core.session(),
          pollMs: 0,
          infoEveryMs: 0,
          signal: stop.signal,
          watchEveryMs: extra.watchEveryMs ?? 0,
          finishedGraceMs: extra.finishedGraceMs ?? 0,
        }),
      );
      return { pid: process.pid };
    },
    end: () => {
      for (const c of stops.splice(0)) c.abort();
    },
    ...extra,
  };
  return d;
}

function home(name: string): string {
  return join(tmp, name);
}

describe("term serve --detach", () => {
  test("starts once and records its port, token and pid; a second start reuses it", async () => {
    const fh = home("once");
    const core = fakeCore();
    const d = deps(fh, core);
    expect(
      await runTermServeCommand(["t7", "--look-only", "--detach", "--json"], d),
    ).toBe(0);
    expect(d.errLines).toEqual([]);
    const first = JSON.parse(d.outLines[0] as string);
    expect(first).toMatchObject({
      kind: "bridge",
      terminal: "t7",
      hostname: "127.0.0.1",
      lookOnly: true,
      pid: process.pid,
      state: "live",
      reused: false,
    });
    expect(first.port).toBeGreaterThan(0);
    expect(first.url).toBe(`ws://127.0.0.1:${first.port}/`);
    // The child got the terminal and its record file, and no token on its command line.
    expect(d.spawned).toHaveLength(1);
    const argv = d.spawned[0] as string[];
    expect(argv.slice(0, 3)).toEqual(["fleetctl-under-test", "term", "serve"]);
    expect(argv).toContain("--look-only");
    expect(argv).not.toContain("--token");
    expect(argv[argv.indexOf("--terminal") + 1]).toBe("t7");
    expect(argv[argv.indexOf("--record") + 1]).toBe(
      bridgeRecordFile(fh, "t7", true),
    );
    const rec = readBridgeRecord(
      bridgeRecordFile(fh, "t7", true),
    ) as BridgeRecord;
    expect(rec.port).toBe(first.port);
    expect(rec.token).toBe(first.token);

    // The herdr API path: the label carries the address and state.
    const set = core.labels().at(-1) as Record<string, string>;
    expect(Object.keys(set)).toEqual([`${BRIDGE_LABEL}.look`]);
    expect(JSON.parse(set[`${BRIDGE_LABEL}.look`] as string)).toEqual({
      port: first.port,
      token: first.token,
      pid: process.pid,
      state: "live",
      lookOnly: true,
    });

    d.outLines.length = 0;
    expect(
      await runTermServeCommand(["t7", "--look-only", "--detach", "--json"], d),
    ).toBe(0);
    const second = JSON.parse(d.outLines[0] as string);
    expect(second.reused).toBe(true);
    expect(second.port).toBe(first.port);
    expect(second.token).toBe(first.token);
    expect(d.spawned).toHaveLength(1);
  });

  test("a full bridge and a look-only one are separate records and labels", async () => {
    const fh = home("modes");
    const core = fakeCore();
    const d = deps(fh, core);
    expect(await runTermServeCommand(["t7", "--detach", "--json"], d)).toBe(0);
    expect(existsSync(bridgeRecordFile(fh, "t7", false))).toBe(true);
    expect(existsSync(bridgeRecordFile(fh, "t7", true))).toBe(false);
    expect(Object.keys(core.labels().at(-1) ?? {})).toEqual([BRIDGE_LABEL]);
  });

  test("--stop ends it, removes the record and clears the label", async () => {
    const fh = home("stop");
    const core = fakeCore();
    const d = deps(fh, core);
    await runTermServeCommand(["t7", "--look-only", "--detach", "--json"], d);
    d.outLines.length = 0;
    expect(
      await runTermServeCommand(["t7", "--look-only", "--stop", "--json"], d),
    ).toBe(0);
    expect(JSON.parse(d.outLines[0] as string)).toMatchObject({
      stopped: true,
      terminal: "t7",
    });
    await Promise.all(runs.splice(0));
    expect(existsSync(bridgeRecordFile(fh, "t7", true))).toBe(false);
    expect(core.labels().at(-1)).toEqual({ [`${BRIDGE_LABEL}.look`]: "" });
    // Nothing running: --stop says so.
    d.errLines.length = 0;
    expect(await runTermServeCommand(["t7", "--look-only", "--stop"], d)).toBe(
      1,
    );
    expect(d.errLines.join("\n")).toContain("no detached bridge for t7");
  });

  test("a detached bridge ends by itself once its terminal has finished", async () => {
    const fh = home("finish");
    const core = fakeCore();
    const d = deps(fh, core, { watchEveryMs: 10, finishedGraceMs: 0 });
    await runTermServeCommand(["t7", "--look-only", "--detach", "--json"], d);
    expect(existsSync(bridgeRecordFile(fh, "t7", true))).toBe(true);
    core.term.state = "finished";
    const code = await Promise.race([
      runs[0],
      new Promise<string>((r) => setTimeout(() => r("still running"), 3000)),
    ]);
    expect(code).toBe(0);
    expect(existsSync(bridgeRecordFile(fh, "t7", true))).toBe(false);
    expect(core.labels().at(-1)).toEqual({ [`${BRIDGE_LABEL}.look`]: "" });
  });

  test("a record whose bridge is gone is replaced by a new start", async () => {
    const fh = home("stale");
    const core = fakeCore();
    const d = deps(fh, core, { alive: (pid) => pid === process.pid });
    const file = bridgeRecordFile(fh, "t7", true);
    await runTermServeCommand(["t7", "--look-only", "--detach"], d); // makes the folder
    for (const c of stops.splice(0)) c.abort();
    await Promise.all(runs.splice(0));
    writeFileSync(
      file,
      JSON.stringify({ pid: 999_999, port: 1, token: "old", terminal: "t7" }),
    );
    d.outLines.length = 0;
    d.spawned.length = 0;
    expect(
      await runTermServeCommand(["t7", "--look-only", "--detach", "--json"], d),
    ).toBe(0);
    expect(d.spawned).toHaveLength(1);
    const r = JSON.parse(d.outLines[0] as string);
    expect(r.reused).toBe(false);
    expect(r.token).not.toBe("old");
  });

  test("a child that dies before listening fails with what it wrote", async () => {
    const fh = home("dies");
    const core = fakeCore();
    const d = deps(fh, core, {
      alive: () => false,
      spawnSelf: (_argv, logFile) => {
        writeFileSync(logFile, "starting\nport already in use\n");
        return { pid: 999_998 };
      },
    });
    expect(await runTermServeCommand(["t7", "--detach"], d)).toBe(1);
    expect(d.errLines.join("\n")).toContain(
      "the detached bridge for t7 did not start: it exited (port already in use)",
    );
  });

  test("by default the bridge runs in a terminal of its own that the core keeps, so hc exec cannot end it", async () => {
    const fh = home("core-launch");
    const core = fakeCore();
    const asked: Record<string, unknown>[] = [];
    // The core starts the bridge: here, the same in-process child the other tests use.
    const base = core.session;
    const session = (): HcSession => {
      const s = base();
      return {
        close: s.close,
        request: async (method, params = {}) => {
          const p = params as Record<string, unknown>;
          if (method === "terminal.run") {
            asked.push(p);
            const stop = new AbortController();
            stops.push(stop);
            const argv = p.argv as string[];
            const child = runTermServeCommand(argv.slice(3), {
              out: () => {},
              err: () => {},
              fleetHome: fh,
              connect: async () => base(),
              pollMs: 0,
              infoEveryMs: 0,
              signal: stop.signal,
              watchEveryMs: 0,
            });
            runs.push(child);
            return { address: "t99", state: "live" };
          }
          if (method === "terminal.get" && p.terminal === "t99")
            return { address: "t99", state: "live" };
          return s.request(method, p);
        },
      };
    };
    const out: string[] = [];
    const err: string[] = [];
    expect(
      await runTermServeCommand(["t7", "--look-only", "--detach", "--json"], {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        fleetHome: fh,
        connect: async () => session(),
        self: ["fleetctl-under-test"],
        timeoutMs: 5000,
      }),
    ).toBe(0);
    expect(err).toEqual([]);
    const run = asked[0] as Record<string, unknown>;
    expect(run).toMatchObject({
      env: { FLEET_HOME: fh },
      labels: { "fleet.role": "bridge", "fleet.bridge.for": "t7" },
      name: "bridge-t7-look",
      no_parent: true,
      outlive_parent: true,
      no_notify: true,
      rm: true,
    });
    expect((run.argv as string[]).slice(0, 3)).toEqual([
      "fleetctl-under-test",
      "term",
      "serve",
    ]);
    expect(JSON.parse(out[0] as string)).toMatchObject({
      terminal: "t7",
      reused: false,
    });
  });

  test("refuses --detach with --stop, and --record by hand", async () => {
    const d = deps(home("args"), fakeCore());
    expect(await runTermServeCommand(["t7", "--detach", "--stop"], d)).toBe(2);
    expect(
      await runTermServeCommand(["t7", "--detach", "--record", "/x.json"], d),
    ).toBe(2);
  });

  test("a detached forward to another Sector is reused while it answers", async () => {
    const fh = home("fwd");
    const file = forwardRecordFile(fh, "pc", 4100);
    const rec: BridgeRecord = {
      kind: "forward",
      terminal: "",
      hostname: "127.0.0.1",
      port: 4101,
      url: "ws://127.0.0.1:4101/",
      token: "tok",
      lookOnly: false,
      pid: process.pid,
      started: "2026-12-20T00:00:00.000Z",
      state: "live",
      sector: "pc",
      remotePort: 4100,
    };
    await runTermServeCommand(["t7", "--detach"], deps(fh, fakeCore())); // makes the folder
    for (const c of stops.splice(0)) c.abort();
    await Promise.all(runs.splice(0));
    writeFileSync(file, JSON.stringify(rec));
    let forwards = 0;
    const d = deps(fh, fakeCore(), {
      accepts: async (port) => port === 4101,
      spawnForward: () => {
        forwards++;
        return { pid: 1 };
      },
      sshHost: async (s) => s,
    });
    expect(
      await runTermServeCommand(
        [
          "--on",
          "pc",
          "--remote-port",
          "4100",
          "--token",
          "tok",
          "--detach",
          "--json",
        ],
        d,
      ),
    ).toBe(0);
    expect(forwards).toBe(0);
    expect(JSON.parse(d.outLines[0] as string)).toMatchObject({
      kind: "forward",
      port: 4101,
      reused: true,
    });
  });
});
