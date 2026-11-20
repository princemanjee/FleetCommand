// Plan task 134: JSON files with a byte order mark and Windows reserved device names.
// The same on macOS and Windows: the Windows name rules run through the platform parameter.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkTaskName } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { installedHooks, installHooks } from "../src/memory-hooks.ts";
import { isReservedWindowsName, stripBom } from "../src/paths.ts";
import { importPlan, readPlan } from "../src/plan-store.ts";
import { checkAgentName, checkSecretName } from "../src/secret-store.ts";
import { runScreenCommand, writeTree } from "../src/screen-helpers.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-winfiles-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const BOM = "﻿";

describe("B12: a byte order mark is not part of the JSON", () => {
  test("stripBom drops one leading mark and nothing else", () => {
    expect(stripBom(`${BOM}{"a":1}`)).toBe('{"a":1}');
    expect(stripBom('{"a":1}')).toBe('{"a":1}');
  });

  test("plan import accepts a BOM file", async () => {
    const dir = join(base, "repo");
    mkdirSync(dir);
    const g = spawnSync("git", ["init", "-q"], { cwd: dir });
    expect(g.status).toBe(0);
    commission(dir, { fleetHome: join(base, "fleet-home") });
    const text = readFileSync(
      join(import.meta.dir, "fixtures", "plan-sample.json"),
      "utf8",
    );
    const r = await importPlan(dir, BOM + text, { replace: true });
    expect(r.items).toBeGreaterThan(0);
    expect(readPlan(dir)?.items.length).toBe(r.items);
  });

  test("memory hooks install accepts a BOM settings file", () => {
    const file = join(base, "s.json");
    writeFileSync(file, `${BOM}{"a":1}`, "utf8");
    installHooks({ harness: "codex", file, hub: "http://x:1" });
    expect(installedHooks(file).length).toBeGreaterThan(0);
    expect(JSON.parse(readFileSync(file, "utf8")).a).toBe(1);
  });

  test("screen write-tree accepts a BOM bundle", () => {
    const bundle = join(base, "b.json");
    writeFileSync(bundle, `${BOM}{"a/b.txt":"hi"}`, "utf8");
    const out: string[] = [];
    const code = runScreenCommand(
      ["write-tree", bundle, join(base, "tree")],
      (l) => out.push(l),
      () => {},
    );
    expect(code).toBe(0);
    expect(out).toEqual(["1"]);
    expect(readFileSync(join(base, "tree", "a", "b.txt"), "utf8")).toBe("hi");
  });
});

describe("B13: Windows reserved device names are refused", () => {
  test("the name rule", () => {
    for (const n of [
      "CON",
      "con",
      "PRN",
      "AUX",
      "NUL",
      "COM1",
      "lpt9",
      "CON.txt",
      "nul.tar.gz",
      "a.",
      "a ",
    ])
      expect(isReservedWindowsName(n, "win32")).toBe(true);
    for (const n of ["CONSOLE", "COM0", "COM10", "task-1", "my.con", "LPT"])
      expect(isReservedWindowsName(n, "win32")).toBe(false);
    expect(isReservedWindowsName("CON", "darwin")).toBe(false);
    expect(isReservedWindowsName("CON", "linux")).toBe(false);
  });

  test("task, secret and agent names", () => {
    expect(() => checkTaskName("CON", "win32")).toThrow(/invalid task name/);
    expect(() => checkTaskName("nul.x", "win32")).toThrow();
    expect(() => checkTaskName("CON", "darwin")).not.toThrow();
    expect(() => checkSecretName("AUX", "win32")).toThrow();
    expect(() => checkSecretName("key.", "win32")).toThrow();
    expect(() => checkAgentName("COM1", "win32")).toThrow();
    expect(() => checkAgentName("COM1", "linux")).not.toThrow();
    expect(() => checkTaskName("task-1", "win32")).not.toThrow();
  });

  test("write-tree refuses a reserved path before writing it", () => {
    const root = join(base, "wt");
    expect(() => writeTree({ CON: "x" }, root, "win32")).toThrow(/Windows/);
    expect(() => writeTree({ "d/NUL.txt": "x" }, root, "win32")).toThrow();
    expect(existsSync(join(root, "CON"))).toBe(false);
    expect(writeTree({ "d/CON.txt": "x" }, root, "darwin")).toBe(1);
  });
});
