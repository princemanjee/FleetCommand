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
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { gateStatus } from "../src/gate.ts";
import { type Plan } from "../src/plan-store.ts";

setDefaultTimeout(120_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-gate-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A fake no-mistakes: prints a version, and for `axi run` records stdin and exits as told. */
function fakeTool(dir: string, runExit = 0): string {
  mkdirSync(dir, { recursive: true });
  const js = join(dir, "nm.js");
  writeFileSync(
    js,
    `const fs = require("node:fs");\n` +
      `const a = process.argv.slice(2);\n` +
      `if (a[0] === "--version") { console.log("no-mistakes version v9.8.7 (abc) 2026-01-01"); process.exit(0); }\n` +
      `fs.writeFileSync(${JSON.stringify(join(dir, "stdin.txt"))}, fs.readFileSync(0, "utf8"));\n` +
      `fs.writeFileSync(${JSON.stringify(join(dir, "args.txt"))}, JSON.stringify(a) + "|" + process.cwd());\n` +
      `console.log("validation finished");\nprocess.exit(${runExit});\n`,
  );
  const exe = JSON.stringify(process.execPath);
  if (process.platform === "win32") {
    const p = join(dir, "no-mistakes.cmd");
    writeFileSync(p, `@echo off\r\n${exe} "${js}" %*\r\n`);
    return p;
  }
  const p = join(dir, "no-mistakes");
  writeFileSync(p, `#!/bin/sh\nexec ${exe} "${js}" "$@"\n`);
  chmodSync(p, 0o755);
  return p;
}

async function runMain(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function withTool<T>(value: string, fn: () => Promise<T>): Promise<T> {
  const before = process.env.FLEETCTL_NO_MISTAKES;
  process.env.FLEETCTL_NO_MISTAKES = value;
  return fn().finally(() => {
    if (before === undefined) delete process.env.FLEETCTL_NO_MISTAKES;
    else process.env.FLEETCTL_NO_MISTAKES = before;
  });
}

describe("gate status", () => {
  test("reports a missing tool as unavailable", async () => {
    const r = await withTool(join(base, "nowhere", "no-mistakes"), () =>
      runMain(["gate", "status", "--json"]),
    );
    expect(r.code).toBe(0);
    const s = JSON.parse(r.out);
    expect(s.available).toBe(false);
    expect(s.reason).toContain("not installed");
  });

  test("reports an installed tool with its path and version", async () => {
    const tool = fakeTool(join(base, "tool1"));
    const r = await withTool(tool, () => runMain(["gate", "status", "--json"]));
    const s = JSON.parse(r.out);
    expect(s.available).toBe(true);
    expect(s.version).toBe("9.8.7");
    expect(s.path).toBe(tool);
  });

  test("finds the tool on a PATH given as a parameter", () => {
    const tool = fakeTool(join(base, "tool2"));
    const dir = join(base, "tool2");
    expect(gateStatus({ pathEnv: dir }).version).toBe("9.8.7");
    expect(gateStatus({ pathEnv: join(base, "empty") }).available).toBe(false);
    expect(tool.length).toBeGreaterThan(0);
  });
});

describe("gate run", () => {
  function scratch(name: string) {
    const work = join(base, name);
    mkdirSync(work, { recursive: true });
    git(work, "init", "-b", "main");
    git(work, "config", "user.email", "t@example.invalid");
    git(work, "config", "user.name", "t");
    writeFileSync(join(work, "a.txt"), "a\n");
    git(work, "add", "a.txt");
    git(work, "commit", "-m", "first");
    commission(work);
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
          title: "S",
          status: "doing",
          desc: "",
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
      `${JSON.stringify(plan, null, 1)}\n`,
    );
    return work;
  }

  test("runs in the berth and writes the outcome to the ledger", async () => {
    const work = scratch("run-ok");
    const { berth } = getBerth(work, "P1.SS1.SH1.T1");
    const dir = join(base, "tool3");
    const tool = fakeTool(dir);
    const r = await withTool(tool, () =>
      runMain(["gate", "run", "P1.SS1.SH1.T1", "--root", work, "--json"]),
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).status).toBe("passed");
    expect(readFileSync(join(dir, "stdin.txt"), "utf8")).toContain(
      "Do the thing",
    );
    const ran = readFileSync(join(dir, "args.txt"), "utf8");
    expect(ran).toContain('["axi","run","--intent","-"]');
    expect(realpathSync(ran.split("|")[1] as string)).toBe(
      realpathSync(berth.path),
    );
    const lines = readFileSync(
      join(work, ".fleet", "ledger", "events.jsonl"),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const rec = lines.find((l) => l.kind === "gate.run");
    expect(rec.data.status).toBe("passed");
    expect(rec.data.version).toBe("9.8.7");
    expect(rec.data.branch).toBe("fleet/cmd/P1.SS1.SH1.T1");
  });

  test("records a failed run and exits non-zero", async () => {
    const work = scratch("run-fail");
    getBerth(work, "P1.SS1.SH1.T1");
    const tool = fakeTool(join(base, "tool4"), 3);
    const r = await withTool(tool, () =>
      runMain(["gate", "run", "P1.SS1.SH1.T1", "--root", work]),
    );
    expect(r.code).toBe(1);
    const ledger = readFileSync(
      join(work, ".fleet", "ledger", "events.jsonl"),
      "utf8",
    );
    expect(ledger).toContain('"status":"failed"');
  });

  test("refuses when the tool is not installed", async () => {
    const work = scratch("run-none");
    getBerth(work, "P1.SS1.SH1.T1");
    const r = await withTool(join(base, "nowhere", "no-mistakes"), () =>
      runMain(["gate", "run", "P1.SS1.SH1.T1", "--root", work]),
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("not installed");
  });
});
