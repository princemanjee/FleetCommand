import { expect, test } from "bun:test";
import {
  changelogSection,
  type PublishDeps,
  publishRelease,
} from "../scripts/publish-release.ts";
import { buildArgs, RELEASE_TARGETS } from "../scripts/release-targets.ts";

test("release targets cover Windows x64, macOS arm64 and Linux x64", () => {
  expect(RELEASE_TARGETS.map((t) => t.target)).toEqual([
    "bun-windows-x64",
    "bun-darwin-arm64",
    "bun-linux-x64",
  ]);
});

test("build args compile one target into dist", () => {
  const t = RELEASE_TARGETS[0];
  if (!t) throw new Error("no targets");
  expect(buildArgs(t)).toEqual([
    "build",
    "--compile",
    "--target=bun-windows-x64",
    "src/cli.ts",
    "--outfile",
    "dist/fleetctl-windows-x64.exe",
  ]);
});

type Call = { cmd: string; args: readonly string[] };

/** A stand-in for every program the publish starts: it records the call and runs nothing. */
function standIn(
  answers: { status?: string; branch?: string; tagExists?: boolean } = {},
  failOn?: string,
) {
  const calls: Call[] = [];
  const lines: string[] = [];
  const written: Record<string, string> = {};
  const deps: PublishDeps = {
    run(cmd, args) {
      calls.push({ cmd, args });
      const joined = [cmd, ...args].join(" ");
      if (failOn !== undefined && joined.includes(failOn))
        return { status: 1, stdout: "" };
      if (cmd === "git" && args[0] === "status")
        return { status: 0, stdout: answers.status ?? "" };
      if (cmd === "git" && args[0] === "branch")
        return { status: 0, stdout: `${answers.branch ?? "main"}\n` };
      if (cmd === "git" && args[0] === "rev-parse")
        return { status: answers.tagExists ? 0 : 1, stdout: "" };
      return { status: 0, stdout: "" };
    },
    sha256: (path) => `hash-of-${path}`,
    writeFile: (path, text) => {
      written[path] = text;
    },
    log: (line) => lines.push(line),
    releaseNotes: () => "notes",
  };
  const line = (c: Call) => [c.cmd, ...c.args].join(" ");
  return { deps, calls, lines, written, line };
}

test("publish refuses a tree with uncommitted changes", () => {
  const s = standIn({ status: " M src/cli.ts\n" });
  expect(publishRelease({ version: "0.1.0", dryRun: false }, s.deps)).toBe(1);
  expect(s.lines.join("\n")).toContain("not clean");
  expect(s.calls.some((c) => c.cmd === "gh")).toBe(false);
  expect(s.calls.some((c) => c.args[0] === "tag")).toBe(false);
  expect(s.calls.some((c) => c.args.includes("check"))).toBe(false);
});

test("publish refuses any branch other than main", () => {
  const s = standIn({ branch: "fleet/cmd/P1.T1" });
  expect(publishRelease({ version: "0.1.0", dryRun: false }, s.deps)).toBe(1);
  expect(s.lines.join("\n")).toContain("fleet/cmd/P1.T1");
  expect(s.calls.map(s.line)).toEqual([
    "git status --porcelain",
    "git branch --show-current",
  ]);
});

const UI = "layouts mods themes assets ui-history.json";
const STEPS = [
  "git status --porcelain",
  "git branch --show-current",
  "git rev-parse --quiet --verify refs/tags/v0.1.0",
  "bun run check",
  "bun run verify:sectors",
  "bun run release",
  "bun run release:verify",
  `tar -a -c -f dist/fleetctl-windows-x64.zip -C dist fleetctl-windows-x64.exe ${UI}`,
  `tar -a -c -f dist/fleetctl-macos-arm64.tar.gz -C dist fleetctl-macos-arm64 ${UI}`,
  "git tag -a v0.1.0 -m FleetCommand v0.1.0",
  "git push origin refs/tags/v0.1.0",
  "gh release create v0.1.0 --verify-tag --prerelease --title FleetCommand v0.1.0 --notes-file dist/release-notes.md dist/fleetctl-windows-x64.zip dist/fleetctl-macos-arm64.tar.gz dist/SHA256SUMS",
];

test("publish runs every step in order and packs macOS and Windows only", () => {
  const s = standIn();
  expect(publishRelease({ version: "0.1.0", dryRun: false }, s.deps)).toBe(0);
  expect(s.calls.map(s.line)).toEqual(STEPS);
  expect(s.calls.map(s.line).join("\n")).not.toContain("linux");
});

test("publish writes a SHA-256 checksum line for each archive", () => {
  const s = standIn();
  publishRelease({ version: "0.1.0", dryRun: false }, s.deps);
  expect(s.written["dist/SHA256SUMS"]).toBe(
    "hash-of-dist/fleetctl-windows-x64.zip  fleetctl-windows-x64.zip\n" +
      "hash-of-dist/fleetctl-macos-arm64.tar.gz  fleetctl-macos-arm64.tar.gz\n",
  );
  expect(s.written["dist/release-notes.md"]).toBe("notes");
});

test("publish stops at the first failing step", () => {
  const s = standIn({}, "verify:sectors");
  expect(publishRelease({ version: "0.1.0", dryRun: false }, s.deps)).toBe(1);
  expect(s.calls.map(s.line)).toEqual(STEPS.slice(0, 5));
});

test("publish refuses a version whose tag already exists", () => {
  const s = standIn({ tagExists: true });
  expect(publishRelease({ version: "0.1.0", dryRun: false }, s.deps)).toBe(1);
  expect(s.lines.join("\n")).toContain("v0.1.0 already exists");
  expect(s.calls.map(s.line)).toEqual(STEPS.slice(0, 3));
});

test("the dry run prints every command, creates no tag and never calls gh", () => {
  const s = standIn();
  expect(publishRelease({ version: "0.1.0", dryRun: true }, s.deps)).toBe(0);
  // Only the read-only questions about the tree are asked.
  expect(s.calls.map(s.line)).toEqual(STEPS.slice(0, 3));
  expect(s.written).toEqual({});
  const printed = s.lines.join("\n");
  for (const step of STEPS.slice(3)) expect(printed).toContain(step);
  expect(printed).toContain("dist/SHA256SUMS");
});

test("the release notes are this version's CHANGELOG entry", () => {
  const log =
    "# Changelog\n\n## 0.2.0\n\n- later\n\n## [0.1.0] - 2026-12-01\n\n- first\n";
  expect(changelogSection(log, "0.1.0")).toBe("- first\n");
  expect(changelogSection(log, "0.3.0")).toBeNull();
});
