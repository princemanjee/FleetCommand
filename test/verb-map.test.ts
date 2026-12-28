// Plan task 65: the verb map from hp to fleetctl. Regenerating docs/verb-map.md from the
// screens' source must produce no diff, and it must list every distinct engine command
// the screens call. The fixture tests use a throwaway checkout in a temporary directory.

import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  buildRows,
  renderTable,
  repoRoot,
  scanScreens,
  VerbMapError,
  verbMapPaths,
} from "../src/verb-map.ts";

const p = { platform: process.platform as Platform };

test("the committed table is what regenerating produces", () => {
  const root = repoRoot();
  const table = renderTable(buildRows(root));
  expect(readFileSync(verbMapPaths(root).table, "utf8")).toBe(table);
});

test("the table lists every distinct command the screens call", () => {
  const root = repoRoot();
  const called = [...scanScreens(verbMapPaths(root).screens).keys()].sort();
  const rows = buildRows(root).map((r) => r.hp);
  expect(rows).toEqual(called);
  expect(called.length).toBeGreaterThan(40);
  // `stats` is read inside `screen fleet` now (plan task 157), so the screens no longer call it themselves.
  for (const c of [
    "task set",
    "task note",
    "secret share",
    "vm trust",
    "approve",
    "reject",
  ])
    expect(called).toContain(c);
});

function fixture(js: string, data: unknown[]): string {
  const root = mkdtempSync(joinPath(p, tmpdir(), "verbmap-"));
  const screens = verbMapPaths(root).screens;
  mkdirSync(screens, { recursive: true });
  mkdirSync(joinPath(p, root, "docs"), { recursive: true });
  writeFileSync(joinPath(p, screens, "a.js"), js);
  writeFileSync(verbMapPaths(root).data, JSON.stringify({ commands: data }));
  return root;
}

const entry = (hp: string, args: string) => ({
  hp,
  args,
  hpOutput: "text: ok",
  fleetctl: "-",
  output: "-",
  status: "dropped",
  note: "n",
});

test("a command the screens call with no entry is an error", () => {
  const root = fixture('hp(["task", "start", String(id)]); hp(["say", msg]);', [
    entry("say", "<message>"),
  ]);
  try {
    expect(() => buildRows(root)).toThrow(/"task start".*no entry/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an entry no screen calls is an error", () => {
  const root = fixture('hp(["say", msg]);', [
    entry("say", "<message>"),
    entry("task start", "<id>"),
  ]);
  try {
    expect(() => buildRows(root)).toThrow(VerbMapError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ternaries, verb tables and callers' literals are expanded", () => {
  const root = fixture(
    [
      'const V = { a: "start", b: "done" };',
      'act(cx, ["task", V[s], String(id)]);',
      'hp(["task", on ? "block" : "set", id]);',
      "function decide(verb) { return hp([verb, id]); }",
      'decide("say");',
    ].join("\n"),
    [],
  );
  try {
    const keys = [...scanScreens(verbMapPaths(root).screens).keys()].sort();
    expect(keys).toEqual([
      "say",
      "task block",
      "task done",
      "task set",
      "task start",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a call that goes through onMachine is read, with its arguments", () => {
  const root = fixture(
    [
      'const list = M.onMachine({ positional: ["agent", "kit", "list"] }, S.fleet);',
      "await hp(list.positional, {}, 30000);",
      'const show = onMachine({ positional: ["agent", "kit", "show", k.slug] }, S.fleet);',
      "await hp(show.positional, {}, 30000);",
    ].join("\n"),
    [],
  );
  try {
    expect([...scanScreens(verbMapPaths(root).screens)]).toEqual([
      ["agent kit", { minArgs: 1, maxArgs: 2 }],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a placeholder such as <name> is written so that the page shows it, not as an HTML tag", () => {
  const table = renderTable(buildRows(repoRoot()));
  expect(table).toContain("&lt;name>");
  expect(table).not.toMatch(/<[a-z]/i);
  // The page typesets a bare -- as one dash.
  expect(table).toContain("\\-\\-role");
  expect(table).not.toContain("--role");
});
