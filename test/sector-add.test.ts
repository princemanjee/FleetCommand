// Install Issue 04: `fleetctl sector add user@host`. It connects over SSH, tells the machine's OS
// from what `uname -s` (or, on a PC, `ver`) prints, streams the matching installer there and
// runs it (the POSIX one on a Mac and on Linux), then joins the machine with herdr-core's machine.add. Every test drives the command entry
// with a stand-in SSH runner and a fake core: no real machine, network, installer or core is touched.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HcRpcError, type HcTransport } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { runSectorCommand } from "../src/sector.ts";
import {
  fleetctlProbe,
  type SshCall,
  type SshResult,
} from "../src/sector-add.ts";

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

/** Whether an ssh call is the look for a working fleetctl, not the installer (which streams). */
const isProbe = (c: SshCall) =>
  c.stream !== true &&
  ["sh", "powershell"].includes(c.argv[c.argv.indexOf(c.target) + 1] ?? "");

/**
 * A stand-in SSH: answers each remote command from `replies`, by the command's first word. The look
 * for a working fleetctl is kept in `probes` and answered with `fleetctl` (default: none there).
 */
function ssh(
  replies: Record<string, SshResult>,
  fleetctl: SshResult = { code: 1, stdout: "", stderr: "" },
) {
  const calls: SshCall[] = [];
  const probes: SshCall[] = [];
  const run = async (c: SshCall): Promise<SshResult> => {
    if (isProbe(c)) {
      probes.push(c);
      return fleetctl;
    }
    calls.push(c);
    const remote = c.argv.slice(c.argv.indexOf(c.target) + 1);
    const reply = replies[remote[0] ?? ""];
    if (reply === undefined) throw new Error(`unexpected ${remote.join(" ")}`);
    return reply;
  };
  return { calls, probes, run };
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

  const noUname: SshResult = {
    code: 1,
    stdout: "",
    stderr:
      "'uname' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n",
  };
  const winVer = ok("\r\nMicrosoft Windows [Version 10.0.26200.9457]\r\n");

  test("a PC target (uname missing, ver says Windows) gets install.ps1 through PowerShell", async () => {
    const s = ssh({ uname: noUname, ver: winVer, powershell: ok() });
    const c = core();
    const r = await add(["owner@pc", "--name", "pc-main"], s, c);
    expect(r.code).toBe(0);
    const remotes = s.calls.map(remoteOf);
    expect(remotes[0]).toEqual(["uname", "-s"]);
    // B40: Windows OpenSSH already runs each command through cmd.exe /c, so `ver` goes on its own.
    expect(remotes[1]).toEqual(["ver"]);
    expect(remotes).toHaveLength(3);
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
    const boot = Buffer.from(ps[6] ?? "", "base64").toString("utf16le");
    expect(boot).toContain("[Console]::In.ReadToEnd()");
    // B40: the installer runs as `powershell -File` (plain output, its own exit code), never as an
    // -EncodedCommand script block whose streams reach ssh as CLIXML.
    expect(boot).toContain("-File $f");
    expect(boot).toContain("exit $code");
    expect(ps[6]).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(s.calls[2]?.input).toBe(installPs1);
    expect(c.calls.find((x) => x.method === "machine.add")?.params).toEqual({
      name: "pc-main",
      target: "owner@pc",
    });
    expect(r.out).toContain("Windows");
  });

  test('B40: the cmd form is never sent first, where cmd.exe would get it as `ver"`', async () => {
    // What the ROG laptop answered on 3 Dec 2026: plain `ver` works, `cmd /c ver` does not.
    const s = ssh({
      uname: noUname,
      ver: winVer,
      cmd: { code: 1, stdout: "", stderr: "'ver\"' is not recognized" },
      powershell: ok(),
    });
    const r = await add(["prince@10.0.0.177", "--name", "rog"], s, core());
    expect(r.code).toBe(0);
    expect(s.calls.map((x) => remoteOf(x)[0])).toEqual([
      "uname",
      "ver",
      "powershell",
    ]);
    expect(r.out).toContain("runs Windows");
  });

  test("a PC whose ssh shell is PowerShell (no ver there) is told by the cmd form", async () => {
    const s = ssh({
      uname: noUname,
      ver: { code: 1, stdout: "", stderr: "The term 'ver' is not recognized" },
      cmd: winVer,
      powershell: ok(),
    });
    const r = await add(["owner@pc"], s, core());
    expect(r.code).toBe(0);
    expect(s.calls.map(remoteOf).slice(0, 3)).toEqual([
      ["uname", "-s"],
      ["ver"],
      ["cmd", "/c", "ver"],
    ]);
  });

  test("a machine that answers neither uname nor ver is refused without installing", async () => {
    const no: SshResult = { code: 1, stdout: "", stderr: "not found" };
    const s = ssh({ uname: no, ver: no, cmd: no });
    const r = await add(["owner@odd"], s, core());
    expect(r.code).toBe(1);
    expect(r.err).toContain("unknown_os");
    expect(s.calls.map((x) => remoteOf(x)[0])).toEqual(["uname", "ver", "cmd"]);
  });

  test("the PC installer loads the user PATH before it looks for winget, and a failed release lookup is not fatal", () => {
    // B40: over ssh a PC session's PATH lacks the user's entries (winget lives in WindowsApps), and
    // Windows PowerShell 5.1 turns gh's stderr into an error even under 2>$null.
    const firstLookup = installPs1.indexOf("Install-WingetPackage -CmdName");
    const load = installPs1.indexOf("\n  Refresh-Path\n");
    expect(load).toBeGreaterThan(0);
    expect(load).toBeLessThan(firstLookup);
    expect(installPs1).toContain("'Microsoft\\WindowsApps'");
    const fn = installPs1.slice(
      installPs1.indexOf("function Find-LatestReleaseTag"),
      installPs1.indexOf("& gh release list"),
    );
    expect(fn).toContain("$ErrorActionPreference = 'Continue'");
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

  test("a Linux target with password-free sudo gets the POSIX installer through sh, then is joined", async () => {
    const s = ssh({
      uname: ok("Linux\n"),
      id: ok("1000\n"),
      sudo: ok(),
      sh: ok(),
    });
    const c = core();
    const r = await add(["fleet@ubuntu"], s, c);
    expect(r.code).toBe(0);
    expect(s.calls.map(remoteOf)).toEqual([
      ["uname", "-s"],
      ["id", "-u"],
      ["sudo", "-n", "true"],
      ["sh", "-s"],
    ]);
    expect(s.calls[3]?.input).toBe(installSh);
    expect(s.calls[3]?.stream).toBe(true);
    expect(c.calls.find((x) => x.method === "machine.add")?.params).toEqual({
      name: "ubuntu",
      target: "fleet@ubuntu",
    });
    expect(r.out).toContain("runs Linux");
    expect(r.out).not.toContain("no sudo");
    expect(r.out).toContain("added ubuntu (Linux)");
  });

  test("root on Linux needs no sudo check", async () => {
    const s = ssh({ uname: ok("Linux\n"), id: ok("0\n"), sh: ok() });
    const r = await add(["root@fedora"], s, core());
    expect(r.code).toBe(0);
    expect(s.calls.map((x) => remoteOf(x)[0])).toEqual(["uname", "id", "sh"]);
  });

  test("Linux without password-free sudo is warned, and a failed install names the sudo fix", async () => {
    const s = ssh({
      uname: ok("Linux\n"),
      id: ok("1000\n"),
      sudo: { code: 1, stdout: "", stderr: "sudo: a password is required\n" },
      sh: { code: 1, stdout: "", stderr: "" },
    });
    const c = core();
    const r = await add(["fleet@debian"], s, c);
    expect(r.code).toBe(1);
    expect(r.out).toContain("no sudo without a password");
    expect(r.err).toContain("install_failed");
    expect(r.err).toContain("NOPASSWD");
    expect(c.calls.some((x) => x.method === "machine.add")).toBe(false);
  });

  test("Linux without sudo still installs when the installer needs none", async () => {
    const s = ssh({
      uname: ok("Linux\n"),
      id: ok("1000\n"),
      sudo: { code: 1, stdout: "", stderr: "sudo: a password is required\n" },
      sh: ok(),
    });
    const r = await add(["fleet@arch"], s, core());
    expect(r.code).toBe(0);
    expect(r.out).toContain("added arch (Linux)");
  });

  test("a target with a port reaches ssh as -p, and herdr-core gets the target as given", async () => {
    const s = ssh({
      uname: ok("Linux\n"),
      id: ok("1000\n"),
      sudo: ok(),
      sh: ok(),
    });
    const c = core();
    const r = await add(["fleet@127.0.0.1:2230", "--name", "fc-try"], s, c);
    expect(r.code).toBe(0);
    for (const call of s.calls) {
      expect(call.target).toBe("fleet@127.0.0.1");
      const i = call.argv.indexOf("fleet@127.0.0.1");
      expect(call.argv.slice(i - 3, i)).toEqual(["-p", "2230", "--"]);
      expect(call.argv.join(" ")).not.toContain(":2230");
    }
    expect(c.calls.find((x) => x.method === "machine.add")?.params).toEqual({
      name: "fc-try",
      target: "fleet@127.0.0.1:2230",
    });
  });

  test("an unreachable host with a port names the port in the fix", async () => {
    const s = ssh({
      uname: { code: 255, stdout: "", stderr: "Connection refused\n" },
    });
    const r = await add(["fleet@10.0.0.214:2221"], s, core());
    expect(r.code).toBe(1);
    expect(r.err).toContain("ssh -p 2221 fleet@10.0.0.214");
    expect(r.err).toContain("SSH server");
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

  // P30.SS1.SH1.T56: on 25 Dec the installer ran on a PC that already had FleetCommand and cloned a
  // second copy there.
  const version = "0.10.3 (d9da8d15 2026-12-25)";

  test("a PC with a working fleetctl is joined with no installer, and its version is said", async () => {
    const s = ssh({ uname: noUname, ver: winVer }, ok(`${version}\r\n`));
    const c = core();
    const r = await add(["princ@pc", "--name", "prince-desktop"], s, c);
    expect(r.code).toBe(0);
    expect(s.calls.map(remoteOf)).toEqual([["uname", "-s"], ["ver"]]);
    expect(s.probes).toHaveLength(1);
    expect(r.out).toContain(
      `princ@pc already runs FleetCommand ${version}: nothing is installed there.`,
    );
    expect(r.out).not.toContain("== Installing");
    expect(c.calls.find((x) => x.method === "machine.add")?.params).toEqual({
      name: "prince-desktop",
      target: "princ@pc",
    });
  });

  test("a Linux machine with a working fleetctl needs no sudo check and no installer", async () => {
    const s = ssh({ uname: ok("Linux\n") }, ok(`${version}\n`));
    const r = await add(["fleet@ubuntu"], s, core());
    expect(r.code).toBe(0);
    expect(s.calls.map(remoteOf)).toEqual([["uname", "-s"]]);
    expect(r.out).toContain(`already runs FleetCommand ${version}`);
  });

  test("a joined machine with a working fleetctl is only reconnected, and not called repaired", async () => {
    const s = ssh({ uname: ok("Darwin\n") }, ok(`${version}\n`));
    const c = core([{ name: "studio", target: "me@mac" }]);
    const r = await add(["me@mac"], s, c);
    expect(r.code).toBe(0);
    expect(c.calls.some((x) => x.method === "machine.connect")).toBe(true);
    expect(c.calls.some((x) => x.method === "machine.add")).toBe(false);
    expect(r.out).toContain("reconnected");
    expect(r.out).not.toContain("repaired");
  });

  test("a fleetctl that does not give its version does not work, so the installer runs", async () => {
    for (const bad of [
      ok("not a version\n"),
      ok(""),
      { code: 1, stdout: version, stderr: "" },
    ]) {
      const s = ssh({ uname: ok("Darwin\n"), sh: ok() }, bad);
      const r = await add(["me@mac"], s, core());
      expect(r.code).toBe(0);
      expect(s.calls.map(remoteOf)).toEqual([
        ["uname", "-s"],
        ["sh", "-s"],
      ]);
    }
  });

  test("when the look for fleetctl gets no answer, nothing is installed or joined", async () => {
    for (const [bad, kind] of [
      [{ code: 124, stdout: "", stderr: "", timedOut: true }, "timed_out"],
      [{ code: 255, stdout: "", stderr: "closed" }, "unreachable"],
    ] as const) {
      const s = ssh({ uname: ok("Darwin\n") }, bad);
      const c = core();
      const r = await add(["me@mac"], s, c);
      expect(r.code).toBe(1);
      expect(r.err).toContain(kind);
      expect(s.calls).toHaveLength(1);
      expect(c.calls).toEqual([]);
    }
  });

  test.skipIf(process.platform === "win32")(
    "the look, run by a real sh, passes over a broken fleetctl and finds the working one",
    () => {
      const home = mkdtempSync(join(tmpdir(), "fc-t56-"));
      try {
        const place = (dir: string, body: string) => {
          mkdirSync(join(home, dir), { recursive: true });
          const file = join(home, dir, "fleetctl");
          writeFileSync(file, `#!/bin/sh\n${body}\n`);
          chmodSync(file, 0o755);
        };
        place("broken", "exit 1");
        // It reads its input, which must not eat the rest of the script.
        place(".local/bin", `cat >/dev/null; echo "${version}"`);
        const { remote, script } = fleetctlProbe("mac");
        const r = spawnSync(remote[0] as string, remote.slice(1), {
          input: script,
          encoding: "utf8",
          env: { HOME: home, PATH: `${join(home, "broken")}:/usr/bin:/bin` },
        });
        expect(r.stderr).toBe("");
        expect(r.status).toBe(0);
        expect(r.stdout.trim()).toBe(version);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  test("the look on a PC loads the user PATH first and knows the installer's folder", () => {
    const { remote } = fleetctlProbe("pc");
    expect(remote.at(-2)).toBe("-EncodedCommand");
    const script = Buffer.from(remote.at(-1) ?? "", "base64").toString(
      "utf16le",
    );
    expect(script).toContain("GetEnvironmentVariable('Path','User')");
    expect(script).toContain("Programs\\fleetctl\\fleetctl.exe");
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
