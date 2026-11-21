// Plan task 32: Sectors, remote exec and remote files. The unit tests run the
// wrappers and the two commands against a fake transport, so they need no
// running core. The live tests ask the real core read-only (machine.list,
// machine.exec of `git --version`) and skip themselves when no core runs or no
// Sector is connected; they never create, signal or remove a terminal.
// The same command on macOS and Windows: bun test test/sector.test.ts
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { createHcClient, type HcTransport } from "../src/herdr/client.ts";
import {
  connectHc,
  HcCoreNotRunningError,
  hcProgram,
  type HcSession,
} from "../src/herdr/transport.ts";
import {
  editSectorFile,
  execLineOnSector,
  execOnSector,
  listSectors,
  readSectorFile,
  runExecCommand,
  runOnSector,
  hereMachine,
  osLabel,
  runSectorCommand,
  writeSectorFile,
} from "../src/sector.ts";

interface Call {
  method: string;
  params: Record<string, unknown>;
}

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");

function fake(replies: Record<string, unknown>): {
  transport: HcTransport;
  calls: Call[];
} {
  const calls: Call[] = [];
  return {
    calls,
    transport: {
      request: async (method, params) => {
        calls.push({ method, params: params as Record<string, unknown> });
        if (method === "hello") return { generation: 1 };
        if (!(method in replies)) throw new Error(`unexpected ${method}`);
        return replies[method];
      },
    },
  };
}

const machines = {
  machines: [
    {
      host: "mac",
      id: "abc",
      name: "mac-studio",
      state: "connected",
      target: "me@mac.local",
      version: "0.1.21",
    },
  ],
};

function session(transport: HcTransport): HcSession {
  return {
    request: (m, p) => transport.request(m, p ?? {}),
    close: () => {},
  };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    out,
    err,
    stdout,
    stderr,
    opts: {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      writeOut: (b: Uint8Array) => stdout.push(Buffer.from(b).toString()),
      writeErr: (b: Uint8Array) => stderr.push(Buffer.from(b).toString()),
    },
  };
}

describe("wrappers", () => {
  test("listSectors returns machine.list unchanged", async () => {
    const f = fake({ "machine.list": machines });
    expect(await listSectors(createHcClient(f.transport))).toEqual(machines);
    expect(f.calls.at(-1)).toEqual({ method: "machine.list", params: {} });
  });

  test("execOnSector sends argv and on, decodes the output", async () => {
    const f = fake({
      "machine.exec": {
        code: 0,
        ms: 5,
        stdout: b64("git version 2.50.1\n"),
        stderr: "",
        timed_out: false,
        truncated: false,
      },
    });
    const r = await execOnSector(
      createHcClient(f.transport),
      ["git", "--version"],
      { on: "mac-studio", timeout: 30 },
    );
    expect(Buffer.from(r.stdout).toString()).toBe("git version 2.50.1\n");
    expect(r.code).toBe(0);
    expect(f.calls.at(-1)?.method).toBe("machine.exec");
    expect(f.calls.at(-1)?.params).toMatchObject({
      argv: ["git", "--version"],
      on: "mac-studio",
      timeout: 30,
    });
  });

  test("execOnSector refuses an empty program and execLineOnSector sends a line", async () => {
    const f = fake({
      "machine.exec": {
        code: 3,
        ms: 1,
        stdout: "",
        stderr: b64("x"),
        timed_out: false,
        truncated: false,
      },
    });
    const client = createHcClient(f.transport);
    await expect(execOnSector(client, [])).rejects.toThrow("needs a program");
    const r = await execLineOnSector(client, "echo a | wc", {
      on: "m",
      input: new Uint8Array([104, 105]),
    });
    expect(r.code).toBe(3);
    expect(f.calls.at(-1)?.params).toMatchObject({
      line: "echo a | wc",
      on: "m",
      input: b64("hi"),
    });
  });

  test("run and the three file methods send `on` and encode the data", async () => {
    const f = fake({
      "terminal.run": { address: "m/t1" },
      "file.read": { first: 1, last: 1, lines: 1, text: "a\n" },
      "file.write": { bytes: 2, path: "/x/y" },
      "file.edit": { bytes: 3, path: "/x/y" },
    });
    const client = createHcClient(f.transport);
    await runOnSector(client, ["ls"], { on: "m", wait: false, name: "n1" });
    expect(f.calls.at(-1)?.params).toMatchObject({
      argv: ["ls"],
      on: "m",
      wait: false,
      name: "n1",
    });
    const read = await readSectorFile(client, "/x/y", {
      on: "m",
      offset: 1,
      limit: 5,
    });
    expect(read.text).toBe("a\n");
    expect(f.calls.at(-1)?.params).toMatchObject({
      path: "/x/y",
      on: "m",
      offset: 1,
      limit: 5,
    });
    await writeSectorFile(client, "/x/y", "hi", { on: "m" });
    expect(f.calls.at(-1)?.params).toMatchObject({
      data: b64("hi"),
      on: "m",
    });
    await editSectorFile(client, "/x/y", [{ old: "a", new: "b" }], {
      on: "m",
    });
    expect(f.calls.at(-1)?.params).toMatchObject({
      edits: [{ old: "a", new: "b" }],
      on: "m",
    });
  });
});

describe("fleetctl sector ls", () => {
  test("--json prints the machine.list result as one JSON line", async () => {
    const f = fake({ "machine.list": machines });
    const c = capture();
    const code = await runSectorCommand(["ls", "--json"], {
      ...c.opts,
      connect: async () => session(f.transport),
    });
    expect(code).toBe(0);
    expect(c.out).toEqual([JSON.stringify(machines)]);
  });

  test("plain output is one line per Sector", async () => {
    const f = fake({ "machine.list": machines });
    const c = capture();
    await runSectorCommand(["ls"], {
      ...c.opts,
      connect: async () => session(f.transport),
    });
    expect(c.out).toHaveLength(1);
    expect(c.out[0]).toContain("mac-studio");
    expect(c.out[0]).toContain("connected");
  });

  test("no core running is a clear failure", async () => {
    const c = capture();
    const code = await runSectorCommand(["ls", "--json"], {
      ...c.opts,
      connect: async () => {
        throw new HcCoreNotRunningError("none");
      },
    });
    expect(code).toBe(1);
    expect(JSON.parse(c.err[0] as string).error.kind).toBe("core_not_running");
  });

  // B24r: the plain-text failure names the command and the kind, like the other commands do.
  test("no core running in plain text is prefixed with the command", async () => {
    const c = capture();
    const code = await runSectorCommand(["ls"], {
      ...c.opts,
      connect: async () => {
        throw new HcCoreNotRunningError("none");
      },
    });
    expect(code).toBe(1);
    expect(c.err[0]).toMatch(/^fleetctl sector ls: core_not_running: /);
  });

  test("bad usage exits 1", async () => {
    const c = capture();
    expect(await runSectorCommand(["nope"], c.opts)).toBe(1);
    expect(await runSectorCommand(["ls", "--x"], c.opts)).toBe(1);
  });
});

describe("fleetctl sector here", () => {
  test("names this machine as its fleet does, with its host name and system", () => {
    const home = mkdtempSync(join(tmpdir(), "fleetctl-here-"));
    try {
      expect(
        hereMachine({ fleetHome: home, host: "box", platform: "darwin" }),
      ).toEqual({ name: "box", host: "box", os: "macOS" });
      writeFileSync(
        join(home, "settings.json"),
        JSON.stringify({ name: "studio" }),
      );
      expect(
        hereMachine({ fleetHome: home, host: "box", platform: "win32" }),
      ).toEqual({ name: "studio", host: "box", os: "Windows" });
      expect(osLabel("linux")).toBe("Linux");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("--json prints one object and needs no core", async () => {
    const home = mkdtempSync(join(tmpdir(), "fleetctl-here-"));
    try {
      const c = capture();
      const code = await runSectorCommand(["here", "--json"], {
        ...c.opts,
        fleetHome: home,
        connect: async () => {
          throw new HcCoreNotRunningError("none");
        },
      });
      expect(code).toBe(0);
      expect(JSON.parse(c.out[0] as string)).toMatchObject({
        name: hostname(),
        host: hostname(),
      });
      expect(await runSectorCommand(["here", "--x"], c.opts)).toBe(1);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("fleetctl exec", () => {
  const reply = (code: number | null, extra = {}) => ({
    "machine.exec": {
      code,
      ms: 7,
      stdout: b64("out"),
      stderr: b64("err"),
      timed_out: false,
      truncated: false,
      ...extra,
    },
  });

  test("prints the program's output and exits with its code", async () => {
    const f = fake(reply(2));
    const c = capture();
    const code = await runExecCommand(
      ["--on", "mac-studio", "--cwd", "/tmp", "--", "git", "--version"],
      { ...c.opts, connect: async () => session(f.transport) },
    );
    expect(code).toBe(2);
    expect(c.stdout.join("")).toBe("out");
    expect(c.stderr.join("")).toBe("err");
    expect(f.calls.at(-1)?.params).toMatchObject({
      argv: ["git", "--version"],
      on: "mac-studio",
      cwd: "/tmp",
    });
  });

  test("a signal ends with 128+signal and a timeout with 124", async () => {
    const c = capture();
    const sig = fake(reply(null, { signal: 9 }));
    expect(
      await runExecCommand(["--on=m", "--", "x"], {
        ...c.opts,
        connect: async () => session(sig.transport),
      }),
    ).toBe(137);
    const slow = fake(reply(null, { timed_out: true }));
    expect(
      await runExecCommand(["--on", "m", "--timeout", "1", "--", "x"], {
        ...c.opts,
        connect: async () => session(slow.transport),
      }),
    ).toBe(124);
    expect(slow.calls.at(-1)?.params).toMatchObject({ timeout: 1 });
  });

  test("--line joins the words into one shell line", async () => {
    const f = fake(reply(0));
    const c = capture();
    await runExecCommand(["--on", "m", "--line", "--", "echo", "a|b"], {
      ...c.opts,
      connect: async () => session(f.transport),
    });
    expect(f.calls.at(-1)?.params).toMatchObject({ line: "echo a|b" });
  });

  test("usage errors exit 1 without connecting", async () => {
    const c = capture();
    const never = async (): Promise<HcSession> => {
      throw new Error("must not connect");
    };
    const o = { ...c.opts, connect: never };
    expect(await runExecCommand(["--", "git"], o)).toBe(1);
    expect(await runExecCommand(["--on", "m"], o)).toBe(1);
    expect(await runExecCommand(["--on", "m", "--bogus", "--", "x"], o)).toBe(
      1,
    );
    expect(
      await runExecCommand(["--on", "m", "--timeout", "0", "--", "x"], o),
    ).toBe(1);
  });
});

// Live, read-only: skips where no core runs or no Sector is connected.
describe("live core (read-only)", () => {
  async function liveSector(): Promise<{
    session: HcSession;
    name: string;
    list: { machines: { name: string; state: string }[] };
  } | null> {
    let s: HcSession;
    try {
      s = await connectHc();
    } catch {
      return null;
    }
    try {
      const client = createHcClient(s);
      await client.hello();
      const list = (await listSectors(client)) as unknown as {
        machines: { name: string; state: string }[];
      };
      const up = list.machines.find((m) => m.state === "connected");
      if (up === undefined) {
        s.close();
        return null;
      }
      return { session: s, name: up.name, list };
    } catch {
      s.close();
      return null;
    }
  }

  test("sector ls --json matches hc machine ls --json", async () => {
    const live = await liveSector();
    if (live === null) return;
    live.session.close();
    const hc = spawnSync(hcProgram(), ["machine", "ls", "--json"], {
      encoding: "utf8",
    });
    if (hc.status !== 0) return;
    const c = capture();
    expect(await runSectorCommand(["ls", "--json"], c.opts)).toBe(0);
    expect(JSON.parse(c.out[0] as string)).toEqual(
      JSON.parse(hc.stdout.trim()),
    );
  });

  test("exec --on <sector> -- git --version prints that Sector's git version", async () => {
    const live = await liveSector();
    if (live === null) return;
    live.session.close();
    const c = capture();
    const code = await runExecCommand(
      ["--on", live.name, "--", "git", "--version"],
      c.opts,
    );
    expect(code).toBe(0);
    expect(c.stdout.join("")).toMatch(/^git version \d/);
  });
});

describe("main routing", () => {
  test("--version after -- belongs to the program, not fleetctl", async () => {
    const { main } = await import("../src/cli.ts");
    const err: string[] = [];
    // No core is reachable through an unused session: the command must reach exec
    // (and fail to connect) instead of printing the fleetctl version.
    const prev = process.env.HC_SESSION;
    process.env.HC_SESSION = `fc-t32-none-${process.pid}`;
    const out: string[] = [];
    try {
      const code = await main(
        ["exec", "--on", "m", "--", "git", "--version"],
        (l) => out.push(l),
        (l) => err.push(l),
      );
      expect(code).toBe(1);
      expect(out).toEqual([]);
      expect(err.join("\n")).toContain("core_not_running");
    } finally {
      if (prev === undefined) delete process.env.HC_SESSION;
      else process.env.HC_SESSION = prev;
    }
  });
});

describe("sector import", () => {
  const config = [
    "Host *",
    "  User nobody",
    "Host alpha beta",
    "  HostName alpha.example",
    "  User me",
    "Host !skip gamma*",
    "Host delta",
    "  Port 2222",
    "",
  ].join("\n");

  test("parses hosts, skipping patterns", async () => {
    const { parseSshConfig } = await import("../src/ssh-config.ts");
    const hosts = parseSshConfig(config);
    expect(hosts.map((h) => h.name)).toEqual(["alpha", "beta", "delta"]);
    expect(hosts[0]?.hostname).toBe("alpha.example");
    expect(hosts[2]?.port).toBe("2222");
  });

  test("--dry-run lists the hosts of a file with no core", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "fc-ssh-"));
    try {
      const file = join(dir, "config");
      writeFileSync(file, config);
      const out: string[] = [];
      const code = await runSectorCommand(
        ["import", "--dry-run", "--json", "--file", file],
        {
          out: (l) => out.push(l),
          err: () => {},
          connect: async () => {
            throw new Error("no core needed");
          },
        },
      );
      expect(code).toBe(0);
      const body = JSON.parse(out[0] as string);
      expect(body.hosts.map((h: { name: string }) => h.name)).toEqual([
        "alpha",
        "beta",
        "delta",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("import adds only hosts that are not Sectors yet", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "fc-ssh-"));
    try {
      const file = join(dir, "config");
      writeFileSync(file, config);
      const { calls, transport } = fake({
        "machine.list": {
          machines: [{ ...machines.machines[0], name: "beta" }],
        },
        "machine.add": {},
      });
      const out: string[] = [];
      const code = await runSectorCommand(
        ["import", "--json", "--file", file],
        {
          out: (l) => out.push(l),
          err: () => {},
          connect: async () => ({ ...transport, close() {} }) as HcSession,
        },
      );
      expect(code).toBe(0);
      const adds = calls.filter((c) => c.method === "machine.add");
      expect(adds.map((c) => c.params.name)).toEqual(["alpha", "delta"]);
      expect(
        JSON.parse(out[0] as string).hosts.map(
          (h: { action: string }) => h.action,
        ),
      ).toEqual(["added", "exists", "added"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
