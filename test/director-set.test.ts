// `fleetctl director set` / `director show --json` (task P27.SS2.SH1.T3): the [director] table is
// edited in place, every other line stays byte for byte, and a result the charter check refuses
// is never written. Check: bun test test/director-set.test.ts
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDirectorCommand } from "../src/director-cli.ts";
import { applyDirectorEdit, DirectorEditError } from "../src/director-set.ts";

const EXAMPLE = join(import.meta.dir, "..", "examples", "ops.toml");
let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "director-set-"));
  file = join(dir, "ops.toml");
  copyFileSync(EXAMPLE, file);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runDirectorCommand([...args, "--file", file], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** Lines that differ between two texts of the same line count; fails if the counts differ. */
function changedLines(a: string, b: string): [string, string][] {
  const x = a.split("\n");
  const y = b.split("\n");
  expect(y.length).toBe(x.length);
  return x.flatMap((l, i): [string, string][] =>
    l === y[i] ? [] : [[l, y[i] as string]],
  );
}

describe("writer: one line changes, the rest stays", () => {
  test("machine value changes only that line, keeping its comment column", () => {
    const before = readFileSync(file, "utf8");
    const after = applyDirectorEdit(before, {
      kind: "machine",
      name: "rog",
      set: { max_cloud: 2 },
    });
    expect(changedLines(before, after)).toEqual([
      ["max_cloud = 3", "max_cloud = 2"],
    ]);
  });

  test("a value with a trailing comment keeps the comment and its column", () => {
    const before = readFileSync(file, "utf8");
    const after = applyDirectorEdit(before, {
      kind: "machine",
      name: "mac",
      set: { min_free_gb: 8 },
    });
    expect(changedLines(before, after)).toEqual([
      [
        "min_free_gb = 16                           # no max: one more a pass while this much memory is free",
        "min_free_gb = 8                            # no max: one more a pass while this much memory is free",
      ],
    ]);
  });

  test("cap sets the class table; class.model sets the model table", () => {
    const before = readFileSync(file, "utf8");
    const a = applyDirectorEdit(before, {
      kind: "cap",
      target: "claude-code",
      value: 12,
    });
    expect(changedLines(before, a).map((p) => p[1])).toEqual([
      "claude-code = 12",
    ]);
    const b = applyDirectorEdit(before, {
      kind: "cap",
      target: "claude-code.opus",
      value: 4,
    });
    expect(
      changedLines(before, b).map((p) => p[1].split("#")[0]?.trim()),
    ).toEqual(['"claude-code.opus" = 4']);
  });

  test("a key that is not there yet is added as one line after the table's last key", () => {
    const before = readFileSync(file, "utf8");
    const after = applyDirectorEdit(before, {
      kind: "machine",
      name: "rog",
      set: { min_free_gb: 4 },
    });
    expect(after.split("\n").length).toBe(before.split("\n").length + 1);
    expect(after).toContain(
      "local_allowed = false                      # the ROG",
    );
    expect(after).toContain("min_free_gb = 4\n");
    // the commented example below it is untouched
    expect(after).toContain('# degraded = "why"');
  });

  test("primary is added to [director] itself, before its sub-tables", () => {
    const before = readFileSync(file, "utf8");
    const after = applyDirectorEdit(before, { kind: "primary", name: "pc" });
    const lines = after.split("\n");
    const i = lines.indexOf('primary = "pc"');
    expect(i).toBeGreaterThan(lines.indexOf("[director]"));
    expect(i).toBeLessThan(
      lines.findIndex((l) => l.startsWith("[director.caps]")),
    );
    expect(lines.length).toBe(before.split("\n").length + 1);
  });

  test("degraded sets a quoted reason; not-degraded removes only that line", () => {
    const before = readFileSync(file, "utf8");
    const on = applyDirectorEdit(before, {
      kind: "machine",
      name: "rog",
      set: { degraded: 'fan "fault"' },
    });
    expect(on).toContain('degraded = "fan \\"fault\\""');
    const off = applyDirectorEdit(on, {
      kind: "machine",
      name: "rog",
      set: { degraded: null },
    });
    expect(off).toBe(before);
  });

  test("order moves the machine blocks, with their comments, and nothing else", () => {
    const before = readFileSync(file, "utf8");
    const after = applyDirectorEdit(before, {
      kind: "order",
      names: ["pc", "mac", "rog"],
    });
    const names = [...after.matchAll(/^name = "(\w+)"/gm)].map((m) => m[1]);
    expect(names).toEqual(["pc", "mac", "rog"]);
    expect([...after.split("\n")].sort()).toEqual(
      [...before.split("\n")].sort(),
    );
    // the machine's own lines stayed with it
    expect(after.indexOf('core = "macstudio"')).toBeGreaterThan(
      after.indexOf('name = "mac"'),
    );
  });

  test("CRLF files keep CRLF", () => {
    const crlf = readFileSync(file, "utf8").replace(/\n/g, "\r\n");
    const after = applyDirectorEdit(crlf, {
      kind: "machine",
      name: "rog",
      set: { max_cloud: 2 },
    });
    expect(after.replace(/\r\n/g, "\n").includes("\r")).toBe(false);
    expect(after.split("\r\n").length).toBe(crlf.split("\r\n").length);
  });

  test("an unknown machine, a name missing from order and a missing [director] are refused", () => {
    const before = readFileSync(file, "utf8");
    expect(() =>
      applyDirectorEdit(before, {
        kind: "machine",
        name: "nope",
        set: { max_cloud: 1 },
      }),
    ).toThrow(DirectorEditError);
    expect(() =>
      applyDirectorEdit(before, { kind: "order", names: ["mac", "rog"] }),
    ).toThrow(DirectorEditError);
    expect(() =>
      applyDirectorEdit("[repo]\n", { kind: "primary", name: "pc" }),
    ).toThrow(DirectorEditError);
  });
});

describe("director set (command)", () => {
  test("machine rog --max-cloud 2 changes exactly one line of the file", async () => {
    const before = readFileSync(file, "utf8");
    const r = await run("set", "machine", "rog", "--max-cloud", "2");
    expect(r.code).toBe(0);
    expect(changedLines(before, readFileSync(file, "utf8"))).toEqual([
      ["max_cloud = 3", "max_cloud = 2"],
    ]);
  });

  test("a model's cap is taken away with none, and only its line goes; a class keeps its cap (P31.SS1.SH1.T26)", async () => {
    const before = readFileSync(file, "utf8");
    const r = await run("set", "cap", "claude-code.opus", "none");
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.out).toContain("claude-code.opus has no cap");
    const after = readFileSync(file, "utf8");
    expect(after.split("\n")).toEqual(
      before.split("\n").filter((l) => !l.startsWith('"claude-code.opus"')),
    );
    expect((await run("set", "cap", "claude-code.opus", "none")).out).toContain(
      "already so",
    );
    const no = await run("set", "cap", "claude-code", "none");
    expect(no.code).toBe(1);
    expect(no.err).toContain("a class always has a cap");
    expect(readFileSync(file, "utf8")).toBe(after);
  });

  test("a model cap above its class cap is refused and the file is unchanged", async () => {
    const before = readFileSync(file, "utf8");
    const r = await run("set", "cap", "claude-code.opus", "99");
    expect(r.code).toBe(1);
    expect(r.err).toContain("claude-code.opus");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  test("a max below its min is refused and the file is unchanged", async () => {
    const before = readFileSync(file, "utf8");
    const r = await run("set", "machine", "pc", "--min-cloud", "9");
    expect(r.code).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  test("a primary that is not a machine is refused", async () => {
    const before = readFileSync(file, "utf8");
    const r = await run("set", "primary", "nowhere");
    expect(r.code).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  test("bad numbers and flags are refused with usage, file unchanged", async () => {
    const before = readFileSync(file, "utf8");
    for (const args of [
      ["set", "cap", "claude-code", "many"],
      ["set", "cap", "claude-code", "-1"],
      ["set", "cap", "claude-code"],
      ["set", "machine", "rog"],
      ["set", "machine", "rog", "--max-cloud"],
      ["set", "machine", "rog", "--bogus", "1"],
      ["set", "machine", "rog", "--degraded", "x", "--not-degraded"],
      ["set", "order", "mac,mac,rog"],
      ["set", "nothing"],
    ]) {
      const r = await run(...args);
      expect(r.code).toBe(1);
    }
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  test("setting the value it already has writes nothing", async () => {
    const before = readFileSync(file, "utf8");
    const r = await run("set", "machine", "rog", "--max-cloud", "3");
    expect(r.code).toBe(0);
    expect(r.out).toContain("already");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  test("local-allowed, degraded, not-degraded, order and primary all write", async () => {
    expect((await run("set", "machine", "rog", "--local-allowed")).code).toBe(
      0,
    );
    expect(readFileSync(file, "utf8")).toContain("local_allowed = true");
    expect(
      (await run("set", "machine", "rog", "--degraded", "fan fault")).code,
    ).toBe(0);
    expect(readFileSync(file, "utf8")).toContain('degraded = "fan fault"');
    expect((await run("set", "machine", "rog", "--not-degraded")).code).toBe(0);
    expect(readFileSync(file, "utf8")).not.toContain("\ndegraded = ");
    expect((await run("set", "order", "rog,mac,pc")).code).toBe(0);
    expect((await run("set", "primary", "pc")).code).toBe(0);
    const j = JSON.parse((await run("show", "--json")).out);
    expect(j.machines.map((m: { name: string }) => m.name)).toEqual([
      "rog",
      "mac",
      "pc",
    ]);
    expect(j.primary).toBe("pc");
  });

  test("a file with no [director] is refused", async () => {
    writeFileSync(file, "schema = 1\n");
    const r = await run("set", "primary", "pc");
    expect(r.code).toBe(1);
    expect(readFileSync(file, "utf8")).toBe("schema = 1\n");
  });
});

describe("director show --json", () => {
  test("gives every cap, model cap, machine limit, override and the primary machine", async () => {
    await run("set", "primary", "pc");
    const r = await run("show", "--json");
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect(j.caps).toEqual({ "claude-code": 15, antigravity: 5 });
    expect(j.model_caps["claude-code.opus"]).toBe(5);
    expect(j.primary).toBe("pc");
    expect(j.overrides).toEqual([]);
    const rog = j.machines.find((m: { name: string }) => m.name === "rog");
    expect(rog).toMatchObject({
      max_cloud: 3,
      max_local: 1,
      local_allowed: false,
    });
  });

  test("primary is null when none is set", async () => {
    const j = JSON.parse((await run("show", "--json")).out);
    expect(j.primary).toBeNull();
  });
});
