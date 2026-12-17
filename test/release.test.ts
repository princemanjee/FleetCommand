import { expect, test } from "bun:test";
import {
  changelogSection,
  type PublishDeps,
  publishRelease,
  releaseDraft,
} from "../scripts/publish-release.ts";
import {
  artifactFor,
  buildArgs,
  linuxTargetFor,
  RELEASE_TARGETS,
  windowsIconBuilds,
} from "../scripts/release-targets.ts";

test("release targets cover Windows, macOS and Linux, each on x64 and arm64", () => {
  expect(RELEASE_TARGETS.map((t) => t.target)).toEqual([
    "bun-windows-x64",
    "bun-windows-arm64",
    "bun-darwin-arm64",
    "bun-darwin-x64",
    "bun-linux-x64",
    "bun-linux-arm64",
  ]);
});

test("the release build compiles the Linux arm64 binary into dist", () => {
  const t = RELEASE_TARGETS.find((x) => x.target === "bun-linux-arm64");
  if (!t) throw new Error("no Linux arm64 target");
  expect(buildArgs(t)).toEqual([
    "build",
    "--compile",
    "--target=bun-linux-arm64",
    "src/cli.ts",
    "--outfile",
    "dist/fleetctl-linux-arm64",
  ]);
});

test("release:verify picks the artifact for the system it runs on", () => {
  expect(artifactFor("win32", "x64")?.file).toBe("fleetctl-windows-x64.exe");
  expect(artifactFor("darwin", "arm64")?.file).toBe("fleetctl-macos-arm64");
  expect(artifactFor("linux", "x64")?.file).toBe("fleetctl-linux-x64");
  expect(artifactFor("linux", "arm64")?.file).toBe("fleetctl-linux-arm64");
  expect(artifactFor("darwin", "x64")?.file).toBe("fleetctl-macos-x64");
  expect(artifactFor("win32", "arm64")?.file).toBe(
    "fleetctl-windows-arm64.exe",
  );
  expect(artifactFor("win32", "ia32")).toBeUndefined();
});

test("a Linux machine name from uname -m picks its Linux binary", () => {
  expect(linuxTargetFor("x86_64")?.file).toBe("fleetctl-linux-x64");
  expect(linuxTargetFor("aarch64")?.file).toBe("fleetctl-linux-arm64");
  expect(linuxTargetFor("arm64\n")?.file).toBe("fleetctl-linux-arm64");
  expect(linuxTargetFor("riscv64")).toBeUndefined();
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

function target(name: string) {
  const t = RELEASE_TARGETS.find((x) => x.target === name);
  if (!t) throw new Error(`no ${name} target`);
  return t;
}

test("built on Windows, a Windows binary carries the insignia icon", () => {
  const args = buildArgs(
    target("bun-windows-x64"),
    "dist",
    undefined,
    "dist/insignia.ico",
    "win32",
  );
  expect(args).toContain("--windows-icon=dist/insignia.ico");
});

test("built on the Mac or Linux, no target is given --windows-icon (Bun refuses it there)", () => {
  for (const host of ["darwin", "linux"]) {
    for (const t of RELEASE_TARGETS) {
      const args = buildArgs(t, "dist", "abc 2026-12-16", "dist/x.ico", host);
      expect(args.some((a) => a.startsWith("--windows-icon"))).toBe(false);
      expect(windowsIconBuilds(t, "dist/x.ico", host)).toBe(false);
    }
  }
});

test("a non-Windows target never gets the icon, even built on Windows", () => {
  const args = buildArgs(
    target("bun-darwin-arm64"),
    "dist",
    undefined,
    "dist/x.ico",
    "win32",
  );
  expect(args.some((a) => a.startsWith("--windows-icon"))).toBe(false);
});

type Call = { cmd: string; args: readonly string[] };

/** A stand-in for every program the publish starts: it records the call and runs nothing. */
function standIn(
  answers: {
    status?: string;
    branch?: string;
    tagExists?: boolean;
    remoteTag?: boolean;
    localMain?: string;
    originMain?: string;
  } = {},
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
      if (cmd === "git" && args[0] === "rev-parse" && args[1] === "--quiet")
        return { status: answers.tagExists ? 0 : 1, stdout: "" };
      if (cmd === "git" && args[0] === "rev-parse")
        return { status: 0, stdout: `${answers.localMain ?? "c0ffee"}\n` };
      if (cmd === "git" && args[0] === "ls-remote" && args[1] === "--tags")
        return {
          status: 0,
          stdout: answers.remoteTag ? "abc123\trefs/tags/v0.1.0\n" : "",
        };
      if (cmd === "git" && args[0] === "ls-remote")
        return {
          status: 0,
          stdout: `${answers.originMain ?? "c0ffee"}\trefs/heads/main\n`,
        };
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

test("publish refuses a version whose tag already exists on origin", () => {
  const s = standIn({ remoteTag: true });
  expect(publishRelease({ version: "0.1.0", dryRun: false }, s.deps)).toBe(1);
  expect(s.lines.join("\n")).toContain("v0.1.0 already exists on origin");
  expect(s.calls.map(s.line)).toEqual(STEPS.slice(0, 4));
});

test("publish refuses when local main is not origin's main", () => {
  const s = standIn({ localMain: "aaa111", originMain: "bbb222" });
  expect(publishRelease({ version: "0.1.0", dryRun: false }, s.deps)).toBe(1);
  expect(s.lines.join("\n")).toContain("main is not origin's main");
  expect(s.calls.map(s.line)).toEqual(STEPS.slice(0, 6));
});

test("a failure after the tag deletes the local tag, so a rerun works", () => {
  const s = standIn({}, "gh release");
  expect(publishRelease({ version: "0.1.0", dryRun: false }, s.deps)).toBe(1);
  expect(s.calls.map(s.line).slice(-2)).toEqual([
    STEPS.at(-1) as string,
    "git tag -d v0.1.0",
  ]);
  // The tag reached origin, so the owner is told how to remove it there.
  expect(s.lines.join("\n")).toContain("git push origin :refs/tags/v0.1.0");
});

test("a failed tag push deletes the local tag and leaves origin alone", () => {
  const s = standIn({}, "git push");
  expect(publishRelease({ version: "0.1.0", dryRun: false }, s.deps)).toBe(1);
  expect(s.calls.map(s.line).at(-1)).toBe("git tag -d v0.1.0");
  expect(s.lines.join("\n")).not.toContain(":refs/tags/");
});

const UI = "layouts mods themes assets ui-history.json";
const STEPS = [
  "git status --porcelain",
  "git branch --show-current",
  "git rev-parse --quiet --verify refs/tags/v0.1.0",
  "git ls-remote --tags origin refs/tags/v0.1.0",
  "git rev-parse refs/heads/main",
  "git ls-remote origin refs/heads/main",
  "bun run check",
  "bun run verify:sectors",
  "bun run release",
  "bun run release:verify",
  `tar -a -c -f dist/fleetctl-windows-x64.zip -C dist fleetctl-windows-x64.exe ${UI}`,
  `tar -a -c -f dist/fleetctl-windows-arm64.zip -C dist fleetctl-windows-arm64.exe ${UI}`,
  `tar -a -c -f dist/fleetctl-macos-arm64.tar.gz -C dist @fleetctl-macos-arm64.mtree ${UI}`,
  `tar -a -c -f dist/fleetctl-macos-x64.tar.gz -C dist @fleetctl-macos-x64.mtree ${UI}`,
  `tar -a -c -f dist/fleetctl-linux-x64.tar.gz -C dist @fleetctl-linux-x64.mtree ${UI}`,
  `tar -a -c -f dist/fleetctl-linux-arm64.tar.gz -C dist @fleetctl-linux-arm64.mtree ${UI}`,
  "git tag -a v0.1.0 -m FleetCommand v0.1.0",
  "git push origin refs/tags/v0.1.0",
  "gh release create v0.1.0 --verify-tag --prerelease --title FleetCommand v0.1.0 --notes-file dist/release-notes.md dist/fleetctl-windows-x64.zip dist/fleetctl-windows-arm64.zip dist/fleetctl-macos-arm64.tar.gz dist/fleetctl-macos-x64.tar.gz dist/fleetctl-linux-x64.tar.gz dist/fleetctl-linux-arm64.tar.gz dist/SHA256SUMS",
];

test("publish runs every step in order and packs macOS, Windows and Linux", () => {
  const s = standIn();
  expect(publishRelease({ version: "0.1.0", dryRun: false }, s.deps)).toBe(0);
  expect(s.calls.map(s.line)).toEqual(STEPS);
});

test("publish writes a SHA-256 checksum line for each archive", () => {
  const s = standIn();
  publishRelease({ version: "0.1.0", dryRun: false }, s.deps);
  expect(s.written["dist/SHA256SUMS"]).toBe(
    "hash-of-dist/fleetctl-windows-x64.zip  fleetctl-windows-x64.zip\n" +
      "hash-of-dist/fleetctl-windows-arm64.zip  fleetctl-windows-arm64.zip\n" +
      "hash-of-dist/fleetctl-macos-arm64.tar.gz  fleetctl-macos-arm64.tar.gz\n" +
      "hash-of-dist/fleetctl-macos-x64.tar.gz  fleetctl-macos-x64.tar.gz\n" +
      "hash-of-dist/fleetctl-linux-x64.tar.gz  fleetctl-linux-x64.tar.gz\n" +
      "hash-of-dist/fleetctl-linux-arm64.tar.gz  fleetctl-linux-arm64.tar.gz\n",
  );
  expect(s.written["dist/release-notes.md"]).toBe("notes");
});

test("publish stops at the first failing step", () => {
  const s = standIn({}, "verify:sectors");
  expect(publishRelease({ version: "0.1.0", dryRun: false }, s.deps)).toBe(1);
  expect(s.calls.map(s.line)).toEqual(STEPS.slice(0, 8));
});

test("the macOS and Linux binaries are packed with mode 0755, whatever this machine's file modes", () => {
  const s = standIn();
  publishRelease({ version: "0.1.0", dryRun: false }, s.deps);
  for (const bin of [
    "fleetctl-macos-arm64",
    "fleetctl-macos-x64",
    "fleetctl-linux-x64",
    "fleetctl-linux-arm64",
  ]) {
    expect(s.written[`dist/${bin}.mtree`]).toBe(
      `#mtree\n${bin} type=file mode=0755 contents=${bin}\n`,
    );
    const tar = s.calls.find((c) => c.args.includes(`dist/${bin}.tar.gz`));
    expect(tar?.args).toContain(`@${bin}.mtree`);
    expect(tar?.args).not.toContain(bin);
  }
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
  // Only the read-only questions about the tree, the tag and origin are asked.
  expect(s.calls.map(s.line)).toEqual(STEPS.slice(0, 6));
  expect(s.written).toEqual({});
  const printed = s.lines.join("\n");
  for (const step of STEPS.slice(6)) expect(printed).toContain(step);
  expect(printed).toContain("dist/SHA256SUMS");
});

test("the release notes are this version's CHANGELOG entry", () => {
  const log =
    "# Changelog\n\n## 0.2.0\n\n- later\n\n## [0.1.0] - 2026-12-01\n\n- first\n";
  expect(changelogSection(log, "0.1.0")).toBe("- first\n");
  expect(changelogSection(log, "0.3.0")).toBeNull();
});

test("a staged release builds and packs from any branch and never tags, pushes or calls gh", () => {
  const s = standIn({ branch: "fleet/cmd/P1.T1" });
  expect(
    publishRelease({ version: "0.1.0", dryRun: false, stage: true }, s.deps),
  ).toBe(0);
  expect(s.calls.map(s.line)).toEqual([
    "git status --porcelain",
    "git rev-parse --quiet --verify refs/tags/v0.1.0",
    "git ls-remote --tags origin refs/tags/v0.1.0",
    "bun run check",
    ...STEPS.slice(8, 16),
  ]);
  expect(s.calls.some((c) => c.cmd === "gh")).toBe(false);
  expect(s.calls.some((c) => c.args[0] === "tag" || c.args[0] === "push")).toBe(
    false,
  );
  expect(Object.keys(s.written)).toContain("dist/SHA256SUMS");
  expect(s.written["dist/release-notes.md"]).toBe("notes");
  const draft = s.written["dist/release-draft.md"] ?? "";
  expect(draft).toContain("FleetCommand v0.1.0 (draft, not published)");
  expect(draft).toContain("notes");
  expect(draft).toContain("- fleetctl-linux-arm64.tar.gz");
  expect(draft).toContain("bun run release:publish");
  expect(s.lines.at(-1)).toContain("nothing was tagged, pushed or published");
});

test("a staged release still refuses a dirty tree and a version already tagged", () => {
  const dirty = standIn({ status: " M src/cli.ts\n" });
  expect(
    publishRelease(
      { version: "0.1.0", dryRun: false, stage: true },
      dirty.deps,
    ),
  ).toBe(1);
  const tagged = standIn({ remoteTag: true });
  expect(
    publishRelease(
      { version: "0.1.0", dryRun: false, stage: true },
      tagged.deps,
    ),
  ).toBe(1);
  expect(tagged.lines.join("\n")).toContain("already exists on origin");
  expect(tagged.calls.some((c) => c.args.includes("check"))).toBe(false);
});

test("the draft release text lists every archive and the checksums", () => {
  const d = releaseDraft("0.10.2", "- a change\n", ["a.zip", "b.tar.gz"]);
  expect(d.split("\n")).toEqual(
    expect.arrayContaining([
      "Tag: v0.10.2 (pre-release)",
      "- a.zip",
      "- b.tar.gz",
      "- SHA256SUMS",
      "- a change",
    ]),
  );
});

test("the draft release text gives install steps for Windows, macOS and Linux", () => {
  const d = releaseDraft("0.10.2", "", ["x"]);
  expect(d).toContain('fleetctl-windows-x64.exe" upgrade --to');
  expect(d).toContain(
    "~/fleetctl-release/fleetctl-macos-arm64 upgrade --to ~/.local/bin/fleetctl",
  );
  expect(d).toContain("`linux-x64` or `linux-arm64`");
});
