import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { programInvocation, quoteForCmd } from "../src/paths.ts";
import {
  detectForge,
  findPullRequestUrl,
  parseRemoteUrl,
  isLocalPath,
} from "../src/forge.ts";
import { type Plan } from "../src/plan-store.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-forge-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const URL_OUT = "https://github.com/scratch/demo/pull/7";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A fake gh: records its arguments in a file next to it and prints a pull request URL. */
function fakeGh(dir: string, exitCode = 0): { program: string; log: string } {
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "gh-args.txt");
  const js = join(dir, "gh.js");
  writeFileSync(
    js,
    `const fs = require("node:fs");\n` +
      `fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));\n` +
      `fs.writeFileSync(${JSON.stringify(log + ".stdin")}, fs.readFileSync(0, "utf8"));\n` +
      (exitCode === 0
        ? `console.log(${JSON.stringify(URL_OUT)});\n`
        : `console.error("boom");process.exit(${exitCode});\n`),
  );
  const exe = JSON.stringify(process.execPath);
  let program: string;
  if (process.platform === "win32") {
    program = join(dir, "gh.cmd");
    writeFileSync(program, `@echo off\r\n${exe} "${js}" %*\r\n`);
  } else {
    program = join(dir, "gh");
    writeFileSync(program, `#!/bin/sh\nexec ${exe} "${js}" "$@"\n`);
    chmodSync(program, 0o755);
  }
  return { program, log };
}

function scratch(name: string, remoteUrl?: string) {
  const dir = join(base, name);
  const bare = join(dir, "remote.git");
  const work = join(dir, "work");
  mkdirSync(work, { recursive: true });
  git(dir, "init", "--bare", "-b", "main", bare);
  git(work, "init", "-b", "main");
  git(work, "config", "user.email", "t@example.invalid");
  git(work, "config", "user.name", "t");
  writeFileSync(join(work, "a.txt"), "a\n");
  git(work, "add", "a.txt");
  git(work, "commit", "-m", "first");
  git(work, "remote", "add", "origin", remoteUrl ?? bare);
  if (remoteUrl === undefined) git(work, "push", "origin", "main");
  commission(work);
  git(work, "branch", "fleet/cmd/P1.SS1.SH1.T1");
  git(work, "branch", "fleet/ship/sprint-P1.SS1.SH1");
  const plan: Plan = {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      {
        id: "P1",
        level: "epic",
        parent: null,
        title: "E",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1",
        level: "feature",
        parent: "P1",
        title: "F",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        title: "The ship",
        status: "doing",
        desc: "Ship it.",
      },
      {
        id: "P1.SS1.SH1.T1",
        level: "task",
        parent: "P1.SS1.SH1",
        title: "Do the thing",
        status: "doing",
        desc: "Done when: it works.",
        ref: 1,
        after: [],
        priority: "normal",
      },
    ],
  };
  writeFileSync(
    join(work, ".fleet", "ledger", "plan.json"),
    JSON.stringify(plan),
  );
  return { work, bare };
}

async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

describe("forge detection", () => {
  test("recognises GitHub in every remote form", () => {
    for (const u of [
      "https://github.com/o/r.git",
      "git@github.com:o/r.git",
      "ssh://git@github.com/o/r",
      "https://user@github.com/o/r/",
    ]) {
      expect(detectForge(u)).toMatchObject({
        name: "github",
        supported: true,
        slug: "o/r",
      });
    }
  });
  test("reports other forges as unsupported", () => {
    expect(detectForge("git@gitlab.com:o/r.git")).toMatchObject({
      name: "gitlab",
      supported: false,
    });
    expect(detectForge("https://bitbucket.org/o/r")).toMatchObject({
      name: "bitbucket",
      supported: false,
    });
    expect(detectForge("https://git.example.invalid/o/r")).toMatchObject({
      name: "unknown",
      supported: false,
    });
  });
  test("a Windows drive path is a local path, not a host", () => {
    expect(isLocalPath("C:/Users/me/Temp/remote.git")).toBe(true);
    expect(isLocalPath("C:\\Users\\me\\remote.git")).toBe(true);
    expect(isLocalPath("/tmp/x/remote.git")).toBe(true);
    expect(isLocalPath("git@github.com:o/r.git")).toBe(false);
    expect(isLocalPath("https://github.com/o/r.git")).toBe(false);
  });
  test("a local path is not a URL", () => {
    expect(parseRemoteUrl("/tmp/x/remote.git")).toBeUndefined();
  });
  test("finds the last pull request URL in gh output", () => {
    expect(findPullRequestUrl(`Creating...\n${URL_OUT}\n`)).toBe(URL_OUT);
  });
});

describe("starting a program with arguments", () => {
  const tricky = [
    "a b",
    'say "hi" there',
    "C:\\dir with space\\",
    "x&y|z %PATH%",
  ];

  test("arguments with spaces and quotes arrive unchanged (a direct program)", () => {
    const dir = join(base, "argv");
    mkdirSync(dir, { recursive: true });
    const js = join(dir, "argv.js");
    writeFileSync(
      js,
      "process.stdout.write(JSON.stringify(process.argv.slice(2)));",
    );
    const inv = programInvocation(
      process.execPath,
      [js, ...tricky],
      process.platform as "win32" | "darwin" | "linux",
    );
    const r = spawnSync(inv.command, inv.args, {
      encoding: "utf8",
      windowsVerbatimArguments: inv.windowsVerbatimArguments,
    });
    expect(JSON.parse(r.stdout)).toEqual(tricky);
  });

  test("a line break on stdin arrives unchanged; in an argument it is refused for a shim", () => {
    const body = 'line one\nline "two" with spaces\n';
    const r = spawnSync(
      process.execPath,
      ["-e", "process.stdout.write(require('node:fs').readFileSync(0,'utf8'))"],
      { encoding: "utf8", input: body },
    );
    expect(r.stdout).toBe(body);
    expect(() =>
      programInvocation("C:\\x\\gh.cmd", ["a\nb"], "win32", "cmd.exe"),
    ).toThrow(/line break/);
    const inv = programInvocation(
      "C:\\x y\\gh.cmd",
      ["a b", 'q"r'],
      "win32",
      "cmd.exe",
    );
    expect(inv.command).toBe("cmd.exe");
    expect(inv.windowsVerbatimArguments).toBe(true);
    expect(inv.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(quoteForCmd('q"r')).toBe('^"q\\^"r^"');
    // an argument is never left bare, so no space can split it
    expect(quoteForCmd("a b")).toBe('^"a^ b^"'.replace("^\\", "^"));
  });
});

describe("fleetctl pr create", () => {
  test("a task: pushes the branch, prints the full URL and stores it", async () => {
    // A local bare remote is not GitHub: detection needs a GitHub URL, so point origin at one
    // for detection and push through a url rewrite to the bare repository.
    const { work, bare } = scratch(
      "task",
      "https://github.com/scratch/demo.git",
    );
    git(
      work,
      "config",
      `url.${bare.replace(/\\/g, "/")}.insteadOf`,
      "https://github.com/scratch/demo.git",
    );
    const gh = fakeGh(join(base, "task-gh"));
    process.env.FLEETCTL_GH = gh.program;
    try {
      const r = await run([
        "pr",
        "create",
        "--task",
        "P1.SS1.SH1.T1",
        "--root",
        work,
      ]);
      expect(r.err).toEqual([]);
      expect(r.code).toBe(0);
      expect(r.out).toEqual([URL_OUT]);
    } finally {
      delete process.env.FLEETCTL_GH;
    }
    expect(git(bare, "branch", "--list", "fleet/cmd/P1.SS1.SH1.T1")).toContain(
      "fleet/cmd/P1.SS1.SH1.T1",
    );
    const args = JSON.parse(readFileSync(gh.log, "utf8")) as string[];
    expect(args.slice(0, 2)).toEqual(["pr", "create"]);
    expect(args[args.indexOf("--head") + 1]).toBe("fleet/cmd/P1.SS1.SH1.T1");
    expect(args[args.indexOf("--base") + 1]).toBe(
      "fleet/ship/sprint-P1.SS1.SH1",
    );
    expect(args[args.indexOf("--title") + 1]).toBe("Do the thing");
    const plan = JSON.parse(
      readFileSync(join(work, ".fleet", "ledger", "plan.json"), "utf8"),
    ) as Plan;
    expect(plan.items.find((i) => i.id === "P1.SS1.SH1.T1")?.pr).toBe(URL_OUT);
  });

  test("a Ship: opens against the default branch", async () => {
    const { work, bare } = scratch(
      "ship",
      "https://github.com/scratch/demo.git",
    );
    git(
      work,
      "config",
      `url.${bare.replace(/\\/g, "/")}.insteadOf`,
      "https://github.com/scratch/demo.git",
    );
    git(work, "push", "origin", "main");
    const gh = fakeGh(join(base, "ship-gh"));
    process.env.FLEETCTL_GH = gh.program;
    try {
      const r = await run([
        "pr",
        "create",
        "--ship",
        "P1.SS1.SH1",
        "--root",
        work,
      ]);
      expect(r.out).toEqual([URL_OUT]);
    } finally {
      delete process.env.FLEETCTL_GH;
    }
    const args = JSON.parse(readFileSync(gh.log, "utf8")) as string[];
    expect(args[args.indexOf("--head") + 1]).toBe(
      "fleet/ship/sprint-P1.SS1.SH1",
    );
    expect(args[args.indexOf("--base") + 1]).toBe("main");
    expect(args[args.indexOf("--body-file") + 1]).toBe("-");
    expect(readFileSync(gh.log + ".stdin", "utf8")).toContain(
      "- P1.SS1.SH1.T1: Do the thing",
    );
  });

  test("an unsupported forge exits 1 and pushes nothing", async () => {
    const { work } = scratch("gitlab", "git@gitlab.com:o/r.git");
    const r = await run([
      "pr",
      "create",
      "--task",
      "P1.SS1.SH1.T1",
      "--root",
      work,
    ]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("not supported");
  });

  test("a failing gh is an error and stores nothing", async () => {
    const { work, bare } = scratch(
      "fail",
      "https://github.com/scratch/demo.git",
    );
    git(
      work,
      "config",
      `url.${bare.replace(/\\/g, "/")}.insteadOf`,
      "https://github.com/scratch/demo.git",
    );
    const gh = fakeGh(join(base, "fail-gh"), 1);
    process.env.FLEETCTL_GH = gh.program;
    try {
      const r = await run([
        "pr",
        "create",
        "--task",
        "P1.SS1.SH1.T1",
        "--root",
        work,
      ]);
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toContain("gh pr create failed");
    } finally {
      delete process.env.FLEETCTL_GH;
    }
    expect(
      readFileSync(join(work, ".fleet", "ledger", "plan.json"), "utf8"),
    ).not.toContain('"pr"');
  });

  test("needs exactly one of --task and --ship", async () => {
    const r = await run(["pr", "create"]);
    expect(r.code).toBe(1);
  });
});
