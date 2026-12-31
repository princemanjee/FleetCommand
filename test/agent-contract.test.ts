// An agent started in this repo loads a short agent contract.
// Claude Code loads the repo's CLAUDE.md at startup and follows its `@path` imports, so the
// test reads CLAUDE.md the same way and checks what an agent ends up being told.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { lintAgentsText } from "../src/agents-lint.ts";
import { joinPath, type Platform } from "../src/paths.ts";

const here = dirname(fileURLToPath(import.meta.url));
const p = { platform: process.platform as Platform };
const repo = joinPath(p, here, "..");

/** The files an `@path` line in `text` imports, relative to the repo root. */
function imports(text: string): string[] {
  return [...text.matchAll(/^@(\S+)\s*$/gm)].map((m) => m[1] as string);
}

/** CLAUDE.md with every imported file appended, as an agent starting here would read it. */
function loadedAtStartup(): string {
  const claude = joinPath(p, repo, "CLAUDE.md");
  expect(existsSync(claude)).toBe(true);
  const top = readFileSync(claude, "utf8");
  const parts = [top];
  // Imports resolve from the importing file's folder; CLAUDE.md sits at the repo root.
  for (const rel of imports(top)) {
    const file = joinPath(p, repo, rel);
    expect(existsSync(file)).toBe(true);
    parts.push(readFileSync(file, "utf8"));
  }
  return parts.join("\n");
}

test("an agent starting in the repo is told it is an agent working one task", () => {
  const text = loadedAtStartup();
  expect(text).toMatch(/you are an agent/i);
  expect(text).toMatch(/one task/i);
  expect(text).toMatch(/report to the supervisor/i);
});

test("an agent starting in the repo is never told it is the First Mate", () => {
  expect(loadedAtStartup()).not.toMatch(/you are the first mate/i);
});

// Codex and other tools read AGENTS.md itself rather than CLAUDE.md.
test("an agent tool that reads AGENTS.md is told it is an agent, never the First Mate", () => {
  const text = readFileSync(joinPath(p, repo, "AGENTS.md"), "utf8");
  expect(text).toMatch(/you are an agent/i);
  expect(text).toMatch(/report to the supervisor/i);
  expect(text).not.toMatch(/you are the first mate/i);
});

test("the agent contract is short and names only fleetctl commands that exist", () => {
  const top = readFileSync(joinPath(p, repo, "CLAUDE.md"), "utf8");
  const [contract] = imports(top);
  expect(contract).toBeDefined();
  const text = readFileSync(joinPath(p, repo, contract as string), "utf8");
  expect(text.trimEnd().split("\n").length).toBeLessThan(60);
  expect(lintAgentsText(text)).toEqual([]);
});

test("GLOSSARY.md exists at the repo root and lists every plain word with its screen name", () => {
  const glossaryPath = joinPath(p, repo, "GLOSSARY.md");
  expect(existsSync(glossaryPath)).toBe(true);
  const text = readFileSync(glossaryPath, "utf8");

  const pairs: [string, string][] = [
    ["owner", "Fleet Admiral"],
    ["supervisor", "First Mate"],
    ["agent", "Commander"],
    ["machine", "Sector"],
    ["repo", "Spacedock"],
    ["isolated copy", "Berth"],
    ["epic", "Planet"],
    ["feature", "Space Station"],
    ["sprint", "Ship"],
    ["task", "Task"],
    ["work item", "Target"],
  ];

  for (const [plain, screen] of pairs) {
    expect(text).toContain(plain);
    expect(text).toContain(screen);
  }
});

function stripCode(markdown: string): string {
  // Strip fenced code blocks
  const noFenced = markdown.replace(/```[\s\S]*?```/g, "");
  // Strip inline code spans
  return noFenced.replace(/`[^`]*?`/g, "");
}

test("the agent contract uses plain words and not Commander or First Mate", () => {
  const text = readFileSync(joinPath(p, repo, "AGENTS.md"), "utf8");
  expect(text).toMatch(/\bagent\b/i);
  expect(text).toMatch(/\bsupervisor\b/i);
  expect(text).toMatch(/\bowner\b/i);
  expect(text).not.toMatch(/\bcommander\b/i);
  expect(text).not.toMatch(/\bfirst mate\b/i);
  expect(text).not.toMatch(/\bfleet admiral\b/i);
});

test("the docs pointed to by the agent contract use only the plain words", () => {
  const docsToCheck = [
    "AGENTS.md",
    joinPath(p, "docs", "development.md"),
    joinPath(p, "docs", "what-not-to-commit.md"),
    joinPath(p, "docs", "agents", "domain.md"),
    joinPath(p, "docs", "agents", "issue-tracker.md"),
    joinPath(p, "docs", "agents", "triage-labels.md"),
  ];

  const starfleetPatterns = [
    /\bcommanders?\b/i,
    /\bfirst mate\b/i,
    /\bfleet admiral\b/i,
    /\bspacedocks?\b/i,
    /\bberths?\b/i,
    /\bsectors?\b/i,
    /\bplanets?\b/i,
    /\bspace stations?\b/i,
    /\bships?\b/i,
    /\btargets?\b/i,
  ];

  for (const rel of docsToCheck) {
    const filePath = joinPath(p, repo, rel);
    expect(existsSync(filePath)).toBe(true);
    const text = readFileSync(filePath, "utf8");
    const stripped = stripCode(text);

    for (const pattern of starfleetPatterns) {
      expect(stripped).not.toMatch(pattern);
    }
  }
});

test("the run-sheet template holds its three rules and an example without private names", () => {
  const file = joinPath(p, repo, "docs", "agents", "run-sheet-template.md");
  expect(existsSync(file)).toBe(true);
  // Wrapped lines are joined, so a rule reads as one sentence however it is wrapped.
  const text = readFileSync(file, "utf8").replace(/\s+/g, " ");

  expect(text).toMatch(
    /one rehearsal at full size and over the real connection/i,
  );
  expect(text).toMatch(
    /never switches off what restarts the supervisor during read-only steps/i,
  );
  expect(text).toMatch(/'prepared' is a state of its own and never 'done'/i);
  expect(text).toMatch(
    /## Example: removing large old files from a repo's history/,
  );
  // No machine nicknames, people's folders, drive paths, email addresses or screen names.
  expect(text).not.toMatch(
    /\b(PC|Mac|ROG)\b|\/Users\/|\b[A-Z]:\\|[\w.]+@[\w-]+\.\w+/,
  );
  expect(text).not.toMatch(
    /\b(commander|first mate|fleet admiral|spacedock|berth|sector)s?\b/i,
  );
});
