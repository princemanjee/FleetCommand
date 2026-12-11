// scripts/linux-test.ts (`bun run linux:test`): a stand-in SSH, so no Docker or container is needed.
import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import type { Container } from "../scripts/linux-containers.ts";
import type { LinuxResult } from "../scripts/linux-smoke.ts";
import {
  CATCH_UP,
  INSTALLED,
  type LinuxTestDeps,
  parseTestArgs,
  runLinuxTest,
} from "../scripts/linux-test.ts";

const MAIN = "23e0acd0123456789abcdef0123456789abcdef0";
const OK_SUITE = "group 1 of 4\n(pass) a\nTOTAL: 3001 pass, 12 skip, 0 fail\n";
const BAD_SUITE =
  "(fail) secrets > reads the store [3.1ms]\nTOTAL: 2999 pass, 12 skip, 2 fail\n";

type Script = Partial<{
  catchUp: LinuxResult;
  installed: LinuxResult;
  suite: LinuxResult;
}>;

function fake(per: Record<string, Script> = {}, platform = "darwin") {
  const lines: string[] = [];
  const commands: { c: string; command: string }[] = [];
  const logs: Record<string, string> = {};
  let results = "";
  const deps: LinuxTestDeps = {
    platform,
    out: (l) => lines.push(l),
    macMain: () => MAIN,
    ssh: async (c: Container, command: string) => {
      commands.push({ c: c.name, command });
      const s = per[c.name] ?? {};
      const arch = c.platform === "linux/amd64" ? "x86_64" : "aarch64";
      if (command === CATCH_UP)
        return (
          s.catchUp ?? { code: 0, out: "fleet-install: up to date", err: "" }
        );
      if (command === INSTALLED)
        return (
          s.installed ?? {
            code: 0,
            out: `arch=${arch}\nfleetctl=0.7.3 (23e0acd 2026-12-03)\ncommit=${MAIN}\n`,
            err: "",
          }
        );
      return s.suite ?? { code: 0, out: OK_SUITE, err: "" };
    },
    writeLog: (c, kind, text) => {
      logs[`${c.name}-${kind}`] = text;
      return join("/logs", `${c.name}-${kind}.log`);
    },
    writeResults: (text) => {
      results = text;
      return "/logs/results.txt";
    },
  };
  return { deps, lines, commands, logs, results: () => results };
}

describe("bun run linux:test", () => {
  test("reads --only and refuses anything else", () => {
    expect(parseTestArgs([])).toEqual({ only: [], desktops: true });
    expect(parseTestArgs(["--only", "arch", "--only", "rocky"])).toEqual({
      only: ["arch", "rocky"],
      desktops: true,
    });
    expect(parseTestArgs(["--no-desktops"])).toEqual({
      only: [],
      desktops: false,
    });
    expect(() => parseTestArgs(["--only", "alpine"])).toThrow(
      "--only takes one of ubuntu, debian, fedora, rocky, arch, ubuntu-x64",
    );
    expect(() => parseTestArgs(["--all"])).toThrow("unknown option --all");
  });

  test("refuses anywhere but the Mac", async () => {
    const f = fake({}, "win32");
    expect(await runLinuxTest({ only: [], desktops: true }, f.deps)).toBe(1);
    expect(f.lines.join("\n")).toContain("REFUSED");
    expect(f.commands).toEqual([]);
  });

  test("catches each container up, runs the suite on the installed commit and prints one table", async () => {
    const f = fake();
    expect(await runLinuxTest({ only: [], desktops: true }, f.deps)).toBe(0);
    for (const name of [
      "ubuntu",
      "debian",
      "fedora",
      "rocky",
      "arch",
      "ubuntu-x64",
    ]) {
      const mine = f.commands.filter((x) => x.c === name).map((x) => x.command);
      expect(mine[0]).toBe(CATCH_UP);
      expect(mine[1]).toBe(INSTALLED);
      expect(mine[2]).toContain(
        `git -C "$c" worktree add -q --detach "$d" ${MAIN}`,
      );
      expect(mine[2]).toContain("bun run test");
    }
    const out = f.lines.join("\n");
    expect(out).toMatch(
      /container\s+distribution\s+arch\s+fleetctl installed\s+tests\s+result/,
    );
    expect(out).toMatch(
      /fc-ubuntu-x64\s+Ubuntu LTS \(x86_64\)\s+x86_64\s+0\.7\.3 \(23e0acd 2026-12-03\)\s+3001 pass, 12 skip, 0 fail\s+PASS/,
    );
    expect(out).toContain("linux:test: PASS (all 6 distributions)");
    expect(f.results()).toContain("linux:test: PASS (all 6 distributions)");
  });

  test("names a failing distribution, its failing tests, and one it could not reach or install", async () => {
    const f = fake({
      fedora: { suite: { code: 1, out: BAD_SUITE, err: "" } },
      arch: { catchUp: { code: 255, out: "", err: "Connection refused" } },
      rocky: {
        catchUp: {
          code: 1,
          out: "fleet-install: FAILED (exit 1)\n  STOPPED at step 5 (Agent programs): Codex did not install.",
          err: "",
        },
      },
    });
    expect(await runLinuxTest({ only: [], desktops: true }, f.deps)).toBe(1);
    const out = f.lines.join("\n");
    expect(out).toMatch(/fc-fedora\s.*2999 pass, 12 skip, 2 fail\s+FAIL/);
    expect(out).toContain(
      "Failing tests in fc-fedora:\n- secrets > reads the store",
    );
    expect(out).toMatch(/fc-arch\s.*not reached over SSH.*FAIL/);
    expect(out).toMatch(
      /fc-rocky\s.*install failed \(STOPPED at step 5 \(Agent programs\): Codex did not install\.\).*FAIL/,
    );
    expect(out).toContain("linux:test: FAIL (3 of 6 distributions failed)");
    // No suite where the install did not finish.
    expect(
      f.commands.some(
        (x) => x.c === "rocky" && x.command.includes("bun run test"),
      ),
    ).toBe(false);
    expect(f.logs["rocky-install"]).toContain("Codex did not install");
  });

  test("a container still on an older commit fails without running the suite", async () => {
    const f = fake({
      debian: {
        installed: {
          code: 0,
          out: "arch=aarch64\nfleetctl=0.7.2 (e4362dd 2026-11-30)\ncommit=e4362dd000\n",
          err: "",
        },
      },
    });
    expect(
      await runLinuxTest({ only: ["debian"], desktops: true }, f.deps),
    ).toBe(1);
    expect(f.lines.join("\n")).toContain(
      "installed e4362dd, not the Mac's main 23e0acd",
    );
    expect(f.commands.map((x) => x.command)).toEqual([CATCH_UP, INSTALLED]);
  });

  test("starts Guacamole first and adds each desktop's line; a failing desktop fails the run", async () => {
    const f = fake();
    const order: string[] = [];
    f.deps.desktops = {
      start: async () => {
        order.push("start");
        return null;
      },
      check: async (chosen) => {
        order.push(`check ${chosen.length}`);
        return chosen.map((c) => ({
          c,
          problems:
            c.name === "arch"
              ? ["the window shows layout main, not FleetView (fleet-view)"]
              : [],
          notes: [],
        }));
      },
    };
    expect(await runLinuxTest({ only: [], desktops: true }, f.deps)).toBe(1);
    expect(order).toEqual(["start", "check 6"]);
    const out = f.lines.join("\n");
    expect(out).toContain(
      "Desktops (Guacamole at http://<the Mac>:8095/guacamole/):",
    );
    expect(out).toMatch(/fc-ubuntu\s+pass\s+desktop up/);
    expect(out).toMatch(/fc-arch\s+FAIL\s+the window shows layout main/);
    expect(out).toContain("linux:test: FAIL (1 of 6 desktops failed)");
  });

  test("a Guacamole that does not start fails every desktop; --no-desktops leaves them out", async () => {
    const f = fake();
    let checked = false;
    f.deps.desktops = {
      start: async () => "docker compose failed for Guacamole: boom",
      check: async () => {
        checked = true;
        return [];
      },
    };
    expect(
      await runLinuxTest({ only: ["debian"], desktops: true }, f.deps),
    ).toBe(1);
    expect(checked).toBe(false);
    expect(f.lines.join("\n")).toMatch(
      /fc-debian\s+FAIL\s+Guacamole did not start: docker compose failed/,
    );
    const g = fake();
    g.deps.desktops = f.deps.desktops;
    expect(
      await runLinuxTest({ only: ["debian"], desktops: false }, g.deps),
    ).toBe(0);
    expect(g.lines.join("\n")).not.toContain("Desktops");
    expect(g.lines.join("\n")).toContain(
      "linux:test: PASS (all 1 distributions)",
    );
  });

  test("is a package.json script", async () => {
    const pkg = (await Bun.file(
      resolve(import.meta.dir, "..", "package.json"),
    ).json()) as { scripts: Record<string, string> };
    expect(pkg.scripts["linux:test"]).toBe("bun scripts/linux-test.ts");
  });
});
