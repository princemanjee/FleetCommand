// Issue 09 (install-and-linux): `bun run smoke:linux` on the Mac runs the Linux smoke steps and the
// test suite in each of the Mac's Linux containers over SSH (scripts/linux-smoke-containers.ts).
// Everything here is a stand-in: no SSH, no Docker, no build and no process is started.
import { expect, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import pkg from "../package.json" with { type: "json" };
import { TASK } from "../dev/dev-gate.ts";
import { CONTAINERS } from "../scripts/linux-containers.ts";
import {
  type ContainerSmokeDeps,
  NOT_TESTED_IN_CONTAINERS,
  parseSmokeArgs,
  parseSuite,
  remoteCommand,
  runContainerSmoke,
  suiteScript,
} from "../scripts/linux-smoke-containers.ts";
import {
  type LinuxHost,
  type LinuxResult,
  SANDBOX_PROBE_OK,
  sandboxProbe,
  type Wsl,
  smokeOn,
  wslHost,
} from "../scripts/linux-smoke.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const ok = (out = ""): LinuxResult => ({ code: 0, out, err: "" });

const PASSING_SUITE = [
  "=== group 1 of 4: 70 files ===",
  "TOTAL: 2500 pass, 100 skip, 0 fail across 4 groups",
].join("\n");
const FAILING_SUITE = [
  "(fail) commands > usage --json prices tokens per day [0.70ms]",
  "(fail) a compiled build prints the version with its commit and date [798.43ms]",
  "6 tests failed:",
  "(fail) commands > usage --json prices tokens per day [0.70ms]",
  "(fail) a compiled build prints the version with its commit and date [798.43ms]",
  "TOTAL: 2477 pass, 123 skip, 2 fail across 4 groups",
  "FAILED: group 1 of 4 failed (exit code 1, 2 failing tests)",
].join("\n");

type Calls = { ssh: string[]; sshLong: string[]; smoke: string[] };

function deps(
  over: Partial<ContainerSmokeDeps> = {},
): ContainerSmokeDeps & { lines: string[]; calls: Calls } {
  const lines: string[] = [];
  const calls: Calls = { ssh: [], sshLong: [], smoke: [] };
  return {
    lines,
    calls,
    platform: "darwin",
    out: (l) => lines.push(l),
    ssh: (c, command) => {
      calls.ssh.push(`${c.name}: ${command}`);
      return ok(c.platform === "linux/amd64" ? "x86_64" : "aarch64");
    },
    sshLong: async (c, command) => {
      calls.sshLong.push(`${c.name}: ${command}`);
      return { code: 0, out: PASSING_SUITE, err: "" };
    },
    smoke: async (c) => {
      calls.smoke.push(c.name);
      return { ok: true, passed: 12, total: 12 };
    },
    commit: () => ({ sha: SHA, dirty: false }),
    writeLog: (c) => `/logs/${c.name}-suite.log`,
    ...over,
  };
}

test("it refuses to run anywhere but the Mac", async () => {
  const d = deps({ platform: "win32" });
  expect(await runContainerSmoke({ only: [], suite: true }, d)).toBe(1);
  expect(d.lines.join("\n")).toContain(
    "smoke:linux: REFUSED. The Linux containers run on the Mac only",
  );
  expect(d.calls.ssh).toEqual([]);
});

test("every container passing the smoke run and the suite gives one pass line each and exit 0", async () => {
  const d = deps();
  expect(await runContainerSmoke({ only: [], suite: true }, d)).toBe(0);
  const text = d.lines.join("\n");
  for (const c of CONTAINERS) {
    expect(text).toMatch(
      new RegExp(
        `fc-${c.name} +pass  ${c.distro.replace(/[()]/g, "\\$&")} +(aarch64|x86_64) +smoke PASS \\(12 of 12\\)  suite PASS \\(2500 pass, 100 skip, 0 fail\\)`,
      ),
    );
  }
  expect(text).toContain("linux smoke: PASS (all 6 distributions)");
  expect(d.calls.smoke).toEqual(CONTAINERS.map((c) => c.name));
  // The suite runs the checkout's commit in every container.
  expect(d.calls.sshLong).toHaveLength(6);
  for (const call of d.calls.sshLong) expect(call).toContain(SHA);
});

test("a failing distribution is named with its failing tests, and the run exits 1", async () => {
  const d = deps({
    ssh: (c) =>
      c.name === "arch"
        ? { code: 255, out: "", err: "refused" }
        : ok("aarch64"),
    smoke: async (c) =>
      c.name === "fedora"
        ? { ok: false, passed: 3, total: 12 }
        : { ok: true, passed: 12, total: 12 },
    sshLong: async (c) =>
      c.name === "debian"
        ? { code: 1, out: FAILING_SUITE, err: "" }
        : { code: 0, out: PASSING_SUITE, err: "" },
  });
  expect(await runContainerSmoke({ only: [], suite: true }, d)).toBe(1);
  const text = d.lines.join("\n");
  expect(text).toMatch(/fc-arch +FAIL .*not reached over SSH/);
  expect(text).toContain(
    "FAIL reach: ssh -p 2225 fleet@127.0.0.1 did not answer (start the containers with bun run linux:containers)",
  );
  expect(text).toMatch(/fc-fedora +FAIL .*smoke FAIL \(3 of 12\)/);
  expect(text).toMatch(
    /fc-debian +FAIL .*smoke PASS \(12 of 12\) {2}suite FAIL \(2477 pass, 123 skip, 2 fail\)/,
  );
  expect(text).toMatch(/fc-ubuntu +pass /);
  expect(text).toContain(
    "Failing tests in fc-debian (log: /logs/debian-suite.log):\n- commands > usage --json prices tokens per day\n- a compiled build prints the version with its commit and date\n",
  );
  expect(text).toContain("linux smoke: FAIL (3 of 6 distributions failed)");
  // An unreachable container gets neither the smoke steps nor the suite.
  expect(d.calls.smoke).not.toContain("arch");
  expect(d.calls.sshLong.some((c) => c.startsWith("arch:"))).toBe(false);
});

test("--only and --no-suite run the smoke steps in one container and no suite", async () => {
  const o = parseSmokeArgs(["--only", "rocky", "--no-suite"]);
  expect(o).toEqual({ only: ["rocky"], suite: false });
  const d = deps();
  expect(await runContainerSmoke(o, d)).toBe(0);
  expect(d.calls.smoke).toEqual(["rocky"]);
  expect(d.calls.sshLong).toEqual([]);
  const text = d.lines.join("\n");
  expect(text).toMatch(/fc-rocky +pass .*smoke PASS \(12 of 12\)$/m);
  expect(text).not.toContain("suite");
  expect(text).toContain("linux smoke: PASS (all 1 distributions)");
});

test("options it does not know are refused", () => {
  expect(() => parseSmokeArgs(["--only", "alpine"])).toThrow(
    "--only takes one of ubuntu, debian, fedora, rocky, arch, ubuntu-x64",
  );
  expect(() => parseSmokeArgs(["--wsl"])).toThrow("unknown option --wsl");
});

test("uncommitted changes are said to be left out of the suite", async () => {
  const d = deps({ commit: () => ({ sha: SHA, dirty: true }) });
  await runContainerSmoke({ only: ["debian"], suite: true }, d);
  expect(d.lines.join("\n")).toContain(
    "test suite: commit 0123456789ab (uncommitted changes here are not in it)",
  );
});

test("a suite that never printed its totals fails with its last line", async () => {
  const d = deps({
    sshLong: async () => ({
      code: 128,
      out: "",
      err: "fatal: reference is not a tree: 0123456789abcdef",
    }),
  });
  expect(await runContainerSmoke({ only: ["ubuntu"], suite: true }, d)).toBe(1);
  expect(d.lines.join("\n")).toContain(
    "suite FAIL (no totals: fatal: reference is not a tree: 0123456789abcdef)",
  );
});

test("the suite runs in a throwaway shared clone of the commit, removed afterwards", () => {
  const s = suiteScript(SHA);
  expect(s).toContain("d=$(mktemp -d /tmp/fleetsuite-XXXXXX)");
  expect(s).toContain(`trap 'rm -rf "$d"' EXIT`);
  expect(s).toContain(
    'git clone -q --shared --no-checkout /srv/fleetcommand.git "$d"',
  );
  expect(s).toContain(`git checkout -q --detach ${SHA}`);
  expect(s).toContain("bun install --frozen-lockfile");
  expect(s.endsWith("bun run test")).toBe(true);
  expect(() => suiteScript("HEAD; rm -rf ~")).toThrow("not a commit id");
});

test("suite output gives the totals and each failing test once", () => {
  expect(parseSuite(1, FAILING_SUITE)).toMatchObject({
    ok: false,
    pass: 2477,
    skip: 123,
    fail: 2,
    failures: [
      "commands > usage --json prices tokens per day",
      "a compiled build prints the version with its commit and date",
    ],
  });
  expect(parseSuite(0, PASSING_SUITE).ok).toBe(true);
});

test("commands sent over SSH keep each argument whole", () => {
  expect(
    remoteCommand(["fleetctl", "inbox", "send", "T1", "it's done"], {
      cwd: "/tmp/fleetsmoke-a/dock",
      env: ["HOME=/tmp/fleetsmoke-a/home"],
    }),
  ).toBe(
    `cd '/tmp/fleetsmoke-a/dock' && 'env' 'HOME=/tmp/fleetsmoke-a/home' 'fleetctl' 'inbox' 'send' 'T1' 'it'\\''s done'`,
  );
  expect(remoteCommand(["uname", "-m"])).toBe("'uname' '-m'");
});

test("the WSL path still sends wsl.exe the same arguments", () => {
  const calls: string[][] = [];
  const wsl: Wsl = (args) => {
    calls.push(args);
    return ok("/mnt/c/x");
  };
  const host = wslHost(wsl, undefined);
  host.exec(["git", "init"], { cwd: "/tmp/f/dock", env: ["HOME=/tmp/f/home"] });
  host.exec(["uname", "-m"]);
  host.copy("C:\\x", "/tmp/f/bin/fleetctl");
  expect(calls).toEqual([
    ["--cd", "/tmp/f/dock", "-e", "env", "HOME=/tmp/f/home", "git", "init"],
    ["-e", "uname", "-m"],
    ["-e", "wslpath", "-a", "C:\\x"],
    ["-e", "cp", "/mnt/c/x", "/tmp/f/bin/fleetctl"],
  ]);
});

test("the container run lists what it still does not test, without the suite", () => {
  expect(NOT_TESTED_IN_CONTAINERS[0]).toContain("real herdr-core");
  expect(
    NOT_TESTED_IN_CONTAINERS.some((l) => l.startsWith("The test suite")),
  ).toBe(false);
});

/** How the stand-in host's kernel answers the sandbox step. */
type SandboxHost = {
  available: boolean;
  /** What `sandbox exec` prints; default every probe line passing. */
  probe?: string[];
  /** Exit code of `sandbox on` and `sandbox exec` where Landlock is missing. */
  refusedCode?: number;
};

/** A Linux host where every fleetctl step answers as a working one would. */
function workingHost(sandbox: SandboxHost = { available: true }): {
  host: LinuxHost;
  execs: string[][];
  envs: string[][];
} {
  const execs: string[][] = [];
  const envs: string[][] = [];
  let acked = false;
  let toreDown = false;
  const berth = `/tmp/fleetsmoke-t/dock/.fleet/spacedock/cmd-${TASK}`;
  const host: LinuxHost = {
    how: "in fc-test over SSH",
    exec: (argv, opts = {}) => {
      execs.push(argv);
      envs.push(opts.env ?? []);
      const a = argv.join(" ");
      if (a === "uname -m") return ok("aarch64");
      if (a === "uname -sr") return ok("Linux 7.0");
      if (a.startsWith("mktemp")) return ok("/tmp/fleetsmoke-t");
      if (a === "test -e /tmp/fleetsmoke-t")
        return { code: 1, out: "", err: "" };
      if (!argv[0]?.endsWith("bin/fleetctl")) {
        if (a === "git worktree list")
          return ok("/tmp/fleetsmoke-t/dock abc [main]");
        return ok();
      }
      const sub = argv.slice(1).join(" ");
      if (sub === "--version") return ok(`${pkg.version} (abc1234 2026-12-02)`);
      if (sub === "sandbox --json")
        return ok(
          JSON.stringify({
            sandbox: "off",
            available: sandbox.available,
            ...(sandbox.available ? {} : { reason: "no Landlock (stand-in)" }),
          }),
        );
      if (!sandbox.available && /^sandbox (on|exec)/.test(sub))
        return {
          code: sandbox.refusedCode ?? (sub === "sandbox on" ? 1 : 126),
          out: "",
          err: "refused",
        };
      if (sub.startsWith("sandbox exec"))
        return ok((sandbox.probe ?? SANDBOX_PROBE_OK).join("\n"));
      if (sub.startsWith("task show")) return ok(TASK);
      if (sub.startsWith("dispatch"))
        return ok(JSON.stringify({ berth: { path: berth }, address: "t1" }));
      if (sub === "agent ls --json")
        return ok(JSON.stringify([{ address: "t1" }]));
      if (sub === "agent ls --all --json" || sub === "berth ls --json")
        return ok("[]");
      if (sub.startsWith("inbox ack")) acked = true;
      if (sub.startsWith("inbox list")) return ok(acked ? "" : "1 keep going");
      if (sub.startsWith("teardown")) {
        const first = !toreDown;
        toreDown = true;
        return ok(first ? `tore down ${TASK}` : "nothing to tear down");
      }
      return ok();
    },
    copy: () => ok(),
    startCore: () => {
      const stdout = new PassThrough();
      const core = Object.assign(new EventEmitter(), {
        stdout,
        stdin: new PassThrough(),
        kill: () => true,
      });
      setTimeout(() => stdout.write("fake-core ready\n"), 1);
      return core as unknown as ChildProcess;
    },
  };
  return { host, execs, envs };
}

test("on a working host every smoke step passes, and doctor checks the repository without the machine essentials", async () => {
  const { host, execs, envs } = workingHost();
  const lines: string[] = [];
  const r = await smokeOn(host, (l) => lines.push(l), {
    binaryFor: (t) => `/build/${t.file}`,
    dispose: () => {},
  });
  expect(r).toEqual({ ok: true, passed: 13, total: 13 });
  expect(lines[0]).toBe("fleetctl linux smoke (in fc-test over SSH)");
  expect(lines).toContain("linux smoke: PASS (13 of 13 steps)");
  expect(lines).toContain("sandbox: Landlock boundary holds here");
  expect(lines).toContain(
    "cleanup: removed /tmp/fleetsmoke-t in the distribution",
  );
  const doctor = execs.findIndex((a) => a[1] === "doctor");
  expect(envs[doctor]).toContain("FLEETCTL_NO_ESSENTIALS_CHECK=1");
  // No other step turns the machine check off.
  expect(
    envs.filter((e) => e.includes("FLEETCTL_NO_ESSENTIALS_CHECK=1")),
  ).toHaveLength(1);
});

const STAND_IN_BUILDER = {
  binaryFor: () => "/build/fleetctl",
  dispose: () => {},
};

test("the sandbox step: where Landlock is missing, sandbox on and sandbox exec must both refuse", async () => {
  const { host } = workingHost({ available: false });
  const lines: string[] = [];
  const r = await smokeOn(host, (l) => lines.push(l), STAND_IN_BUILDER, {
    sandbox: "refused",
  });
  expect(r.ok).toBe(true);
  expect(lines).toContain("sandbox: refused here (no Landlock (stand-in))");
});

test("the sandbox step fails when the container's answer is not the one expected of it", async () => {
  for (const [available, want] of [
    [false, "pass"],
    [true, "refused"],
  ] as const) {
    const lines: string[] = [];
    const r = await smokeOn(
      workingHost({ available }).host,
      (l) => lines.push(l),
      STAND_IN_BUILDER,
      { sandbox: want },
    );
    expect(r.ok).toBe(false);
    expect(lines.find((l) => l.startsWith("FAIL sandbox"))).toContain(
      "expected the sandbox",
    );
  }
});

test("the sandbox step fails when a write outside the boundary got through", async () => {
  const lines: string[] = [];
  const probe = SANDBOX_PROBE_OK.map((l) =>
    l === "home-denied" ? "HOME-WRITTEN" : l,
  );
  const r = await smokeOn(
    workingHost({ available: true, probe }).host,
    (l) => lines.push(l),
    STAND_IN_BUILDER,
    { sandbox: "pass" },
  );
  expect(r.ok).toBe(false);
  expect(lines.find((l) => l.startsWith("FAIL sandbox"))).toContain(
    "wanted home-denied",
  );
});

test("the sandbox step fails when a program started where Landlock is missing", async () => {
  const lines: string[] = [];
  const r = await smokeOn(
    workingHost({ available: false, refusedCode: 0 }).host,
    (l) => lines.push(l),
    STAND_IN_BUILDER,
  );
  expect(r.ok).toBe(false);
  expect(lines.find((l) => l.startsWith("FAIL sandbox"))).toContain(
    "accepted with no Landlock",
  );
});

test("the sandbox probe quotes its paths for the shell", () => {
  const p = sandboxProbe("/t/it's", "/t/out", "/t/home");
  expect(p).toContain(`'/t/it'\\''s/f'`);
  expect(p).toContain("echo git-ok");
});
