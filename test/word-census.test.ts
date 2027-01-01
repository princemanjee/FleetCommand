// `bun scripts/word-census.ts`: every place the old word stands, by kind, and a check that fails on prose.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "word-census-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function census(...args: string[]) {
  const r = spawnSync("bun", [join(repo, "scripts/word-census.ts"), ...args], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

function sample(name: string, ...lines: string[]): string {
  const file = join(dir, name);
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

test("a string holding the old word fails the check, which names the line", () => {
  const file = sample(
    "left.ts",
    "const a = 1;",
    'console.log("3 Tasks left");',
  );
  const r = census("--check", file);
  expect(r.code).toBe(1);
  expect(r.out).toContain("left.ts:2: prose");
  expect(r.out).toContain("3 Tasks left");
});

test('"task" as a key and a cited ticket number in a comment pass', () => {
  const file = sample(
    "key.ts",
    'console.log("ok"); // as decided (task P30.SS1.SH1.T40)',
    'const row = { "task": 1 };',
    'export const level = "task";',
    "// the task is described here",
  );
  expect(census("--check", file)).toMatchObject({ code: 0 });
});

test("stored names and commands pass, prose in every other shape fails", () => {
  const ok = sample(
    "names.ts",
    'const a = ["task.accepted", "task-add", "fleet.task", "mp-tasks"];',
    'const b = "usage: fleetctl task add <title> [--task <task>]";',
    "const task = { task: 2 }; const c = `see tasks P1.SS1.SH1.T2`;",
  );
  expect(census("--check", ok)).toMatchObject({ code: 0 });
  const bad = sample(
    "prose.ts",
    'const a = "New task";',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the sample is a program that holds a template
    "const b = `${n} tasks done`;",
    'const c = n === 1 ? "task" : "tasks";',
    'const d = { task: "Task" };',
    'const e = "a per-task budget";',
    'const f = "<p>One open Task.</p>";',
  );
  const r = census("--check", bad);
  expect(r.code).toBe(1);
  for (const line of [1, 2, 3, 4, 5, 6])
    expect(r.out).toContain(`prose.ts:${line}: prose`);
});

test("in a document, code spans naming a command or key pass and a sentence fails", () => {
  const file = sample(
    "doc.md",
    "Run `fleetctl task list`; the key is `task`.",
    "Pick a task.",
  );
  const r = census("--check", file);
  expect(r.code).toBe(1);
  expect(r.out).not.toContain("doc.md:1:");
  expect(r.out).toContain("doc.md:2: prose");
});

test("--comments makes a comment fail too, and a citation still passes", () => {
  const file = sample(
    "c.ts",
    "// (task P30.SS1.SH1.T40)",
    "/* one task at a time */",
  );
  const r = census("--check", file, "--comments");
  expect(r.code).toBe(1);
  expect(r.out).not.toContain("c.ts:1:");
  expect(r.out).toContain("c.ts:2: comment");
});

test("a path that is not there fails rather than passing unread", () => {
  const r = census("--check", join(dir, "nowhere.ts"));
  expect(r.code).toBe(2);
  expect(r.out).toContain("nowhere.ts");
});

// src/level-words.ts is made by ticket 45, which is built beside this one.
test.skipIf(!existsSync(join(repo, "src/level-words.ts")))(
  "the table of level words passes",
  () => {
    expect(census("--check", "src/level-words.ts")).toMatchObject({ code: 0 });
  },
);

test("a place on the list of what stays passes the check", () => {
  expect(census("--check", "dev")).toMatchObject({ code: 0 });
});

/** The counts table: one row per folder, a column per kind, then lines and files. */
function table(out: string): Map<string, Record<string, number>> {
  const lines = out.split("\n");
  const head = lines.findIndex((l) => l.startsWith("folder"));
  const names = (lines[head] ?? "").trim().split(/\s{2,}/);
  const rows = new Map<string, Record<string, number>>();
  for (const l of lines.slice(head + 1)) {
    if (!l.trim()) break;
    const [folder = "", ...cells] = l.trim().split(/\s+/);
    rows.set(
      folder,
      Object.fromEntries(cells.map((c, i) => [names[i + 1] ?? "", Number(c)])),
    );
  }
  return rows;
}

test("the counts are printed by kind and folder, with what stays and why", () => {
  const r = census();
  expect(r.code).toBe(0);
  const rows = table(r.out);
  expect(Object.keys(rows.get("src") ?? {})).toEqual([
    "stored key",
    "command",
    "prose",
    "comment",
    "citation",
    "record",
    "lines",
    "files",
  ]);
  expect(rows.get("mods/fleet-view")?.prose).toBeGreaterThanOrEqual(0);
  expect(rows.get("CHANGELOG.md")?.record).toBeGreaterThan(0);
  expect(r.out).toContain("What stays");
  expect(r.out).toMatch(/dev\/ .*: \S/);
});

// Part 2 of the plan counted at commit 7fccc1af, so the census of that commit is held to its figures.
const PART_2 = "7fccc1af";
const hasPart2 =
  spawnSync("git", ["cat-file", "-e", `${PART_2}^{commit}`], { cwd: repo })
    .status === 0;

test.skipIf(!hasPart2)(
  "the census of the commit part 2 counted agrees with part 2",
  () => {
    const rows = table(census("--at", PART_2).out);
    const exact: [string, number, number?][] = [
      ["CHANGELOG.md", 278],
      ["docs/decisions.md", 37],
      ["docs/adr", 35, 15],
      ["docs/development.md", 1119],
      ["docs/manuals", 425, 16],
      ["docs/operator-guide.md", 66],
      ["GLOSSARY.md", 17],
      ["test", 8969, 851],
    ];
    for (const [folder, lines, files] of exact) {
      expect([folder, rows.get(folder)?.lines]).toEqual([folder, lines]);
      if (files)
        expect([folder, rows.get(folder)?.files]).toEqual([folder, files]);
    }
    expect(rows.get("dev")?.files).toBe(173);
    // Part 2 read the disk, untracked tickets too, and told comments apart by eye.
    const near = (got: number | undefined, want: number) => {
      expect(got).toBeGreaterThan(want * 0.9);
      expect(got).toBeLessThan(want * 1.1);
    };
    near(rows.get(".scratch")?.lines, 1810);
    // Its comment figures are the lines that open a comment and say "Task" with a capital, citations among them.
    const comments = (folder: string) =>
      census("--list", "--at", PART_2, folder)
        .out.split("\n")
        .filter(
          (l) =>
            /: (comment|citation)[^:]*: (\/\/|\*|\/\*)/.test(l) &&
            /\bTasks?\b/.test(l),
        )
        .map((l) => l.split(": ")[0]);
    expect(new Set(comments("src")).size).toBe(1463);
    expect(new Set(comments("mods/fleet-view")).size).toBe(871);
  },
  60_000,
);
