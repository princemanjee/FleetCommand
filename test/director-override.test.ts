// Task P27.SS2.SH1.T2: timed overrides of a cap or a machine limit, which end by themselves.
// The same command on macOS and Windows: bun test test/director-override.test.ts
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  makeStandinFleet,
  type StandinFleet,
} from "../scripts/director-standin.ts";
import { CharterError, parseCharter } from "../src/charter.ts";
import { runDirectorCommand } from "../src/director-cli.ts";
import { runDirectorPass } from "../src/director.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";

const CHARTER = `schema_version = 1
name = "standin"

[director]
start = true
classes = ["claude-code"]
fallback = "opencode"
fallback_model = "omniroute/qwen3-coder"

# the owner's note, which must survive an edit
[director.caps]
claude-code = 10
opencode = 5

[[director.machines]]
name = "mac"
min_cloud = 5
min_local = 3
max_cloud = 10
max_local = 3

[[director.machines]]
name = "pc"
max_cloud = 5
max_local = 1
`;

const HOUR = 3_600_000;
const fleets: StandinFleet[] = [];
afterEach(() => {
  for (const f of fleets.splice(0)) f.cleanup();
});
const make = async (extra = "") => {
  const f = await makeStandinFleet({ tasks: 20, charter: CHARTER + extra });
  fleets.push(f);
  return f;
};
const charterPath = (f: StandinFleet) => join(f.repo, ".fleet", "ops.toml");
const claudeStarts = (f: StandinFleet) =>
  f.starts.filter((s) => s.start.class === "claude-code").length;
const passAt = (f: StandinFleet, now: number) =>
  runDirectorPass(f.runtime, { ...f.deps, now });
const overrideBlock = (until: string, extra = "") => `
[[director.overrides]]
target = "claude-code"
value = "none"
until = "${until}"
why = "release week"
${extra}`;

describe("the charter check", () => {
  const parse = (block: string) => () => parseCharter(CHARTER + block);
  const future = new Date(Date.now() + HOUR).toISOString();

  test("accepts an override with a target, value, until and why", () => {
    expect(parse(overrideBlock(future))).not.toThrow();
    const c = parseCharter(CHARTER + overrideBlock(future));
    expect(c.director?.overrides?.[0]).toMatchObject({
      target: "claude-code",
      value: "none",
      why: "release week",
    });
  });

  test("refuses an override with no until", () => {
    const block = `\n[[director.overrides]]\ntarget = "claude-code"\nvalue = 20\nwhy = "x"\n`;
    expect(parse(block)).toThrow(/overrides\[0\]\.until/);
  });

  test("refuses an override with no why", () => {
    const block = `\n[[director.overrides]]\ntarget = "claude-code"\nvalue = 20\nuntil = "${future}"\n`;
    expect(parse(block)).toThrow(/overrides\[0\]\.why/);
  });

  test("refuses an until in the past", () => {
    expect(parse(overrideBlock("2020-01-01T00:00:00Z"))).toThrow(/past/);
  });

  test("refuses a target that is no class, class.model or machine limit", () => {
    const block = overrideBlock(future).replace('"claude-code"', '"nonsense"');
    expect(parse(block)).toThrow(CharterError);
    const noMachine = overrideBlock(future).replace(
      '"claude-code"',
      '"nas.max_cloud"',
    );
    expect(parse(noMachine)).toThrow(/overrides\[0\]\.target/);
  });

  test("accepts a model cap and a machine limit target", () => {
    const a = overrideBlock(future).replace(
      '"claude-code"',
      '"claude-code.opus"',
    );
    const b = overrideBlock(future).replace('"claude-code"', '"pc.max_cloud"');
    expect(parse(a)).not.toThrow();
    expect(parse(b)).not.toThrow();
  });
});

describe("the Director and an override", () => {
  test("without an override the cap of 10 holds", async () => {
    const f = await make();
    await passAt(f, Date.now());
    expect(claudeStarts(f)).toBe(10);
  });

  test("an override of claude-code to none lets it start past 10 until its time, and not after", async () => {
    const now = Date.now();
    const f = await make(overrideBlock(new Date(now + HOUR).toISOString()));
    await passAt(f, now);
    expect(claudeStarts(f)).toBeGreaterThan(10);

    // After the time, on a fresh fleet with the same charter: back to 10, and the override is gone.
    const g = await make(overrideBlock(new Date(now + HOUR).toISOString()));
    await passAt(g, now + 2 * HOUR);
    expect(claudeStarts(g)).toBe(10);
  });

  test("an override to a number sets the cap to that number", async () => {
    const now = Date.now();
    const f = await make(
      overrideBlock(new Date(now + HOUR).toISOString()).replace(
        'value = "none"',
        "value = 4",
      ),
    );
    await passAt(f, now);
    expect(claudeStarts(f)).toBe(4);
  });

  test("a machine limit override changes only that machine", async () => {
    const now = Date.now();
    const block = overrideBlock(new Date(now + HOUR).toISOString())
      .replace('"claude-code"', '"pc.max_cloud"')
      .replace('"none"', "0");
    const f = await make(block);
    await passAt(f, now);
    expect(
      f.starts.some(
        (s) => s.start.machine === "pc" && s.start.slot === "cloud",
      ),
    ).toBe(false);
    expect(f.starts.some((s) => s.start.machine === "mac")).toBe(true);
  });

  test("an ended override is removed from the charter, comments kept, and the removal is logged", async () => {
    const now = Date.now();
    const f = await make(overrideBlock(new Date(now + HOUR).toISOString()));
    await passAt(f, now + 2 * HOUR);
    const text = readFileSync(charterPath(f), "utf8");
    expect(text).not.toContain("director.overrides");
    expect(text).toContain("# the owner's note, which must survive an edit");
    expect(() => parseCharter(text)).not.toThrow();
    const ended = readLedger(ledgerPath(f.repo)).records.filter(
      (r) => r.kind === "supervisor.override_ended",
    );
    expect(ended).toHaveLength(1);
    expect(JSON.stringify(ended[0])).toContain("normal value applies again");
    expect(JSON.stringify(ended[0])).toContain("claude-code");
  });

  test("a live override is kept in the charter by a pass", async () => {
    const now = Date.now();
    const f = await make(overrideBlock(new Date(now + HOUR).toISOString()));
    await passAt(f, now);
    expect(readFileSync(charterPath(f), "utf8")).toContain(
      "director.overrides",
    );
  });
});

describe("fleetctl director override", () => {
  const run = async (f: StandinFleet, args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runDirectorCommand(
      ["override", ...args, "--root", f.repo],
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        fleetHome: f.fleetHome,
      },
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  test("adds an override, lists it, and the charter still passes its check", async () => {
    const f = await make();
    const added = await run(f, [
      "claude-code",
      "none",
      "--until",
      "in 2 minutes",
      "--why",
      "test",
    ]);
    expect(added.code).toBe(0);
    const text = readFileSync(charterPath(f), "utf8");
    expect(text).toContain("# the owner's note, which must survive an edit");
    expect(() => parseCharter(text)).not.toThrow();
    const listed = await run(f, ["--list"]);
    expect(listed.out).toMatch(/1\. claude-code = none until .* — test/);
  });

  test("a pass after the time removes it and --list shows none", async () => {
    const f = await make();
    await run(f, [
      "claude-code",
      "none",
      "--until",
      "in 2 minutes",
      "--why",
      "test",
    ]);
    await passAt(f, Date.now() + 3 * 60_000);
    expect((await run(f, ["--list"])).out).toBe("no overrides");
  });

  test("refuses no why, no until, a past until, a bad value and a bad target", async () => {
    const f = await make();
    const before = readFileSync(charterPath(f), "utf8");
    for (const args of [
      ["claude-code", "none", "--until", "in 1 hour"],
      ["claude-code", "none", "--why", "x"],
      ["claude-code", "none", "--until", "2020-01-01T00:00:00Z", "--why", "x"],
      ["claude-code", "lots", "--until", "in 1 hour", "--why", "x"],
      ["nonsense", "3", "--until", "in 1 hour", "--why", "x"],
    ]) {
      const r = await run(f, args);
      expect(r.code).toBe(1);
      expect(r.err).not.toBe("");
    }
    expect(readFileSync(charterPath(f), "utf8")).toBe(before);
  });

  test("--end removes the override and logs it", async () => {
    const f = await make();
    await run(f, [
      "claude-code",
      "none",
      "--until",
      "in 1 hour",
      "--why",
      "test",
    ]);
    const ended = await run(f, ["--end", "1"]);
    expect(ended.code).toBe(0);
    expect(readFileSync(charterPath(f), "utf8")).not.toContain(
      "director.overrides",
    );
    const logged = readLedger(ledgerPath(f.repo)).records.filter(
      (r) => r.kind === "supervisor.override_ended",
    );
    expect(logged).toHaveLength(1);
    expect((await run(f, ["--end", "1"])).code).toBe(1);
  });
});
