// Plan task 117 (decision D12): a smoke test of fleetctl on Linux, run through WSL from Windows.
// `bun run smoke:linux` (scripts/linux-smoke-run.ts, which calls this module; this one has no
// top-level await, so tests can import it) cross-compiles the Linux binary for the
// distribution's machine (x64 or arm64, from `uname -m`), copies it with a fake core into a
// temporary directory inside the WSL distribution, runs the phase 1 gate's commission, charter,
// doctor, task, dispatch, agents, inbox, report, teardown and clean steps there, and removes the
// directory. Nothing is installed or configured in the distribution.
//
// It is skipped, with exit 0 and the reason printed, wherever WSL is not available: Windows
// without WSL or without a distribution holding git, sh and node. The distribution is the default
// one, or the one named in FLEET_SMOKE_WSL_DISTRO. On macOS `bun run smoke:linux` runs the same
// steps over SSH in the Mac's Linux containers instead (scripts/linux-smoke-containers.ts): the
// steps only see a `LinuxHost`, which is WSL here and one container there.
//
// The distribution has no herdr-core (`hc`), so the terminal core is scripts/linux-smoke/
// fake-core.mjs, which keeps terminals in memory and runs no program. Steps that need a real
// core are listed under "Not tested on Linux", never faked.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SAMPLE_PLAN, SHIP, TASK } from "../dev/dev-gate.ts";
import pkg from "../package.json" with { type: "json" };
import {
  buildArgs,
  buildLabel,
  linuxTargetFor,
  type ReleaseTarget,
} from "./release-targets.ts";

/** What the smoke test could not run on Linux, and why. Printed after the steps. */
export const NOT_TESTED = [
  "A real herdr-core: no core runs in the distribution, so dispatch and teardown ran against scripts/linux-smoke/fake-core.mjs. It keeps terminals in memory and starts no program, so no real terminal was opened, no program ran in one, and herdr-core's own behaviour on Linux (sockets, labels, status reports) was not exercised.",
  "Gate 1 steps `core` (a private herdr-core), `sector`, `events` and `status`: each needs a real core (`hc machine ls`, the event stream, a harness that reports `working` then `idle`).",
  "The Herdr window naming of a dispatched Commander (needs the `herdr-app` program).",
  "A real Ship Class: no harness (claude-code, codex) was launched; the fake core never runs the class's program.",
  "The test suite (`bun run check`) on Linux: the distribution has no Bun, and the smoke test runs only the compiled binary.",
  "Linux on the other machine type: the binary built and run is the one for the distribution's machine (x64 or arm64, from `uname -m`); the other Linux binary is built by `bun run release` but not run here.",
  "doctor's machine essentials: the distribution has no running herdr-core, no herdr-app and no agent program, so the doctor step runs with FLEETCTL_NO_ESSENTIALS_CHECK=1 and checks the repository only.",
  "Every fleetctl command not named above, and the operating system secret store (needs a Linux secret service).",
];

export type Wsl = (
  args: string[],
  opts?: { input?: string },
) => { code: number; out: string; err: string };

/** Run `wsl.exe` with arguments; `distro` selects the distribution when given. */
export function realWsl(distro: string | undefined): Wsl {
  return (args, opts = {}) => {
    const r = spawnSync(
      "wsl.exe",
      [...(distro === undefined ? [] : ["-d", distro]), ...args],
      {
        encoding: "utf8",
        windowsHide: true,
        input: opts.input ?? "",
        timeout: 300_000,
      },
    );
    return {
      code: r.status ?? 1,
      out: (r.stdout ?? "").trim(),
      err: (r.stderr ?? "").trim(),
    };
  };
}

/** What the steps need from a Linux machine: run a program, copy a file in, start the fake core. */
export type LinuxResult = { code: number; out: string; err: string };
export interface LinuxHost {
  /** How Linux is reached, for the heading: "through WSL", "in fc-debian over SSH". */
  how: string;
  /** Run a program; `cwd` and `env` (NAME=value entries) apply when given. */
  exec(argv: string[], opts?: { cwd?: string; env?: string[] }): LinuxResult;
  /** Copy a file from this machine to a path on the Linux side. */
  copy(local: string, remote: string): LinuxResult;
  /** Start the fake core on the Linux side; it stops when its standard input ends. */
  startCore(script: string, socket: string): ChildProcess;
}

/** The Linux host behind `wsl.exe`. */
export function wslHost(wsl: Wsl, distro: string | undefined): LinuxHost {
  return {
    how: "through WSL",
    exec: (argv, opts = {}) =>
      wsl([
        ...(opts.cwd === undefined ? [] : ["--cd", opts.cwd]),
        "-e",
        ...(opts.env?.length ? ["env", ...opts.env] : []),
        ...argv,
      ]),
    // Copy through the Windows drive mount: wslpath turns the Windows path into the Linux one.
    // Each program gets an argument list with no quote character in it, because wsl.exe re-quotes
    // arguments for the Linux side and mangles embedded quotes.
    copy: (from, to) => {
      const linux = wsl(["-e", "wslpath", "-a", from]);
      return linux.code !== 0 ? linux : wsl(["-e", "cp", linux.out, to]);
    },
    startCore: (script, socket) =>
      spawn(
        "wsl.exe",
        [
          ...(distro === undefined ? [] : ["-d", distro]),
          "-e",
          "node",
          script,
          socket,
        ],
        { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
      ),
  };
}

/** Builds each Linux binary once per run, in one temporary folder on this machine. */
export type Builder = {
  binaryFor(target: ReleaseTarget): string;
  dispose(): void;
};

export function makeBuilder(): Builder {
  const dir = mkdtempSync(join(tmpdir(), "fleetsmoke-build-"));
  const built = new Map<string, string>();
  return {
    binaryFor(target) {
      const have = built.get(target.file);
      if (have !== undefined) return have;
      const r = spawnSync(
        process.execPath,
        buildArgs(target, dir, buildLabel()),
        { encoding: "utf8", windowsHide: true },
      );
      if (r.status !== 0)
        throw new Error(
          `building ${target.file} failed: ${firstLine(r.stderr ?? "")}`,
        );
      const bin = join(dir, target.file);
      built.set(target.file, bin);
      return bin;
    },
    dispose() {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      } catch {
        // the temporary folder is left for the system's cleanup
      }
    },
  };
}

/** Why the smoke test cannot run here, or undefined when it can. */
export function skipReason(
  platform: string,
  wsl: Wsl | undefined,
): string | undefined {
  if (platform !== "win32")
    return `${platform} has no WSL; this test runs on Windows only`;
  if (wsl === undefined) return "wsl.exe was not found";
  const probe = wsl([
    "-e",
    "sh",
    "-c",
    "command -v git >/dev/null && command -v node >/dev/null && echo ok",
  ]);
  if (probe.code !== 0 || probe.out !== "ok")
    return "no WSL distribution with git, sh and node is available";
  return undefined;
}

function firstLine(s: string): string {
  return (s.split(/\r?\n/)[0] ?? "").trim();
}

export interface SmokeOptions {
  out: (line: string) => void;
  platform?: string;
  /** Replaces the real wsl.exe runner (tests). undefined with a real platform means wsl.exe is absent. */
  wsl?: Wsl | undefined;
  distro?: string;
}

/** Run the smoke test through WSL; returns the exit code (0 when skipped or when every step passed). */
export async function runLinuxSmoke(o: SmokeOptions): Promise<number> {
  const platform = o.platform ?? process.platform;
  const wsl =
    "wsl" in o ? o.wsl : platform === "win32" ? realWsl(o.distro) : undefined;
  const skip = skipReason(platform, wsl);
  if (skip !== undefined || wsl === undefined) {
    o.out(`linux smoke: SKIPPED (${skip ?? "no WSL"})`);
    return 0;
  }
  const builder = makeBuilder();
  try {
    const r = await smokeOn(wslHost(wsl, o.distro), o.out, builder);
    if (r.total > 0) {
      o.out("Not tested on Linux:");
      for (const line of NOT_TESTED) o.out(`- ${line}`);
    }
    return r.ok ? 0 : 1;
  } finally {
    builder.dispose();
  }
}

export type SmokeResult = { ok: boolean; passed: number; total: number };

/**
 * What the Berth sandbox step must find: "pass" where the kernel has Landlock (the native
 * containers), "refused" where it has not (the emulated amd64 containers); unset accepts either.
 */
export type SandboxExpectation = "pass" | "refused";

/** The lines the sandbox probe prints when the boundary holds; anything else fails the step. */
export const SANDBOX_PROBE_OK = [
  "inside-ok",
  "outside-denied",
  "home-denied",
  "file-ok",
  "beside-file-denied",
  "rename-ok",
  "git-ok",
];

/** The probe run inside `fleetctl sandbox exec`: each line says what a write did. */
export function sandboxProbe(box: string, outside: string, home: string) {
  const q = (p: string) => `'${p.replaceAll("'", `'\\''`)}'`;
  const g = "git -c user.email=s@example.invalid -c user.name=s";
  return [
    `echo x > ${q(`${box}/f`)} && echo inside-ok`,
    `(echo x > ${q(`${outside}/f`)}) 2>/dev/null && echo OUTSIDE-WRITTEN || echo outside-denied`,
    `(echo x > ${q(`${home}/stray`)}) 2>/dev/null && echo HOME-WRITTEN || echo home-denied`,
    `echo y > ${q(`${home}/.claude.json`)} && echo file-ok`,
    `(echo y > ${q(`${home}/.claude.json.tmp`)}) 2>/dev/null && echo BESIDE-FILE-WRITTEN || echo beside-file-denied`,
    `mkdir ${q(`${box}/b`)} && mv ${q(`${box}/f`)} ${q(`${box}/b/f`)} && echo rename-ok`,
    `cd ${q(box)} && git init -q r && cd r && echo z > z && git add z && ${g} commit -q -m z && echo git-ok`,
  ].join("; ");
}

/**
 * Run the smoke steps on one Linux host and print a PASS or FAIL line for each, then
 * `linux smoke: PASS|FAIL (...)`. Builds (through `builder`) the binary for the host's machine.
 */
export async function smokeOn(
  host: LinuxHost,
  out: (line: string) => void,
  builder: Builder,
  opts: { sandbox?: SandboxExpectation } = {},
): Promise<SmokeResult> {
  // The Linux binary for the host's machine (x64 or arm64), built on this machine.
  const machine = host.exec(["uname", "-m"]).out;
  const target = linuxTargetFor(machine);
  if (target === undefined) {
    out(
      `linux smoke: FAIL (no Linux release target for machine ${machine || "unknown"})`,
    );
    return { ok: false, passed: 0, total: 0 };
  }
  const local = mkdtempSync(join(tmpdir(), "fleetsmoke-"));
  let tmp = ""; // the temporary directory on the Linux side
  let core: ChildProcess | undefined;
  let passed = 0;
  let total = 0;
  let broken: string | undefined;
  const env: string[] = [];
  const at = (path: string): string => `${tmp}/${path}`;
  const run = (cwd: string, ...argv: string[]) => host.exec(argv, { cwd, env });
  const fleetctl = (cwd: string, ...args: string[]) =>
    run(cwd, at("bin/fleetctl"), ...args);
  const must = (r: LinuxResult, what: string) => {
    if (r.code !== 0)
      throw new Error(`${what} exited ${r.code}: ${firstLine(r.err || r.out)}`);
    return r;
  };
  const step = async (
    name: string,
    detail: string,
    fn: () => void | Promise<void>,
  ): Promise<void> => {
    total++;
    if (broken !== undefined) {
      out(`FAIL ${name}: not run, ${broken} failed`);
      return;
    }
    try {
      await fn();
      passed++;
      out(`PASS ${name}: ${detail}`);
    } catch (e) {
      out(
        `FAIL ${name}: ${firstLine(e instanceof Error ? e.message : String(e))}`,
      );
      broken ??= name;
    }
  };

  out(`fleetctl linux smoke (${host.how})`);
  try {
    const bin = builder.binaryFor(target);
    const kernel = must(host.exec(["uname", "-sr"]), "uname").out;
    out(`distribution: ${kernel}`);
    tmp = must(
      host.exec(["mktemp", "-d", "/tmp/fleetsmoke-XXXXXX"]),
      "mktemp",
    ).out;
    for (const dir of ["bin", "home", "fleet-home", "dock", "box", "outside"])
      must(host.exec(["mkdir", at(dir)]), "mkdir");
    const copy = (from: string, to: string) =>
      must(host.copy(from, to), `copy ${to}`);
    copy(bin, at("bin/fleetctl"));
    copy(
      resolve(import.meta.dir, "linux-smoke", "fake-core.mjs"),
      at("fake-core.mjs"),
    );
    must(host.exec(["chmod", "+x", at("bin/fleetctl")]), "chmod");
    env.push(
      `HOME=${at("home")}`,
      `FLEET_HOME=${at("fleet-home")}`,
      `HC_SOCKET=${at("core.sock")}`,
    );
    const repo = at("dock");

    await step(
      "version",
      "fleetctl --version prints the package version and its build",
      () => {
        const got = must(fleetctl(tmp, "--version"), "fleetctl --version").out;
        if (!got.startsWith(`${pkg.version} (`))
          throw new Error(
            `printed ${JSON.stringify(got)}, wanted ${pkg.version} with its build`,
          );
      },
    );

    await step(
      "commission",
      "a sample repository is commissioned, .fleet/ and its charter exist",
      () => {
        must(run(repo, "git", "init", "-q"), "git init");
        must(
          run(repo, "git", "config", "user.email", "smoke@example.invalid"),
          "git config",
        );
        must(run(repo, "git", "config", "user.name", "smoke"), "git config");
        must(
          run(
            repo,
            "sh",
            "-c",
            "echo a > a.txt && echo node_modules/ > .gitignore",
          ),
          "write files",
        );
        must(run(repo, "git", "add", "a.txt", ".gitignore"), "git add");
        must(run(repo, "git", "commit", "-q", "-m", "init"), "git commit");
        must(fleetctl(repo, "commission", repo), "fleetctl commission");
        must(
          run(repo, "test", "-f", ".fleet/ops.toml"),
          ".fleet/ops.toml was not made",
        );
      },
    );

    await step(
      "charter",
      "fleetctl charter check accepts the new charter",
      () => {
        must(
          fleetctl(repo, "charter", "check", repo),
          "fleetctl charter check",
        );
      },
    );

    // The machine essentials (a running herdr-core, herdr-app, an agent program) are not on
    // the distribution, so doctor checks the repository only; see NOT_TESTED.
    await step(
      "doctor",
      "fleetctl doctor finds nothing wrong in the repository",
      () => {
        must(
          host.exec([at("bin/fleetctl"), "doctor", repo], {
            cwd: repo,
            env: [...env, "FLEETCTL_NO_ESSENTIALS_CHECK=1"],
          }),
          "fleetctl doctor",
        );
      },
    );

    // The Berth sandbox (task P2.SS1.SH1.T49, D28): Landlock through `fleetctl sandbox exec`.
    await step(
      "sandbox",
      "the Berth sandbox holds where Landlock is, and is refused, never run unbounded, where it is not",
      () => {
        const state = JSON.parse(
          must(fleetctl(tmp, "sandbox", "--json"), "fleetctl sandbox --json")
            .out,
        ) as { available: boolean; reason?: string };
        const found: SandboxExpectation = state.available ? "pass" : "refused";
        if (opts.sandbox !== undefined && opts.sandbox !== found)
          throw new Error(
            `expected the sandbox to ${opts.sandbox === "pass" ? "be available" : "be refused"}, but it ${state.available ? "is available" : `is not: ${state.reason}`}`,
          );
        if (!state.available) {
          if (fleetctl(tmp, "sandbox", "on").code === 0)
            throw new Error(
              "fleetctl sandbox on was accepted with no Landlock",
            );
          const ran = fleetctl(
            tmp,
            "sandbox",
            "exec",
            "--write",
            at("box"),
            "--",
            "sh",
            "-c",
            "echo started",
          );
          if (ran.code !== 126 || ran.out.includes("started"))
            throw new Error(
              `sandbox exec did not refuse (exit ${ran.code}): ${firstLine(ran.out || ran.err)}`,
            );
          out(`sandbox: refused here (${state.reason})`);
          return;
        }
        must(fleetctl(tmp, "sandbox", "on"), "fleetctl sandbox on");
        must(
          run(tmp, "sh", "-c", `echo '{}' > ${at("home")}/.claude.json`),
          "write .claude.json",
        );
        const probe = must(
          fleetctl(
            tmp,
            "sandbox",
            "exec",
            "--write",
            at("box"),
            "--write",
            at("no-such-folder"),
            "--file",
            at("home/.claude.json"),
            "--",
            "sh",
            "-c",
            sandboxProbe(at("box"), at("outside"), at("home")),
          ),
          "fleetctl sandbox exec",
        ).out.split(/\r?\n/);
        const missing = SANDBOX_PROBE_OK.filter((l) => !probe.includes(l));
        if (missing.length > 0)
          throw new Error(
            `the boundary did not hold: wanted ${missing.join(", ")}; got ${probe.join(", ")}`,
          );
        must(fleetctl(tmp, "sandbox", "off"), "fleetctl sandbox off");
        out("sandbox: Landlock boundary holds here");
      },
    );

    await step(
      "task",
      "a plan is stored and a task is added to its Ship",
      () => {
        writeFileSync(join(local, "plan.json"), JSON.stringify(SAMPLE_PLAN));
        copy(join(local, "plan.json"), at("plan.json"));
        must(
          fleetctl(repo, "plan", "import", at("plan.json")),
          "fleetctl plan import",
        );
        must(
          fleetctl(
            repo,
            "task",
            "add",
            "--parent",
            SHIP,
            "--id",
            TASK,
            "--title",
            "Say ready",
            "--desc",
            "A smoke run.",
          ),
          "fleetctl task add",
        );
        if (
          !must(
            fleetctl(repo, "task", "show", TASK),
            "fleetctl task show",
          ).out.includes(TASK)
        )
          throw new Error("the task is not in the plan");
      },
    );

    await step(
      "fake-core",
      "the fake core is listening on its socket",
      async () => {
        core = host.startCore(at("fake-core.mjs"), at("core.sock"));
        const ready = await new Promise<boolean>((done) => {
          const timer = setTimeout(() => done(false), 30_000);
          core?.stdout?.on("data", (d: Buffer) => {
            if (d.toString().includes("fake-core ready")) {
              clearTimeout(timer);
              done(true);
            }
          });
          core?.on("exit", () => done(false));
        });
        if (!ready) throw new Error("the fake core did not start");
      },
    );

    let berth = "";
    let address = "";
    await step(
      "dispatch",
      "a Commander is dispatched into .fleet/spacedock/ and its berth exists",
      () => {
        const r = must(
          fleetctl(
            repo,
            "dispatch",
            TASK,
            "--class",
            "claude-code",
            "--no-window",
            "--repo",
            repo,
            "--json",
          ),
          "fleetctl dispatch",
        );
        const got = JSON.parse(r.out) as {
          berth: { path: string };
          address: string;
        };
        berth = got.berth.path;
        address = got.address;
        if (!berth.endsWith(`/.fleet/spacedock/cmd-${TASK}`))
          throw new Error(`the berth is not under .fleet/spacedock/: ${berth}`);
        must(run(repo, "test", "-d", berth), "the berth folder does not exist");
      },
    );

    await step("agents", "fleetctl agent ls --json lists the Commander", () => {
      const rows = JSON.parse(
        must(fleetctl(repo, "agent", "ls", "--json"), "fleetctl agent ls").out,
      ) as { address: string }[];
      if (!rows.some((x) => x.address === address))
        throw new Error("agent ls does not list the Commander");
    });

    await step(
      "inbox",
      "a steering message is listed after send, gone after ack",
      () => {
        must(
          fleetctl(repo, "inbox", "send", TASK, "keep going"),
          "fleetctl inbox send",
        );
        if (
          !must(
            fleetctl(repo, "inbox", "list", TASK),
            "inbox list",
          ).out.includes("keep going")
        )
          throw new Error("the sent message is not listed");
        must(fleetctl(repo, "inbox", "ack", TASK, "1"), "fleetctl inbox ack");
        if (
          must(
            fleetctl(repo, "inbox", "list", TASK),
            "inbox list",
          ).out.includes("keep going")
        )
          throw new Error("the message is still listed after ack");
      },
    );

    await step(
      "report",
      "the Commander reports done from its berth and the ledger takes it",
      () => {
        // A build Task's done is refused while its branch changes no file (task P10.SS1.SH1.T189).
        must(
          run(
            berth,
            "sh",
            "-c",
            "echo work > smoke-work.txt && git add smoke-work.txt && git -c user.name=smoke -c user.email=smoke@example.invalid commit -q -m stand-in-work && git branch -f smoke-kept HEAD",
          ),
          "commit stand-in work",
        );
        // And while it has no proof (task P29.SS2.SH1.T1): its try-it step fails without the work.
        must(
          fleetctl(
            repo,
            "task",
            "set",
            TASK,
            "--desc",
            "Try it: (1) `grep -q work smoke-work.txt`.",
          ),
          "fleetctl task set",
        );
        must(fleetctl(berth, "proof", "run"), "fleetctl proof run");
        must(
          fleetctl(
            berth,
            "report",
            "done",
            "smoke run finished",
            "--proof",
            `.fleet/proof/${TASK}.json`,
          ),
          "fleetctl report",
        );
      },
    );

    await step(
      "teardown",
      "fleetctl teardown closes the terminal and removes the berth, and a second run does nothing",
      () => {
        const first = must(
          fleetctl(repo, "teardown", TASK, "--repo", repo),
          "fleetctl teardown",
        );
        if (!first.out.startsWith(`tore down ${TASK}`))
          throw new Error(`unexpected output: ${firstLine(first.out)}`);
        const again = must(
          fleetctl(repo, "teardown", TASK, "--repo", repo),
          "the second fleetctl teardown",
        );
        if (!again.out.startsWith("nothing to tear down"))
          throw new Error(
            `the second run did something: ${firstLine(again.out)}`,
          );
      },
    );

    await step(
      "clean",
      "no terminal and no berth is left, and git worktree list shows only the repository",
      () => {
        const terms = JSON.parse(
          must(
            fleetctl(repo, "agent", "ls", "--all", "--json"),
            "fleetctl agent ls",
          ).out,
        ) as unknown[];
        if (terms.length > 0)
          throw new Error(`${terms.length} terminal(s) are left`);
        const berths = JSON.parse(
          must(fleetctl(repo, "berth", "ls", "--json"), "fleetctl berth ls")
            .out,
        ) as unknown[];
        if (berths.length > 0)
          throw new Error(`${berths.length} berth(s) are left`);
        const wt = must(
          run(repo, "git", "worktree", "list"),
          "git worktree list",
        )
          .out.split(/\r?\n/)
          .filter(Boolean);
        if (wt.length !== 1)
          throw new Error(`git worktree list shows ${wt.length} worktrees`);
        const status = must(
          run(repo, "git", "status", "--porcelain"),
          "git status",
        ).out;
        if (status !== "")
          throw new Error(`the repository is not clean: ${firstLine(status)}`);
      },
    );
  } catch (e) {
    total++;
    out(`FAIL setup: ${firstLine(e instanceof Error ? e.message : String(e))}`);
  } finally {
    // Stop the fake core (its standard input ends), then remove the temporary directory.
    core?.stdin?.end();
    await new Promise((r) => setTimeout(r, 500));
    core?.kill();
    if (tmp.startsWith("/tmp/fleetsmoke-")) {
      const rm = host.exec(["rm", "-rf", tmp]);
      const left = host.exec(["test", "-e", tmp]);
      out(
        rm.code === 0 && left.code !== 0
          ? `cleanup: removed ${tmp} in the distribution`
          : `cleanup: FAILED to remove ${tmp} in the distribution`,
      );
    }
    try {
      rmSync(local, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // the temporary folder is left for the system's cleanup
    }
  }
  const ok = passed === total && total > 0;
  out(
    ok
      ? `linux smoke: PASS (${passed} of ${total} steps)`
      : `linux smoke: FAIL (${passed} of ${total} steps passed)`,
  );
  return { ok, passed, total };
}
