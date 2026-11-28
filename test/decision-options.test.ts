import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  normalizeOptions,
  optionsFromFlags,
  optionsProblem,
} from "../src/decision-options.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-dopt-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");
const repo = join(base, "repo");
mkdirSync(repo);
spawnSync("git", ["init", "-q"], { cwd: repo });
commission(repo, { fleetHome });
const T = "P1.SS1.SH1.T1";
const root = ["--root", repo];

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const item = (
  id: string,
  level: string,
  parent: string | null,
  extra = {},
) => ({
  id,
  level,
  parent,
  title: id,
  status: "doing",
  desc: "",
  ...extra,
});

const opt = (text: string, reason = "why", recommended = false) => ({
  text,
  reason,
  recommended,
});

describe("decision options: the shape", () => {
  test("text-only options still read, the first recommended", () => {
    expect(normalizeOptions(["a", "b"])).toEqual([
      { text: "a", recommended: true, reason: "" },
      { text: "b", recommended: false, reason: "" },
    ]);
  });
  test("refusals are plain", () => {
    expect(optionsProblem([opt("a", "x", true)])).toContain("2 to 4");
    expect(
      optionsProblem(["a", "b", "c", "d", "e"].map((t) => opt(t, "x", true))),
    ).toContain("2 to 4");
    expect(optionsProblem([opt("a", "", true), opt("b")])).toContain(
      "no reason",
    );
    expect(optionsProblem([opt("a"), opt("b")])).toContain("recommended");
    expect(optionsProblem([opt("a", "x", true), opt("b")])).toBeUndefined();
  });
  test("flags pair each option with a reason", () => {
    expect(() => optionsFromFlags(["a", "b"], ["x"], ["1"])).toThrow(
      /option 2 \("b"\) has no reason/,
    );
    expect(() => optionsFromFlags(["a", "b"], ["x", "y"], [])).toThrow(
      /recommended/,
    );
    expect(optionsFromFlags(["a", "b"], ["x", "y"], ["b", "1"])).toEqual([
      { text: "a", recommended: true, reason: "x" },
      { text: "b", recommended: true, reason: "y" },
    ]);
  });
});

describe("hold and answer with options", () => {
  test("hold records options and multi; answer records chosen and own words", async () => {
    const plan = {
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
        item("P1", "epic", null),
        item("P1.SS1", "feature", "P1"),
        item("P1.SS1.SH1", "sprint", "P1.SS1"),
        item(T, "task", "P1.SS1.SH1", {
          ref: 1,
          after: [],
          priority: "normal",
        }),
      ],
    };
    mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
    await Bun.write(planPath(repo), `${JSON.stringify(plan)}\n`);
    process.env.FLEET_HOME = fleetHome;
    registerSpacedock({ fleetHome, spacedock: { name: "repo", path: repo } });

    // One option is allowed since P9.SS1.SH2.T14: the hold then gets suggested options
    // (test/decision-suggest.test.ts), so only the reasons and recommendations are refused here.
    const noReason = await run(
      ...["hold", T, ...root, "--prompt", "q"],
      ...["--option", "a", "--option", "b", "--reason", "x"],
      ...["--recommend", "1"],
    );
    expect(noReason.code).toBe(1);
    expect(noReason.err).toContain("has no reason");
    const none = await run(
      ...["hold", T, ...root, "--prompt", "q"],
      ...["--option", "a", "--option", "b", "--reason", "x", "--reason", "y"],
    );
    expect(none.code).toBe(1);
    expect(none.err).toContain("recommended");

    const ok = await run(
      ...["hold", T, ...root, "--prompt", "Which?"],
      ...["--option", "a", "--reason", "simple"],
      ...["--option", "b", "--reason", "fast"],
      ...["--option", "c", "--reason", "odd"],
      ...["--recommend", "1", "--recommend", "2", "--multi"],
    );
    expect(ok.code).toBe(0);
    const id = `${T}.D1`;
    const held = readPlan(repo, {})?.items.find((i) => i.id === id)?.hold;
    expect(held?.multi).toBe(true);
    expect(held?.options).toEqual([
      { text: "a", recommended: true, reason: "simple" },
      { text: "b", recommended: true, reason: "fast" },
      { text: "c", recommended: false, reason: "odd" },
    ]);
    const b = JSON.parse((await run("bearings", "--json")).out);
    expect(b.decisions[0].holds[0]).toMatchObject({
      options: ["a", "b", "c"],
      multi: true,
      choices: held?.options,
    });

    // an unknown choice is refused
    expect(
      (await run("answer", id, ...root, "--option", "a", "--option", "zzz"))
        .code,
    ).toBe(1);
    const done = await run(
      ...["answer", id, ...root, "--option", "1", "--option", "c"],
      ...["--words", "and keep it small"],
    );
    expect(done.code).toBe(0);
    const ans = readPlan(repo, {})?.items.find((i) => i.id === id)?.hold
      ?.answer;
    expect(ans).toMatchObject({
      chosen: ["a", "c"],
      own: "and keep it small",
    });
  });

  test("a single-select decision refuses two choices; an old string-option decision answers", async () => {
    const plan = JSON.parse(await Bun.file(planPath(repo)).text()) as Plan;
    const base = {
      level: "task" as const,
      parent: "P1.SS1.SH1",
      status: "blocked" as const,
      desc: "",
      after: [],
      priority: "high" as const,
    };
    plan.items.push({
      ...base,
      id: `${T}.D2`,
      title: "old",
      ref: 9,
      hold: {
        origin: T,
        prompt: "old?",
        options: ["x", "y"] as never,
        reasons: "r",
        state: "open",
      },
    });
    plan.items.push({
      ...base,
      id: `${T}.D3`,
      title: "single",
      ref: 10,
      hold: {
        origin: T,
        prompt: "one?",
        options: [opt("p", "r", true), opt("q", "r")],
        reasons: "r",
        state: "open",
      },
    });
    await Bun.write(planPath(repo), `${JSON.stringify(plan)}\n`);
    const two = await run(
      "answer",
      `${T}.D3`,
      ...root,
      "--option",
      "p",
      "--option",
      "q",
    );
    expect(two.code).toBe(1);
    expect(two.err).toContain("one option");
    const old = await run("answer", `${T}.D2`, ...root, "--option", "2");
    expect(old.code).toBe(0);
    const b = JSON.parse((await run("bearings", "--json")).out);
    const h = b.decisions[0].holds.find(
      (x: { id: string }) => x.id === `${T}.D3`,
    );
    expect(h.multi).toBe(false);
  });
});

describe("report needs-decision with options", () => {
  test("with fewer than 2 options warns and adds the fixed fallback; 2 to 4 options each need a reason", async () => {
    const cwd = process.cwd();
    process.chdir(repo);
    try {
      const none = await run(
        "report",
        "needs-decision",
        "Shall I merge it?",
        "--key",
        "none",
      );
      expect(none.code).toBe(0);
      expect(none.err).toContain("warning: 0 --option given");
      let rec0 = readFileLedger();
      expect(rec0).toContain('"text":"Yes, go ahead"');
      expect(rec0).toContain('"text":"Not now"');
      const one = await run(
        ...[
          "report",
          "needs-decision",
          "A or B?",
          "--key",
          "one",
          "--option",
          "a",
        ],
        ...["--reason", "x", "--recommend", "1"],
      );
      expect(one.code).toBe(0);
      expect(one.err).toContain("warning: 1 --option given");
      rec0 = readFileLedger();
      expect(rec0).toContain('{"text":"a","recommended":true,"reason":"x"}');
      expect(rec0).toContain('{"text":"No","recommended":false');
      const noReason = await run(
        ...[
          "report",
          "needs-decision",
          "A or B?",
          "--option",
          "a",
          "--option",
          "b",
        ],
        ...["--reason", "x", "--recommend", "1"],
      );
      expect(noReason.code).toBe(1);
      expect(noReason.err).toContain("has no reason");
      const ok = await run(
        ...["report", "needs-decision", "A or B?", "--key", "ab", "--multi"],
        ...["--option", "a", "--reason", "x", "--option", "b", "--reason", "y"],
        ...["--recommend", "2"],
      );
      expect(ok.code).toBe(0);
      const rec = readFileLedger();
      expect(rec).toContain('"multi":true');
      expect(rec).toContain('"recommended":true');
    } finally {
      process.chdir(cwd);
    }
  });
});

function readFileLedger(): string {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".jsonl") || e.name.endsWith(".json"))
        out.push(readFileSync(p, "utf8"));
    }
  };
  walk(join(repo, ".fleet"));
  return out.join("\n");
}
