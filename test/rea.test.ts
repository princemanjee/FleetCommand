// REA ticket 01: REA comes with the install. A fake `rea`, `node` and `npm` on PATH stand in for
// the real ones; no test needs the real REA or the network.
import { afterAll, describe, expect, it } from "bun:test";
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctorCommand } from "../src/doctor.ts";
import { runInstallCommand } from "../src/install.ts";
import {
  installRea,
  makeReaHooks,
  makeRunner,
  nodeSupported,
  REA_VERSION,
  reaStatus,
} from "../src/rea.ts";

const win = process.platform === "win32";
const base = mkdtempSync(join(tmpdir(), "fleetctl-rea-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

interface Fake {
  node?: string; // version; absent = no node
  npm?: boolean; // default true
  rea?: string; // installed version; absent = no rea
  mcpOk?: boolean;
  npmFails?: boolean;
}

/** A folder of fake programs; returns an env whose PATH is that folder plus the system shell. */
function fakePath(f: Fake): { env: Record<string, string>; log: string } {
  const dir = join(base, `fake${n++}`);
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "calls.log");
  const prog = (name: string, lines: string[]): void => {
    if (win)
      writeFileSync(
        join(dir, `${name}.cmd`),
        `@echo off\r\n${lines.join("\r\n")}\r\n`,
      );
    else {
      writeFileSync(join(dir, name), `#!/bin/sh\n${lines.join("\n")}\n`);
      chmodSync(join(dir, name), 0o755);
    }
  };
  if (f.node !== undefined)
    prog("node", win ? [`echo v${f.node}`] : [`echo v${f.node}`]);
  if (f.npm !== false) {
    const fail = f.npmFails === true;
    prog(
      "npm",
      win
        ? [
            `if "%1"=="install" (`,
            `  echo npm %* >> "${log}"`,
            fail
              ? "  echo npm ERR! network down 1>&2"
              : "  echo added 1 package",
            `  exit /b ${fail ? 1 : 0}`,
            `)`,
            `echo 11.0.0`,
          ]
        : [
            `if [ "$1" = "install" ]; then`,
            `  echo "npm $*" >> "${log}"`,
            fail
              ? "  echo 'npm ERR! network down' >&2"
              : "  echo added 1 package",
            `  exit ${fail ? 1 : 0}`,
            `fi`,
            `echo 11.0.0`,
          ],
    );
  }
  if (f.rea !== undefined) {
    const mcp = f.mcpOk === false ? 1 : 0;
    prog(
      "rea",
      win
        ? [
            `if "%1"=="--version" (`,
            `  echo ${f.rea}`,
            `  exit /b 0`,
            `)`,
            `if "%1"=="mcp" exit /b ${mcp}`,
            `exit /b 0`,
          ]
        : [
            `if [ "$1" = "--version" ]; then echo ${f.rea}; exit 0; fi`,
            `if [ "$1" = "mcp" ]; then exit ${mcp}; fi`,
            `exit 0`,
          ],
    );
  }
  const root = process.env.SystemRoot ?? "C:\\Windows";
  const sys = win ? `${root}\\System32` : "/bin:/usr/bin";
  const env: Record<string, string> = {
    PATH: `${dir}${win ? ";" : ":"}${sys}`,
  };
  if (win) {
    env.SystemRoot = root;
    env.ComSpec = process.env.ComSpec ?? `${root}\\System32\\cmd.exe`;
  }
  return { env, log };
}

describe("nodeSupported", () => {
  it("follows REA's engines range", () => {
    for (const v of [
      "v22.19.0",
      "22.20.1",
      "v24.11.0",
      "24.12.0",
      "v26.0.0",
      "27.1.0",
    ])
      expect(nodeSupported(v)).toBe(true);
    for (const v of [
      "v22.18.9",
      "v23.5.0",
      "v24.10.9",
      "v25.6.0",
      "v20.0.0",
      "nonsense",
    ])
      expect(nodeSupported(v)).toBe(false);
  });
});

describe("REA status and install through fake programs on PATH", () => {
  it("reports installed, pinned and that the MCP server answers", () => {
    const { env } = fakePath({ node: "24.11.0", rea: REA_VERSION });
    const s = reaStatus(makeRunner(env));
    expect(s).toMatchObject({
      pinned: REA_VERSION,
      installed: REA_VERSION,
      mcp: "answers",
      problems: [],
    });
  });

  it("says the MCP server does not answer, and names a version that is not the pin", () => {
    const { env } = fakePath({ node: "24.11.0", rea: "6.0.0", mcpOk: false });
    const s = reaStatus(makeRunner(env));
    expect(s.mcp).toBe("does not answer");
    expect(s.problems.join("\n")).toContain(`pins ${REA_VERSION}`);
    expect(s.problems.join("\n")).toContain("does not answer");
  });

  it("names a missing REA, a missing Node and a missing npm", () => {
    const { env } = fakePath({ npm: false });
    const s = reaStatus(makeRunner(env));
    expect(s.installed).toBeNull();
    expect(s.mcp).toBe("not installed");
    const text = s.problems.join("\n");
    expect(text).toContain("Node.js is missing");
    expect(text).toContain("npm is missing");
    expect(text).toContain("REA is not installed");
  });

  it("install runs npm install -g at the pinned version", () => {
    const { env, log } = fakePath({ node: "24.11.0" });
    const r = installRea(makeRunner(env));
    expect(r.state).toBe("installed");
    expect(readFileSync(log, "utf8")).toContain(
      `install -g rea-agents@${REA_VERSION}`,
    );
  });

  it("install says in plain words when the version moves", () => {
    const { env } = fakePath({ node: "24.11.0", rea: "6.0.0" });
    const r = installRea(makeRunner(env));
    expect(r.state).toBe("moved");
    expect(r.lines.join(" ")).toContain(`moved from 6.0.0 to ${REA_VERSION}`);
  });

  it("install does nothing when the pinned version is already there", () => {
    const { env, log } = fakePath({ node: "24.11.0", rea: REA_VERSION });
    expect(installRea(makeRunner(env)).state).toBe("current");
    expect(() => readFileSync(log, "utf8")).toThrow();
  });

  it("install names an unsupported Node and does not throw", () => {
    const { env } = fakePath({ node: "25.6.0" });
    const r = installRea(makeRunner(env));
    expect(r.state).toBe("failed");
    expect(r.lines.join(" ")).toContain("25.6.0");
    expect(r.lines.join(" ")).toContain("rest of the install is done");
  });

  it("install reports a failed npm install as a line, not an error", () => {
    const { env } = fakePath({ node: "24.11.0", npmFails: true });
    const r = installRea(makeRunner(env));
    expect(r.state).toBe("failed");
    expect(r.lines.join(" ")).toContain("could not install");
  });
});

describe("fleetctl doctor REA section", () => {
  const run = (args: string[], env: Record<string, string>) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = runDoctorCommand(args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      home: base,
      rea: makeRunner(env),
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  it("prints no REA lines by default", () => {
    const { env } = fakePath({ node: "24.11.0", rea: REA_VERSION });
    const r = run([base], env);
    // Without the temp folder's path: its random name can hold the letters.
    expect(r.out.replaceAll(base, "")).not.toContain("REA");
  });

  it("shows pinned and installed versions and that the MCP server answers with --rea", () => {
    const { env } = fakePath({ node: "24.11.0", rea: REA_VERSION });
    const r = run([base, "--rea"], env);
    expect(r.out).toContain(
      `REA: pinned ${REA_VERSION}, installed ${REA_VERSION}`,
    );
    expect(r.out).toContain("REA MCP server: answers");
  });

  it("--json carries the same data", () => {
    const { env } = fakePath({ node: "24.11.0", rea: REA_VERSION });
    const j = JSON.parse(run([base, "--json"], env).out);
    expect(j.rea).toMatchObject({
      pinned: REA_VERSION,
      installed: REA_VERSION,
      mcp: "answers",
    });
  });

  it("names a missing Node in text and json", () => {
    const { env } = fakePath({});
    expect(run([base, "--rea"], env).out).toContain("Node.js is missing");
    const j = JSON.parse(run([base, "--json"], env).out);
    expect(j.rea.installed).toBeNull();
    expect(j.rea.problems.join(" ")).toContain("Node.js is missing");
  });
});

describe("fleetctl doctor shows REA when the plan holds an Assimilation", () => {
  const git = (cwd: string, ...args: string[]): void => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const repo = (): string => {
    const dir = join(base, `repo${n++}`);
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "t");
    writeFileSync(join(dir, "README.md"), "x\n");
    git(dir, "add", "README.md");
    git(dir, "commit", "-q", "-m", "init");
    return dir;
  };
  const run = (args: string[], env: Record<string, string>) => {
    const out: string[] = [];
    runDoctorCommand(args, {
      out: (l) => out.push(l),
      err: () => {},
      home: base,
      rea: makeRunner(env),
    });
    return out.join("\n");
  };

  it("prints the REA lines without --rea once an Assimilation is in the plan", () => {
    const { env } = fakePath({ node: "24.11.0", rea: REA_VERSION });
    const dir = repo();
    expect(run([dir], env)).not.toContain("REA:");
    mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
    writeFileSync(
      join(dir, ".fleet", "ledger", "assimilations.json"),
      JSON.stringify({ assimilations: [{ id: "a1", title: "t" }] }),
    );
    expect(run([dir], env)).toContain(
      `REA: pinned ${REA_VERSION}, installed ${REA_VERSION}`,
    );
  });
});

describe("fleetctl install runs the REA step and never fails because of it", () => {
  const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
  const install = (env: Record<string, string>) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = runInstallCommand(["ui", "--ui-dir", repo], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      herdrHome: join(base, `home${n++}`),
      env,
      herdrApp: () => "fake-herdr-app",
      check: () => ({ code: 0, lines: [] }),
      rea: makeReaHooks(makeRunner(env)),
    });
    return { code, out: out.join(" | "), err: err.join(" | ") };
  };

  it("installs the pinned version and says so", () => {
    const { env, log } = fakePath({ node: "24.11.0" });
    const r = install(env);
    expect(r.out).toContain(`REA: installed ${REA_VERSION}`);
    expect(readFileSync(log, "utf8")).toContain(`rea-agents@${REA_VERSION}`);
  });

  it("a missing Node is named and the install still finishes with the same exit code", () => {
    const withRea = install(fakePath({ node: "24.11.0" }).env);
    const noNode = install(fakePath({}).env);
    expect(noNode.out).toContain("Node.js is missing");
    expect(noNode.code).toBe(withRea.code);
    expect(noNode.out).toContain("mod fleet-view");
  });
});
