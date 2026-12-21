// `bun run linux:containers` (Issue 07, .scratch/install-and-linux): the container definitions and
// the script, driven with a stand-in runner. No Docker, no SSH and no network: the real build is
// `bun run linux:containers` on the Mac.
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  CONTAINERS,
  type Container,
  collectPublicKeys,
  type Deps,
  linuxStateDir,
  parseArgs,
  parseProbe,
  probeProblems,
  type RunResult,
  runLinuxContainers,
  whyNotExited,
} from "../scripts/linux-containers.ts";
import { scratchDir as makeScratch } from "../src/scratch.ts";

const made: string[] = [];
const scratchDir = (prefix: string) => {
  const d = makeScratch(prefix);
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const repo = resolve(import.meta.dir, "..");
const defs = join(repo, "containers", "linux");
const compose = readFileSync(join(defs, "compose.yaml"), "utf8");

const GOOD_ARM =
  "arch=aarch64\ngit=git version 2.47.0\nbun=1.4.2\nrepo=4cf41e4\nhc=hc 0.1.22\nfleetctl=0.7.3 (4cf41e4 2026-12-03)\n";
const GOOD_X64 = GOOD_ARM.replace("aarch64", "x86_64");

function fakeDeps(over: Partial<Deps> = {}) {
  const home = scratchDir("linux-containers-home-");
  mkdirSync(join(home, ".ssh"));
  writeFileSync(join(home, ".ssh", "id_ed25519.pub"), "ssh-ed25519 AAAA mac\n");
  const calls: { cmd: string; args: string[]; env?: Record<string, string> }[] =
    [];
  const lines: string[] = [];
  const work = scratchDir("linux-containers-repo-");
  const state = linuxStateDir(scratchDir("linux-containers-fleet-home-"));
  // A stand-in for this Mac's herdr-core: `hc machine add` adds to the list that both
  // `hc machine ls --json` and `fleetctl sector ls --json` print.
  const macHostKeyFile = join(home, "mac_host_key.pub");
  writeFileSync(macHostKeyFile, "ssh-ed25519 MACHOSTKEY root@mac\n");
  const fleetMembers = [
    { name: "mac-test", how: "this_machine" },
    {
      name: "pc-test",
      how: "direct",
      state: "connected",
      target: "u@pc.local",
    },
  ];
  const sectors: { name: string; state: string; target: string }[] = [];
  const knownHosts = join(home, ".ssh", "known_hosts");
  const deps: Deps = {
    platform: "darwin",
    repo: work,
    home,
    out: (l) => lines.push(l),
    sleep: () => {},
    state,
    macHostKeyFile,
    run: (cmd, args, opts): RunResult => {
      calls.push({ cmd, args, env: opts?.env });
      if (cmd === "docker" && args[0] === "exec") {
        const names = args.includes("ls") ? ["mac-test", "pc-test"] : [];
        return {
          code: 0,
          stdout: JSON.stringify({
            machines: names.map((name) => ({ name, state: "connected" })),
          }),
        };
      }
      if (cmd === "git") return { code: 0, stdout: "/mac/FleetCommand/.git\n" };
      if (cmd === "ssh") {
        const port = Number(args[args.indexOf("-p") + 1]);
        const amd = port === 2225 || port === 2226;
        return { code: 0, stdout: amd ? GOOD_X64 : GOOD_ARM };
      }
      if (cmd === "ssh-keygen" && args[0] === "-q") {
        const key = args[args.indexOf("-f") + 1] as string;
        writeFileSync(`${key}.pub`, `ssh-ed25519 HOST${key.length} fc\n`);
      }
      if (cmd === "ssh-keygen" && args[0] === "-F") {
        const text = existsSync(knownHosts)
          ? readFileSync(knownHosts, "utf8")
          : "";
        const hit = text
          .split("\n")
          .filter((l) => l.startsWith(`${args[1]} `))
          .join("\n");
        return { code: hit ? 0 : 1, stdout: hit };
      }
      if (cmd === "hc" && args[1] === "add") {
        sectors.push({
          name: args[args.indexOf("--name") + 1] as string,
          state: "connected",
          target: `ssh://${args[2]}`,
        });
        return { code: 0, stdout: "{}" };
      }
      if ((cmd === "hc" && args[1] === "ls") || cmd === "bun")
        return {
          code: 0,
          stdout: JSON.stringify({ machines: sectors, members: fleetMembers }),
        };
      return { code: 0, stdout: "" };
    },
    ...over,
  };
  return { deps, calls, lines, work, sectors, knownHosts, state };
}

describe("the container definitions", () => {
  test("define the seven containers with their platform and port, and no Alpine", () => {
    expect(CONTAINERS.map((c) => c.name)).toEqual([
      "ubuntu",
      "debian",
      "fedora",
      "rocky",
      "arch",
      "ubuntu-x64",
      "kali",
    ]);
    for (const c of CONTAINERS)
      expect(compose).toMatch(
        new RegExp(
          `\\n  ${c.name}:\\n[\\s\\S]*?platform: ${c.platform}[\\s\\S]*?"${c.port}:22"`,
        ),
      );
    for (const f of readdirSync(defs).filter((n) => n !== "README.md"))
      expect(readFileSync(join(defs, f), "utf8").toLowerCase()).not.toContain(
        "alpine",
      );
  });

  test("native arm64 for Ubuntu, Debian, Fedora and Rocky; amd64 emulation for Arch and one Ubuntu", () => {
    const amd = CONTAINERS.filter((c) => c.platform === "linux/amd64").map(
      (c) => c.name,
    );
    expect(amd).toEqual(["arch", "ubuntu-x64"]);
    expect(readFileSync(join(defs, "arch.Dockerfile"), "utf8")).toContain(
      "FROM archlinux:latest",
    );
  });

  test("every Dockerfile installs sshd and git, pins Bun to the repository's version and uses the shared start-up", () => {
    // The pin is the repository's, not the running Bun's: machines update Bun on their own.
    const bunVersion = "1.4.2";
    for (const f of readdirSync(defs).filter((n) =>
      n.endsWith(".Dockerfile"),
    )) {
      const text = readFileSync(join(defs, f), "utf8");
      expect(text).toMatch(/openssh/);
      expect(text).toMatch(/\bgit\b/);
      expect(text).toContain(`ARG BUN_VERSION=${bunVersion}`);
      expect(text).toContain("https://bun.sh/install");
      expect(text).toContain('ENTRYPOINT ["/usr/local/bin/fleet-entrypoint"]');
      // herdr-core through Herdr's official installer, pinned to the fleet's version.
      expect(text).toContain("ARG HC_VERSION=0.1.22");
      expect(text).toContain("https://releases.herdr.dev/core/install.sh");
    }
  });

  test("every Dockerfile has the installer's desktop libraries and the keeper", () => {
    // The one installer step that needs root is baked into the image, so the installer, run as
    // `fleet` (no sudo), finds every library installed. The lists are desktop_libraries().
    const installer = readFileSync(join(repo, "scripts", "install.sh"), "utf8");
    const list = (pm: string) => {
      const m = new RegExp(`\\n\\s*${pm}\\) set -- ([\\s\\S]*?) ;;`).exec(
        installer,
      );
      if (!m?.[1]) throw new Error(`no ${pm} list in install.sh`);
      return m[1].replaceAll("\\", " ").split(/\s+/).filter(Boolean);
    };
    const pms: Record<string, string> = {
      ubuntu: "apt",
      debian: "apt",
      fedora: "dnf",
      rocky: "dnf",
      arch: "pacman",
      kali: "apt",
    };
    for (const [distro, pm] of Object.entries(pms)) {
      const text = readFileSync(join(defs, `${distro}.Dockerfile`), "utf8");
      for (const pkg of list(pm)) expect(text).toContain(` ${pkg}`);
      expect(text).toContain(
        "COPY fleet-install.sh /usr/local/bin/fleet-install",
      );
    }
  });

  test("the start-up runs the keeper, puts the install on herdr-core's PATH and allows SSH keys only", () => {
    const entry = readFileSync(join(defs, "entrypoint.sh"), "utf8");
    expect(entry).toContain("/usr/local/bin/fleet-install --watch");
    expect(entry).toMatch(/FLEET_PATH=\/home\/fleet\/\.local\/bin:/);
    expect(entry).toContain(
      "PATH=$FLEET_PATH; export PATH; exec /usr/local/bin/hc server start",
    );
    // The keeper runs the published Linux installer from the Mac's main, as a user would.
    const keeper = readFileSync(join(defs, "fleet-install.sh"), "utf8");
    expect(keeper).toContain(':scripts/install.sh"');
    expect(keeper).toContain(
      'FLEET_INSTALL_REPO_URL="$src" nice -n "$nice_level" sh "$installer"',
    );
    expect(entry).toContain("PasswordAuthentication=no");
    expect(entry).toContain("PermitRootLogin=no");
    expect(compose).toContain("/srv/fleetcommand.git:ro");
  });

  test("is a package.json script", async () => {
    const pkg = (await Bun.file(join(repo, "package.json")).json()) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["linux:containers"]).toBe(
      "bun scripts/linux-containers.ts",
    );
  });
});

describe("bun run linux:containers", () => {
  test("reads its options and refuses an unknown one", () => {
    expect(parseArgs([])).toEqual({
      dryRun: false,
      checkOnly: false,
      only: [],
      join: true,
      desktops: [],
    });
    expect(
      parseArgs(["--dry-run", "--only", "arch", "--only", "rocky"]),
    ).toEqual({
      dryRun: true,
      checkOnly: false,
      only: ["arch", "rocky"],
      join: true,
      desktops: [],
    });
    expect(parseArgs(["--no-join"]).join).toBe(false);
    expect(() => parseArgs(["--only", "alpine"])).toThrow("--only takes");
    expect(() => parseArgs(["--pc"])).toThrow("unknown option --pc");
  });

  test("refuses to run anywhere but the Mac and runs nothing", () => {
    for (const platform of ["win32", "linux"]) {
      const { deps, calls, lines } = fakeDeps({ platform });
      expect(runLinuxContainers(parseArgs([]), deps)).toBe(1);
      expect(calls).toEqual([]);
      expect(lines.join("\n")).toContain("Docker work runs on the Mac only");
    }
  });

  test("a dry run prints every step and runs neither Docker nor SSH", () => {
    const { deps, calls, lines } = fakeDeps();
    expect(runLinuxContainers(parseArgs(["--dry-run"]), deps)).toBe(0);
    expect(calls.map((c) => c.cmd)).toEqual(["git", "bun"]);
    const text = lines.join("\n");
    expect(text).toContain(
      "join: hc machine add fleet@127.0.0.1:2221 --name fc-ubuntu --json",
    );
    expect(text).toContain("sector ls --json");
    expect(text).toContain("up -d --build --force-recreate ubuntu debian");
    expect(text).toContain("check: ssh -p 2226");
    expect(text).toContain("dry run: nothing was changed");
  });

  test("one command rebuilds all seven and checks each over SSH", () => {
    const { deps, calls, lines, work, state } = fakeDeps();
    expect(runLinuxContainers(parseArgs([]), deps)).toBe(0);
    const docker = calls.find((c) => c.cmd === "docker");
    expect(docker?.args).toEqual([
      "compose",
      "-f",
      join(work, "containers", "linux", "compose.yaml"),
      // Kali is always the full desktop, so the override that builds it so is always there.
      "-f",
      join(state, "compose.desktops.yaml"),
      "-p",
      "fc-linux",
      "up",
      "-d",
      "--build",
      "--force-recreate",
      ...CONTAINERS.map((c) => c.name),
    ]);
    const override = readFileSync(join(state, "compose.desktops.yaml"), "utf8");
    expect(override).toContain(
      "  kali:\n    build:\n      args:\n        DESKTOP: full\n    volumes:\n      - fc-kali-home:/home/fleet",
    );
    expect(override).not.toContain("ubuntu:");
    expect(docker?.env).toEqual({
      FC_REPO_GIT: "/mac/FleetCommand/.git",
      FC_LINUX_STATE: state,
    });
    expect(
      calls.filter(
        (c) =>
          c.cmd === "ssh-keygen" &&
          c.args[0] === "-q" &&
          !c.args.includes("fleet-container-key"),
      ),
    ).toHaveLength(7);
    expect(calls.filter((c) => c.cmd === "ssh")).toHaveLength(7);
    expect(readFileSync(join(state, "authorized_keys"), "utf8")).toBe(
      "ssh-ed25519 AAAA mac\n",
    );
    expect(lines.at(-1)).toBe("linux:containers: all 7 pass");
  });

  test("mounts the registered spacedock's git and sets refs/fleet/main there first (T221)", () => {
    const { deps, calls } = fakeDeps({ registeredRepo: "/mac/registered" });
    expect(runLinuxContainers(parseArgs([]), deps)).toBe(0);
    const git = calls.filter((c) => c.cmd === "git");
    expect(git.length).toBeGreaterThanOrEqual(2);
    expect(git.every((c) => c.args[1] === "/mac/registered")).toBe(true);
    expect(
      git.some((c) => c.args.includes("+refs/heads/main:refs/fleet/main")),
    ).toBe(true);
  });

  test("each container joins this Mac's fleet as a Sector and shows connected in fleetctl sector ls", () => {
    const { deps, calls, lines, work, sectors, knownHosts } = fakeDeps();
    expect(runLinuxContainers(parseArgs([]), deps)).toBe(0);
    const adds = calls.filter((c) => c.cmd === "hc" && c.args[1] === "add");
    expect(adds.map((c) => c.args)).toEqual(
      CONTAINERS.map((c) => [
        "machine",
        "add",
        `fleet@127.0.0.1:${c.port}`,
        "--name",
        `fc-${c.name}`,
        "--json",
      ]),
    );
    expect(sectors.map((m) => m.name)).toEqual(
      CONTAINERS.map((c) => `fc-${c.name}`),
    );
    // herdr-core's ssh asks nothing, so each container's kept host key is trusted first.
    const trusted = readFileSync(knownHosts, "utf8").trim().split("\n");
    expect(trusted).toHaveLength(7);
    expect(trusted[0]).toStartWith("[127.0.0.1]:2221 ssh-ed25519 HOST");
    // The proof is fleetctl's own sector ls, run from this checkout.
    expect(
      calls.some(
        (c) =>
          c.cmd === "bun" &&
          c.args.join(" ") ===
            `${join(work, "src", "cli.ts")} sector ls --json`,
      ),
    ).toBe(true);
    const text = lines.join("\n");
    expect(text).toContain(
      "fc-arch         joined  fleetctl sector ls: connected, ssh://fleet@127.0.0.1:2225",
    );
  });

  test("running it again adds no Sector and no known host twice", () => {
    const { deps, calls, sectors, knownHosts } = fakeDeps();
    expect(runLinuxContainers(parseArgs([]), deps)).toBe(0);
    calls.length = 0;
    expect(runLinuxContainers(parseArgs(["--check"]), deps)).toBe(0);
    expect(calls.some((c) => c.cmd === "hc" && c.args[1] === "add")).toBe(
      false,
    );
    expect(sectors).toHaveLength(7);
    expect(readFileSync(knownHosts, "utf8").trim().split("\n")).toHaveLength(7);
  });

  test("a rebuilt container whose Sector shows unreachable is forgotten and added again", () => {
    const { deps, calls, lines, sectors } = fakeDeps();
    sectors.push({
      name: "fc-ubuntu",
      state: "unreachable",
      target: "ssh://fleet@127.0.0.1:2221",
    });
    const run = deps.run;
    deps.run = (cmd, args, opts) => {
      if (cmd === "hc" && args[1] === "rm") {
        calls.push({ cmd, args });
        sectors.splice(
          sectors.findIndex((m) => m.name === args[2]),
          1,
        );
        return { code: 0, stdout: "{}" };
      }
      return run(cmd, args, opts);
    };
    expect(runLinuxContainers(parseArgs(["--only", "ubuntu"]), deps)).toBe(0);
    expect(
      calls
        .filter((c) => c.cmd === "hc" && c.args[1] !== "ls")
        .map((c) => c.args.slice(0, 3).join(" ")),
    ).toEqual(["machine rm fc-ubuntu", "machine add fleet@127.0.0.1:2221"]);
    expect(sectors).toEqual([
      {
        name: "fc-ubuntu",
        state: "connected",
        target: "ssh://fleet@127.0.0.1:2221",
      },
    ]);
    expect(lines.join("\n")).toContain(
      "rejoin: hc machine rm fc-ubuntu (it shows unreachable)",
    );
  });

  test("a stale host key for a container's port is replaced, other known hosts are kept", () => {
    const { deps, calls, knownHosts } = fakeDeps();
    writeFileSync(
      knownHosts,
      "pc.example ssh-ed25519 PCKEY\n[127.0.0.1]:2224 ssh-ed25519 OLDKEY\n",
    );
    expect(runLinuxContainers(parseArgs(["--only", "rocky"]), deps)).toBe(0);
    expect(
      calls.some(
        (c) =>
          c.cmd === "ssh-keygen" &&
          c.args.join(" ") === `-R [127.0.0.1]:2224 -f ${knownHosts}`,
      ),
    ).toBe(true);
    expect(readFileSync(knownHosts, "utf8")).toContain(
      "pc.example ssh-ed25519 PCKEY",
    );
  });

  test("a Sector that does not come up connected fails by name, and --no-join joins nothing", () => {
    const { deps, lines, sectors } = fakeDeps();
    const run = deps.run;
    deps.run = (cmd, args, opts) => {
      const r = run(cmd, args, opts);
      for (const m of sectors)
        if (m.name === "fc-fedora") m.state = "unreachable";
      return r;
    };
    expect(runLinuxContainers(parseArgs([]), deps)).toBe(1);
    expect(lines.join("\n")).toContain(
      "fc-fedora       FAIL  not joined: fleetctl sector ls shows it unreachable",
    );
    expect(lines.at(-1)).toBe("linux:containers: 1 of 7 failed");

    const other = fakeDeps();
    expect(runLinuxContainers(parseArgs(["--no-join"]), other.deps)).toBe(0);
    expect(other.calls.some((c) => c.cmd === "hc")).toBe(false);
  });

  test("stops plainly when this Mac's herdr-core does not answer", () => {
    const { deps, lines } = fakeDeps();
    const run = deps.run;
    deps.run = (cmd, args, opts) =>
      cmd === "hc" ? { code: 1, stdout: "" } : run(cmd, args, opts);
    expect(runLinuxContainers(parseArgs(["--only", "debian"]), deps)).toBe(1);
    expect(lines.join("\n")).toContain(
      "fc-debian       FAIL  not joined: this Mac's herdr-core did not answer",
    );
  });

  test("no sign-in or key goes into a container: only public keys and herdr-core", () => {
    const entry = readFileSync(join(defs, "entrypoint.sh"), "utf8");
    expect(entry).toContain("/usr/local/bin/hc server start");
    for (const f of readdirSync(defs).filter((n) => n !== "README.md")) {
      const text = readFileSync(join(defs, f), "utf8");
      expect(text).not.toMatch(
        /ANTHROPIC_|OPENAI_|API_KEY|_TOKEN|id_ed25519[^.]|auth login/,
      );
    }
    expect(compose).not.toMatch(/\.ssh|\.claude|\.codex|\.config/);
  });

  test("--check only checks, and a container without its clone fails by name", () => {
    const { deps, calls, lines } = fakeDeps();
    deps.run = (cmd, args) => {
      calls.push({ cmd, args });
      return { code: 0, stdout: GOOD_ARM.replace("repo=4cf41e4", "repo=") };
    };
    expect(
      runLinuxContainers(parseArgs(["--check", "--only", "debian"]), deps),
    ).toBe(1);
    expect(
      calls.every(
        (c) =>
          ["ssh", "bun", "hc", "docker", "ssh-keygen"].includes(c.cmd) &&
          !(c.cmd === "docker" && c.args[0] === "compose"),
      ),
    ).toBe(true);
    expect(lines.join("\n")).toContain(
      "fc-debian       FAIL  Debian stable, port 2222: no repository clone",
    );
  });

  test("a docker compose killed by a signal says so, instead of a bare failure (P10.SS1.SH1.T218)", () => {
    const { deps, lines } = fakeDeps();
    const inner = deps.run;
    deps.run = (cmd, args, opts) =>
      cmd === "docker" && args[0] === "compose"
        ? { code: 1, stdout: "", why: "killed by SIGTERM" }
        : inner(cmd, args, opts);
    expect(runLinuxContainers(parseArgs([]), deps)).toBe(1);
    expect(lines.join("\n")).toContain(
      "PROBLEM: docker compose failed: killed by SIGTERM",
    );
  });

  test("whyNotExited names a signal or a spawn error, and nothing for a plain exit", () => {
    expect(whyNotExited({ status: 1 })).toBeUndefined();
    expect(whyNotExited({ status: null, signal: "SIGTERM" })).toBe(
      "killed by SIGTERM",
    );
    expect(
      whyNotExited({ status: null, error: new Error("spawnSync ENOBUFS") }),
    ).toContain("ENOBUFS");
  });

  test("the state the containers mount lives in the fleet home, never in the checkout it was run from", () => {
    const { deps, calls, work, state } = fakeDeps();
    expect(state).toBe(join(dirname(state), "linux"));
    expect(runLinuxContainers(parseArgs([]), deps)).toBe(0);
    expect(existsSync(join(state, "authorized_keys"))).toBe(true);
    for (const c of CONTAINERS)
      expect(
        existsSync(
          join(state, "host-keys", c.name, "ssh_host_ed25519_key.pub"),
        ),
      ).toBe(true);
    // Removing the checkout (an agent's isolated copy at clean-up) loses nothing the containers use.
    expect(existsSync(join(work, ".fleet", "linux"))).toBe(false);
    const docker = calls.find((c) => c.cmd === "docker");
    expect(docker?.env?.FC_LINUX_STATE?.startsWith(work)).toBe(false);
    // The real command takes it from the fleet home.
    const script = readFileSync(
      join(repo, "scripts", "linux-containers.ts"),
      "utf8",
    );
    expect(script).toContain("state: linuxStateDir(getFleetHome())");
  });

  test("host keys an earlier run kept in the checkout are taken over once, so known_hosts stays right", () => {
    const { deps, calls, lines, work, state } = fakeDeps();
    const old = join(work, ".fleet", "linux", "host-keys", "arch");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "ssh_host_ed25519_key"), "OLD PRIVATE");
    writeFileSync(
      join(old, "ssh_host_ed25519_key.pub"),
      "ssh-ed25519 OLDARCH fc\n",
    );
    expect(runLinuxContainers(parseArgs(["--only", "arch"]), deps)).toBe(0);
    expect(
      readFileSync(
        join(state, "host-keys", "arch", "ssh_host_ed25519_key"),
        "utf8",
      ),
    ).toBe("OLD PRIVATE");
    expect(
      calls.some(
        (c) =>
          c.cmd === "ssh-keygen" &&
          c.args[0] === "-q" &&
          !c.args.includes("fleet-container-key"),
      ),
    ).toBe(false);
    expect(lines.join("\n")).toContain(`host key: take over ${old}`);
  });

  test("stops plainly when there is no public key to allow", () => {
    const { deps, calls, lines } = fakeDeps({
      home: scratchDir("linux-containers-empty-"),
    });
    expect(runLinuxContainers(parseArgs([]), deps)).toBe(1);
    expect(calls.map((c) => c.cmd)).toEqual(["git", "git"]);
    expect(lines.join("\n")).toContain("no public key");
  });
});

describe("the SSH probe", () => {
  test("passes the right architecture, git, Bun and a clone; names each gap", () => {
    const ubuntu = CONTAINERS[0] as Container;
    const arch = CONTAINERS[4] as Container;
    expect(probeProblems(ubuntu, parseProbe(GOOD_ARM))).toEqual([]);
    expect(probeProblems(arch, parseProbe(GOOD_X64))).toEqual([]);
    expect(probeProblems(arch, parseProbe(GOOD_ARM))).toEqual([
      "arch aarch64 (expected x86_64)",
    ]);
    expect(probeProblems(ubuntu, parseProbe("arch=aarch64\n"))).toEqual([
      "no git",
      "no bun",
      "no repository clone",
      "no herdr-core",
      "no fleetctl in ~/.local/bin (installed at first start)",
    ]);
  });

  test("allowed keys come from authorized_keys and *.pub, once each", () => {
    const home = scratchDir("linux-containers-keys-");
    mkdirSync(join(home, ".ssh"));
    writeFileSync(
      join(home, ".ssh", "authorized_keys"),
      "# comment\nssh-ed25519 PC pc\nssh-ed25519 AAAA mac\n",
    );
    writeFileSync(
      join(home, ".ssh", "id_ed25519.pub"),
      "ssh-ed25519 AAAA mac\n",
    );
    writeFileSync(join(home, ".ssh", "id_ed25519"), "PRIVATE");
    expect(collectPublicKeys(home)).toEqual([
      "ssh-ed25519 PC pc",
      "ssh-ed25519 AAAA mac",
    ]);
  });
});
