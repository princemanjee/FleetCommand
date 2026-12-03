// Install Issue 04: `fleetctl sector add user@host`. It connects over SSH, tells the machine's OS
// from what `uname -s` (or, on a PC, `cmd /c ver`) prints, streams the matching installer there and
// runs it, then joins the machine with herdr-core's machine.add. Every test drives the command entry
// with a stand-in SSH runner and a fake core: no real machine, network, installer or core is touched.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HcRpcError, type HcTransport } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { runSectorCommand } from "../src/sector.ts";
import type { SshCall, SshResult } from "../src/sector-add.ts";

const root = join(import.meta.dir, "..");
const installSh = readFileSync(join(root, "scripts", "install.sh"), "utf8");
const installPs1 = readFileSync(join(root, "scripts", "install.ps1"), "utf8");

interface Call {
  method: string;
  params: Record<string, unknown>;
}

/** A fake core: `machines` is what machine.list returns; machine.add can be made to fail. */
function core(
  machines: { name: string; target: string }[] = [],
  addFails?: string,
) {
  const calls: Call[] = [];
  const transport: HcTransport = {
    request: async (method, raw) => {
      const params = raw as Record<string, unknown>;
      calls.push({ method, params });
      if (method === "hello") return { generation: 1 };
      if (method === "machine.list")
        return {
          machines: machines.map((m) => ({
            ...m,
            host: m.name,
            id: m.name,
            state: "connected",
            version: "0.1.21",
          })),
        };
      if (method === "machine.add") {
        if (addFails)
          throw new HcRpcError({
            code: -32000,
            message: addFails,
            data: { kind: addFails },
          });
        return { name: params.name, target: params.target };
      }
      if (method === "machine.connect") return { name: params.machine };
      throw new Error(`unexpected ${method}`);
    },
  };
  const session: HcSession = {
    request: (m, p) => transport.request(m, p ?? {}),
    close: () => {},
  };
  return { calls, connect: async () => session };
}

/** A stand-in SSH: answers each remote command from `replies`, by the command's first word. */
function ssh(replies: Record<string, SshResult>) {
  const calls: SshCall[] = [];
  const run = async (c: SshCall): Promise<SshResult> => {
    calls.push(c);
    const remote = c.argv.slice(c.argv.indexOf(c.target) + 1);
    const reply = replies[remote[0] ?? ""];
    if (reply === undefined) throw new Error(`unexpected ${remote.join(" ")}`);
    return reply;
  };
  return { calls, run };
}

const ok = (stdout = ""): SshResult => ({ code: 0, stdout, stderr: "" });

async function add(
  args: string[],
  s: ReturnType<typeof ssh>,
  c: ReturnType<typeof core>,
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runSectorCommand(["add", ...args], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    connect: c.connect,
    ssh: s.run,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const remoteOf = (c: SshCall) => c.argv.slice(c.argv.indexOf(c.target) + 1);

describe("fleetctl sector add", () => {
  test("a Mac target gets the Mac installer streamed to sh, then is joined with machine.add", async () => {
    const s = ssh({ uname: ok("Darwin\n"), sh: ok() });
    const c = core();
    const r = await add(["me@10.0.0.214"], s, c);
    expect(r.code).toBe(0);
    expect(s.calls.map(remoteOf)).toEqual([
      ["uname", "-s"],
      ["sh", "-s"],
    ]);
    // Every ssh call is an argument list that never asks for a password.
    for (const call of s.calls) {
      expect(call.argv).toContain("BatchMode=yes");
      expect(call.target).toBe("me@10.0.0.214");
    }
    expect(s.calls[1]?.input).toBe(installSh);
    expect(s.calls[1]?.stream).toBe(true);
    expect(c.calls.filter((x) => x.method === "machine.add")).toEqual([
      {
        method: "machine.add",
        params: { name: "10.0.0.214", target: "me@10.0.0.214" },
      },
    ]);
    expect(r.out).toContain("macOS");
    expect(r.out).toContain("fleetctl sector ls");
  });

  test("a PC target (uname missing, ver says Windows) gets install.ps1 through PowerShell", async () => {
    const s = ssh({
      uname: {
        code: 1,
        stdout: "",
        stderr: "'uname' is not recognized as an internal or external command",
      },
      cmd: ok("\r\nMicrosoft Windows [Version 10.0.26100.4652]\r\n"),
      powershell: ok(),
    });
    const c = core();
    const r = await add(["owner@pc", "--name", "pc-main"], s, c);
    expect(r.code).toBe(0);
    const remotes = s.calls.map(remoteOf);
    expect(remotes[0]).toEqual(["uname", "-s"]);
    expect(remotes[1]).toEqual(["cmd", "/c", "ver"]);
    const ps = remotes[2] ?? [];
    expect(ps.slice(0, 5)).toEqual([
      "powershell",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
    ]);
    // The bootstrap is encoded so no remote shell can split or reinterpret it.
    expect(ps[5]).toBe("-EncodedCommand");
    expect(Buffer.from(ps[6] ?? "", "base64").toString("utf16le")).toContain(
      "[Console]::In.ReadToEnd()",
    );
    expect(ps[6]).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(s.calls[2]?.input).toBe(installPs1);
    expect(c.calls.find((x) => x.method === "machine.add")?.params).toEqual({
      name: "pc-main",
      target: "owner@pc",
    });
    expect(r.out).toContain("Windows");
  });

  test("Git Bash as a PC's ssh shell is still a PC", async () => {
    const s = ssh({ uname: ok("MINGW64_NT-10.0-26100\n"), powershell: ok() });
    const r = await add(["owner@pc"], s, core());
    expect(r.code).toBe(0);
    expect(s.calls.map((x) => remoteOf(x)[0])).toEqual(["uname", "powershell"]);
  });

  test("an unreachable host is refused with the fix, and nothing is installed or joined", async () => {
    const s = ssh({
      uname: {
        code: 255,
        stdout: "",
        stderr: "ssh: connect to host 10.0.0.9 port 22: Connection refused\n",
      },
    });
    const c = core();
    const r = await add(["me@10.0.0.9"], s, c);
    expect(r.code).toBe(1);
    expect(s.calls.length).toBe(1);
    expect(c.calls).toEqual([]);
    expect(r.err).toContain("unreachable");
    expect(r.err).toContain("Connection refused");
    expect(r.err).toContain("ssh me@10.0.0.9");
    expect(r.err).toContain("Remote Login");
    expect(r.err).toContain("OpenSSH Server");
  });

  test("a Linux target is refused as not ready, and nothing is installed or joined", async () => {
    const s = ssh({ uname: ok("Linux\n") });
    const c = core();
    const r = await add(["me@ubuntu"], s, c);
    expect(r.code).toBe(1);
    expect(s.calls.length).toBe(1);
    expect(c.calls).toEqual([]);
    expect(r.err).toContain("not_ready");
    expect(r.err).toContain("Linux");
  });

  test("an OS it cannot tell is refused without installing anything", async () => {
    const s = ssh({
      uname: ok("FreeBSD\n"),
    });
    const r = await add(["me@bsd"], s, core());
    expect(r.code).toBe(1);
    expect(r.err).toContain("unknown_os");
    expect(s.calls.length).toBe(1);
  });

  test("an installer that fails stops before the join", async () => {
    const s = ssh({
      uname: ok("Darwin\n"),
      sh: { code: 1, stdout: "", stderr: "" },
    });
    const c = core();
    const r = await add(["me@mac"], s, c);
    expect(r.code).toBe(1);
    expect(r.err).toContain("install_failed");
    expect(c.calls.some((x) => x.method === "machine.add")).toBe(false);
  });

  test("run again on a joined machine it repairs (installer runs) and reconnects, never adding twice", async () => {
    const s = ssh({ uname: ok("Darwin\n"), sh: ok() });
    const c = core([{ name: "studio", target: "me@10.0.0.214" }]);
    const r = await add(["me@10.0.0.214"], s, c);
    expect(r.code).toBe(0);
    expect(s.calls.map((x) => remoteOf(x)[0])).toEqual(["uname", "sh"]);
    expect(c.calls.some((x) => x.method === "machine.add")).toBe(false);
    expect(c.calls.find((x) => x.method === "machine.connect")?.params).toEqual(
      { machine: "studio" },
    );
    expect(r.out).toContain("already");
  });

  test("a core that answers already_added is treated as joined, not as a failure", async () => {
    const s = ssh({ uname: ok("Darwin\n"), sh: ok() });
    const r = await add(["me@mac"], s, core([], "already_added"));
    expect(r.code).toBe(0);
    expect(r.out).toContain("already");
  });

  test("a missing target or an unknown option prints the usage", async () => {
    const s = ssh({});
    for (const args of [
      [],
      ["--bogus", "me@mac"],
      ["a@b", "c@d"],
      ["--name"],
    ]) {
      const r = await add(args, s, core());
      expect(r.code).toBe(1);
      expect(r.err).toContain("sector add <user@host>");
    }
    expect(s.calls).toEqual([]);
  });
});
