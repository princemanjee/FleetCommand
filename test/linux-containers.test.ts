// `bun run linux:containers` (Issue 07, .scratch/install-and-linux): the container definitions and
// the script, driven with a stand-in runner. No Docker, no SSH and no network: the real build is
// `bun run linux:containers` on the Mac.
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  rmSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  type Container,
  CONTAINERS,
  collectPublicKeys,
  type Deps,
  parseArgs,
  parseProbe,
  probeProblems,
  type RunResult,
  runLinuxContainers,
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
  "arch=aarch64\ngit=git version 2.47.0\nbun=1.4.2\nrepo=4cf41e4\n";
const GOOD_X64 = GOOD_ARM.replace("aarch64", "x86_64");

function fakeDeps(over: Partial<Deps> = {}) {
  const home = scratchDir("linux-containers-home-");
  mkdirSync(join(home, ".ssh"));
  writeFileSync(join(home, ".ssh", "id_ed25519.pub"), "ssh-ed25519 AAAA mac\n");
  const calls: { cmd: string; args: string[]; env?: Record<string, string> }[] =
    [];
  const lines: string[] = [];
  const work = scratchDir("linux-containers-repo-");
  const deps: Deps = {
    platform: "darwin",
    repo: work,
    home,
    out: (l) => lines.push(l),
    sleep: () => {},
    run: (cmd, args, opts): RunResult => {
      calls.push({ cmd, args, env: opts?.env });
      if (cmd === "git") return { code: 0, stdout: "/mac/FleetCommand/.git\n" };
      if (cmd === "ssh") {
        const port = Number(args[args.indexOf("-p") + 1]);
        const amd = port === 2225 || port === 2226;
        return { code: 0, stdout: amd ? GOOD_X64 : GOOD_ARM };
      }
      return { code: 0, stdout: "" };
    },
    ...over,
  };
  return { deps, calls, lines, work };
}

describe("the container definitions", () => {
  test("define the six containers with their platform and port, and no Alpine", () => {
    expect(CONTAINERS.map((c) => c.name)).toEqual([
      "ubuntu",
      "debian",
      "fedora",
      "rocky",
      "arch",
      "ubuntu-x64",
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
    const bunVersion = Bun.version;
    for (const f of readdirSync(defs).filter((n) =>
      n.endsWith(".Dockerfile"),
    )) {
      const text = readFileSync(join(defs, f), "utf8");
      expect(text).toMatch(/openssh/);
      expect(text).toMatch(/\bgit\b/);
      expect(text).toContain(`ARG BUN_VERSION=${bunVersion}`);
      expect(text).toContain("https://bun.sh/install");
      expect(text).toContain('ENTRYPOINT ["/usr/local/bin/fleet-entrypoint"]');
    }
  });

  test("the start-up clones the repository and allows SSH keys only", () => {
    const entry = readFileSync(join(defs, "entrypoint.sh"), "utf8");
    expect(entry).toContain("git clone --quiet /srv/fleetcommand.git");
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
    });
    expect(
      parseArgs(["--dry-run", "--only", "arch", "--only", "rocky"]),
    ).toEqual({ dryRun: true, checkOnly: false, only: ["arch", "rocky"] });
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
    expect(calls.map((c) => c.cmd)).toEqual(["git"]);
    const text = lines.join("\n");
    expect(text).toContain("up -d --build --force-recreate ubuntu debian");
    expect(text).toContain("check: ssh -p 2226");
    expect(text).toContain("dry run: nothing was changed");
  });

  test("one command rebuilds all six and checks each over SSH", () => {
    const { deps, calls, lines, work } = fakeDeps();
    expect(runLinuxContainers(parseArgs([]), deps)).toBe(0);
    const docker = calls.find((c) => c.cmd === "docker");
    expect(docker?.args).toEqual([
      "compose",
      "-f",
      join(work, "containers", "linux", "compose.yaml"),
      "-p",
      "fc-linux",
      "up",
      "-d",
      "--build",
      "--force-recreate",
      ...CONTAINERS.map((c) => c.name),
    ]);
    expect(docker?.env).toEqual({
      FC_REPO_GIT: "/mac/FleetCommand/.git",
      FC_LINUX_STATE: join(work, ".fleet", "linux"),
    });
    expect(calls.filter((c) => c.cmd === "ssh-keygen")).toHaveLength(6);
    expect(calls.filter((c) => c.cmd === "ssh")).toHaveLength(6);
    expect(
      readFileSync(join(work, ".fleet", "linux", "authorized_keys"), "utf8"),
    ).toBe("ssh-ed25519 AAAA mac\n");
    expect(lines.at(-1)).toBe("linux:containers: all 6 pass");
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
    expect(calls.every((c) => c.cmd === "ssh")).toBe(true);
    expect(lines.join("\n")).toContain(
      "fc-debian       FAIL  Debian stable, port 2222: no repository clone",
    );
  });

  test("stops plainly when there is no public key to allow", () => {
    const { deps, calls, lines } = fakeDeps({
      home: scratchDir("linux-containers-empty-"),
    });
    expect(runLinuxContainers(parseArgs([]), deps)).toBe(1);
    expect(calls.map((c) => c.cmd)).toEqual(["git"]);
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
