import { expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FLEETCTL_COMMANDS, lintAgentsText } from "../src/agents-lint.ts";
import { main } from "../src/cli.ts";
import { joinPath, type Platform } from "../src/paths.ts";

const here = dirname(fileURLToPath(import.meta.url));
const p = { platform: process.platform as Platform };
// The First Mate's contract; AGENTS.md is the agent contract (test/agent-contract.test.ts).
const supervisorContract = joinPath(
  p,
  here,
  "..",
  "docs",
  "supervisor-contract.md",
);

test("the supervisor contract names only fleetctl commands that exist", () => {
  expect(lintAgentsText(readFileSync(supervisorContract, "utf8"))).toEqual([]);
});

test("the supervisor contract has no bin/fm- reference", () => {
  expect(readFileSync(supervisorContract, "utf8").includes("bin/fm-")).toBe(
    false,
  );
});

test("the supervisor contract uses the D4 rank names", () => {
  const text = readFileSync(supervisorContract, "utf8");
  for (const r of [
    "Fleet Admiral",
    "First Mate",
    "Vice Admiral",
    "Captain",
    "Commander",
    "Lieutenant",
    "Fighter",
  ])
    expect(text).toContain(r);
});

test("the supervisor contract keeps all five prime directives", () => {
  const text = readFileSync(supervisorContract, "utf8");
  for (const d of [
    "**Never write to a project.**",
    "**Never merge without the Fleet Admiral's explicit word.**",
    "**Never tear down unlanded work.**",
    "**Commanders never address the Fleet Admiral.**",
    "**Report outcomes faithfully.**",
  ])
    expect(text).toContain(d);
});

test("the lint catches a missing command, a missing subcommand and a script reference", () => {
  const bad = [
    "Run `fleetctl frobnicate now`.",
    "Run `fleetctl berth explode <task>`.",
    "Run `fleetctl plan start|zap <id>`.",
    "```sh",
    "fleetctl nonsense",
    "```",
    "Old: `bin/fm-spawn.sh`.",
    "Good: `fleetctl task add --parent P1`, `fleetctl dispatch <task>`.",
  ].join("\n");
  const messages = lintAgentsText(bad).map((x) => x.message);
  expect(messages).toEqual(
    [
      "fleetctl frobnicate: no such command",
      "fleetctl berth explode: no such command",
      "fleetctl plan zap: no such command",
      "fleetctl nonsense: no such command",
      "names a firstmate script (bin/fm-)",
    ].sort((a, b) => messages.indexOf(a) - messages.indexOf(b)),
  );
  expect(messages).toHaveLength(5);
});

test("the command table matches the usage line of fleetctl", () => {
  const lines: string[] = [];
  main([], (l) => lines.push(l));
  const usage = lines.join(" ").replace("Usage: fleetctl --version | ", "");
  const first = usage
    .split(" | ")
    .map((s) => s.trim().split(/\s+/)[0] as string)
    .filter(Boolean);
  for (const w of first) expect(Object.keys(FLEETCTL_COMMANDS)).toContain(w);
  for (const w of Object.keys(FLEETCTL_COMMANDS)) expect(first).toContain(w);
});

test("fleetctl lint agents passes on the supervisor contract and fails on a bad file", () => {
  const out: string[] = [];
  const err: string[] = [];
  expect(
    main(
      ["lint", "agents", supervisorContract],
      (l) => out.push(l),
      (l) => err.push(l),
    ),
  ).toBe(0);
  expect(out[0]).toContain("agents ok");
  const dir = mkdtempSync(joinPath(p, tmpdir(), "agl-"));
  try {
    const f = joinPath(p, dir, "AGENTS.md");
    writeFileSync(f, "Run `fleetctl nope` and `bin/fm-send.sh`.\n");
    const e: string[] = [];
    expect(
      main(
        ["lint", "agents", f],
        () => {},
        (l) => e.push(l),
      ),
    ).toBe(1);
    expect(e).toHaveLength(2);
    expect(existsSync(f)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
