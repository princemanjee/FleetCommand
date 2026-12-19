// Task P24.SS2.SH1.T4: the fleet numbers hold counts only (owner decision D13).
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  assertCountsOnly,
  countFleet,
  countMachines,
  FIELDS,
  NUMBERS_FILE,
  renderNumbers,
  writeNumbers,
} from "../scripts/fleet-numbers.ts";
import { scratchDir } from "../src/scratch.ts";

const repo = resolve(import.meta.dir, "..");

const items = [
  { level: "task", status: "done", cost: 12.5 },
  { level: "task", status: "done" },
  { level: "task", status: "backlog" },
  { level: "item", status: "done" },
  { level: "epic", status: "done" },
];
const records = [
  { kind: "ship.merge", data: { cost_usd: 3, machine: "secret-box" } },
  { kind: "ship.dispatch", data: { tokens: 99999 } },
  { kind: "ship.dispatch" },
  { kind: "usage.tokens", data: { total: 5 } },
  { kind: "ship.report" },
];
const members = [
  {
    name: "secret-box",
    removed: false,
    reach: { a: { target: "me@10.0.0.2" } },
  },
  {
    name: "secret-box",
    removed: false,
    reach: { b: { target: "me@10.0.0.2" } },
  },
  { name: "old", removed: true, reach: {} },
  {
    name: "fc-ubuntu",
    removed: false,
    reach: { a: { target: "ssh://fleet@127.0.0.1:2221" } },
  },
  {
    name: "other-box",
    removed: false,
    reach: { a: { target: "sh via.sh other-box" } },
  },
];

describe("fleet numbers", () => {
  test("counts Tasks done, merges, agents run and machines", () => {
    expect(countFleet(items, records, members)).toEqual({
      tasks_done: 2,
      merges: 1,
      agents_run: 2,
      machines: 2,
    });
  });

  test("machines: removed members, containers and repeats do not count", () => {
    expect(countMachines(members)).toBe(2);
  });

  test("the file holds only the four counts: no money, no token spend, no machine name", () => {
    const text = renderNumbers(countFleet(items, records, members));
    assertCountsOnly(text);
    const body = text.replace(/^#.*$/gm, "");
    const keys = body
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => l.split(":")[0]);
    expect(keys).toEqual([...FIELDS]);
    for (const banned of [
      /cost|usd|\$|price|spend|money/i,
      /token/i,
      /secret-box|other-box|fc-ubuntu|macstudio|prince-desktop|rog/i,
      /12\.5|99999/,
    ])
      expect(body).not.toMatch(banned);
  });

  test("refuses a money field, a token field, a machine name or a non-count value", () => {
    const ok = renderNumbers({
      tasks_done: 1,
      merges: 2,
      agents_run: 3,
      machines: 4,
    });
    expect(() => assertCountsOnly(`${ok}cost_usd: 4\n`)).toThrow(
      "not an allowed field",
    );
    expect(() => assertCountsOnly(`${ok}token_spend: 4\n`)).toThrow(
      "not an allowed field",
    );
    expect(() => assertCountsOnly(`${ok}machine_names: x\n`)).toThrow(
      "not a plain count line",
    );
    expect(() =>
      assertCountsOnly(ok.replace("merges: 2", "merges: 2.5")),
    ).toThrow();
    expect(() => assertCountsOnly("tasks_done: 1\n")).toThrow("is missing");
  });

  test("writeNumbers puts the file in the given copy", () => {
    const dir = scratchDir("fleet-numbers");
    try {
      const src = {
        plan: join(dir, "plan.json"),
        ledger: join(dir, "events.jsonl"),
        members: join(dir, "members.json"),
      };
      writeFileSync(src.plan, JSON.stringify({ items }));
      writeFileSync(
        src.ledger,
        `${records.map((r) => JSON.stringify(r)).join("\n")}\nnot json\n`,
      );
      writeFileSync(src.members, JSON.stringify({ members }));
      const copy = join(dir, "copy");
      mkdirSync(copy);
      const file = writeNumbers(copy, src);
      expect(file).toBe(join(copy, NUMBERS_FILE));
      expect(readFileSync(file, "utf8")).toContain("tasks_done: 2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a missing plan is an error, not a made-up number", () => {
    const dir = scratchDir("fleet-numbers-missing");
    try {
      expect(() =>
        writeNumbers(dir, {
          plan: join(dir, "x"),
          ledger: join(dir, "y"),
          members: join(dir, "z"),
        }),
      ).toThrow("the plan is not at");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the file is git-ignored, so a publish can never commit it", () => {
    const r = spawnSync("git", ["check-ignore", "-q", NUMBERS_FILE], {
      cwd: repo,
    });
    expect(r.status).toBe(0);
  });

  test("pages:publish writes it into the build copy before the Jekyll build", () => {
    const src = readFileSync(join(repo, "scripts", "pages-publish.ts"), "utf8");
    const write = src.indexOf("writeNumbers(dirs.src");
    expect(write).toBeGreaterThan(0);
    expect(write).toBeLessThan(src.indexOf('spawnSync("docker"'));
  });
});
