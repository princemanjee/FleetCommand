import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { RELEASE_TARGETS, type ReleaseTarget } from "./release-targets.ts";

// `bun run release:publish [--dry-run]`: publish a FleetCommand release from this machine. No
// hosted runs; the owner's machine builds and uploads (decision D27: macOS, Windows and Linux).
// `bun run release:stage` builds and packs the same files and writes a draft release text, from
// any branch, and stops before the tag: nothing is tagged, pushed or published.

/** The targets a release publishes: every build, macOS, Windows and Linux (D27; D22 left Linux out of 0.1.0). */
export const PUBLISHED_TARGETS: readonly ReleaseTarget[] = RELEASE_TARGETS;

/** The UI package `bun run release` puts beside the binaries; every archive carries it. */
export const UI_PACKAGE = [
  "layouts",
  "mods",
  "themes",
  "assets",
  "ui-history.json",
] as const;

export const CHECKSUMS = "dist/SHA256SUMS";
export const NOTES = "dist/release-notes.md";
export const DRAFT = "dist/release-draft.md";

/** The archive for one target: a zip for Windows, a gzipped tar for macOS and Linux. */
export function archiveName(file: string): string {
  const base = file.replace(/\.exe$/, "");
  return file.endsWith(".exe") ? `${base}.zip` : `${base}.tar.gz`;
}

/** The programs and files the publish touches, so a test can stand in for all of them. */
export interface PublishDeps {
  /** Start a program from an argument list (never a shell string) and wait for it. */
  run(cmd: string, args: readonly string[]): { status: number; stdout: string };
  sha256(path: string): string;
  writeFile(path: string, text: string): void;
  log(line: string): void;
  /** The release's notes: this version's CHANGELOG entry, or a plain line. */
  releaseNotes(): string;
}

export interface PublishOptions {
  version: string;
  dryRun: boolean;
  /** Build, pack and write the draft only: any branch, no tag, no push, no GitHub release. */
  stage?: boolean;
}

/** The draft release text a staged release leaves for the owner: title, notes, files and the publish command. */
export function releaseDraft(
  version: string,
  notes: string,
  archives: readonly string[],
): string {
  const tag = `v${version}`;
  return [
    `# FleetCommand ${tag} (draft, not published)`,
    "",
    `Title: FleetCommand ${tag}`,
    `Tag: ${tag} (pre-release)`,
    "",
    "## Notes",
    "",
    notes.trim(),
    "",
    "## Install",
    "",
    "Download your system's archive and `SHA256SUMS` into one folder and check the archive against its line in `SHA256SUMS`. Each archive holds `fleetctl` and the FleetView package; its own `upgrade` places `fleetctl` and installs FleetView.",
    "",
    "Windows x64, or Windows on ARM with `windows-arm64` in place of `windows-x64` (PowerShell):",
    "",
    "```powershell",
    "Expand-Archive fleetctl-windows-x64.zip -DestinationPath $HOME\\fleetctl-release",
    '& "$HOME\\fleetctl-release\\fleetctl-windows-x64.exe" upgrade --to "$env:LOCALAPPDATA\\Programs\\fleetctl\\fleetctl.exe"',
    "```",
    "",
    "macOS on Apple silicon; an Intel Mac and Linux the same with `macos-x64`, `linux-x64` or `linux-arm64` in place of `macos-arm64`:",
    "",
    "```sh",
    "mkdir -p ~/fleetctl-release ~/.local/bin",
    "tar -xzf fleetctl-macos-arm64.tar.gz -C ~/fleetctl-release",
    "~/fleetctl-release/fleetctl-macos-arm64 upgrade --to ~/.local/bin/fleetctl",
    "```",
    "",
    "Then `fleetctl --version` and `fleetctl doctor`. FleetView runs in Herdr, and `fleetctl` needs herdr-core (`hc`): the one-line installer in the Installation Guide installs both. A Mac browser download needs the Gatekeeper step in the Installation Guide (the binary is ad hoc signed, decision D24).",
    "",
    "## Files",
    "",
    ...archives.map((a) => `- ${a}`),
    `- SHA256SUMS`,
    "",
    "## To publish (the owner's call)",
    "",
    "From a clean `main` that matches origin's `main`, on the owner's go:",
    "",
    "```",
    "bun run release:publish",
    "```",
    "",
  ].join("\n");
}

type Step =
  | { kind: "run"; cmd: string; args: string[] }
  | { kind: "write"; path: string; text: () => string };

/**
 * Publish a release and return the exit code. Refuses unless the tree is clean, on `main`, the
 * same as origin's `main`, and the tag is new here and on origin; then checks, builds, packs
 * (the macOS and Linux binaries with mode 0755), writes checksums, tags and creates the GitHub
 * pre-release, stopping at the first failure. A failure after the tag deletes the local tag.
 * A dry run asks only the read-only questions and prints every other command.
 */
export function publishRelease(
  opts: PublishOptions,
  deps: PublishDeps,
): number {
  const status = deps.run("git", ["status", "--porcelain"]);
  if (status.status !== 0 || status.stdout.trim() !== "") {
    deps.log("publish refused: the working tree is not clean");
    return 1;
  }
  const stage = opts.stage === true;
  if (!stage) {
    const branch = deps.run("git", ["branch", "--show-current"]).stdout.trim();
    if (branch !== "main") {
      deps.log(
        `publish refused: on branch ${branch || "(detached HEAD)"}, not main`,
      );
      return 1;
    }
  }
  const tag = `v${opts.version}`;
  const tagRef = `refs/tags/${tag}`;
  if (
    deps.run("git", ["rev-parse", "--quiet", "--verify", tagRef]).status === 0
  ) {
    deps.log(`publish refused: the tag ${tag} already exists`);
    return 1;
  }
  // Origin is asked directly (ls-remote), so nothing is fetched and a dry run changes nothing.
  const remoteTag = deps.run("git", ["ls-remote", "--tags", "origin", tagRef]);
  if (remoteTag.status !== 0) {
    deps.log("publish refused: could not ask origin for its tags");
    return 1;
  }
  if (remoteTag.stdout.trim() !== "") {
    deps.log(`publish refused: the tag ${tag} already exists on origin`);
    return 1;
  }
  // A staged release is built from the task branch; only a publish must come from origin's main.
  if (!stage) {
    const localMain = deps.run("git", ["rev-parse", "refs/heads/main"]);
    const originMain = deps.run("git", [
      "ls-remote",
      "origin",
      "refs/heads/main",
    ]);
    const originSha = originMain.stdout.trim().split(/\s+/)[0] ?? "";
    if (
      localMain.status !== 0 ||
      originMain.status !== 0 ||
      originSha === "" ||
      localMain.stdout.trim() !== originSha
    ) {
      deps.log(
        "publish refused: local main is not origin's main; pull or push first",
      );
      return 1;
    }
  }

  const archives = PUBLISHED_TARGETS.map((t) => ({
    file: t.file,
    archive: archiveName(t.file),
  }));
  const title = `FleetCommand ${tag}`;
  const steps: Step[] = [
    { kind: "run", cmd: "bun", args: ["run", "check"] },
    // Every paired Sector's check is the publish gate; a staged release is proved by installing it.
    ...(stage
      ? []
      : [
          {
            kind: "run",
            cmd: "bun",
            args: ["run", "verify:sectors"],
          } satisfies Step,
        ]),
    { kind: "run", cmd: "bun", args: ["run", "release"] },
    { kind: "run", cmd: "bun", args: ["run", "release:verify"] },
    ...archives.flatMap((a): Step[] => {
      const tar = (entry: string): Step => ({
        kind: "run",
        cmd: "tar",
        args: [
          "-a",
          "-c",
          "-f",
          `dist/${a.archive}`,
          "-C",
          "dist",
          entry,
          ...UI_PACKAGE,
        ],
      });
      if (a.file.endsWith(".exe")) return [tar(a.file)];
      // A file packed on Windows carries no executable bit, so a macOS or Linux binary goes in
      // through an mtree manifest that sets its mode to 0755 (bsdtar reads `@manifest` as entries).
      const manifest = `${a.file}.mtree`;
      return [
        {
          kind: "write",
          path: `dist/${manifest}`,
          text: () =>
            `#mtree\n${a.file} type=file mode=0755 contents=${a.file}\n`,
        },
        tar(`@${manifest}`),
      ];
    }),
    {
      kind: "write",
      path: CHECKSUMS,
      text: () =>
        archives
          .map((a) => `${deps.sha256(`dist/${a.archive}`)}  ${a.archive}\n`)
          .join(""),
    },
    { kind: "write", path: NOTES, text: () => deps.releaseNotes() },
    ...(stage
      ? [
          {
            kind: "write",
            path: DRAFT,
            text: () =>
              releaseDraft(
                opts.version,
                deps.releaseNotes(),
                archives.map((a) => a.archive),
              ),
          } satisfies Step,
        ]
      : []),
  ];
  if (!stage)
    steps.push(
      { kind: "run", cmd: "git", args: ["tag", "-a", tag, "-m", title] },
      { kind: "run", cmd: "git", args: ["push", "origin", tagRef] },
      {
        kind: "run",
        cmd: "gh",
        args: [
          "release",
          "create",
          tag,
          "--verify-tag",
          "--prerelease",
          "--title",
          title,
          "--notes-file",
          NOTES,
          ...archives.map((a) => `dist/${a.archive}`),
          CHECKSUMS,
        ],
      },
    );

  let tagged = false;
  let pushed = false;
  for (const step of steps) {
    const shown =
      step.kind === "run"
        ? [step.cmd, ...step.args].join(" ")
        : `write ${step.path}`;
    if (opts.dryRun) {
      deps.log(`would run: ${shown}`);
      continue;
    }
    deps.log(`> ${shown}`);
    if (step.kind === "write") {
      deps.writeFile(step.path, step.text());
      continue;
    }
    if (deps.run(step.cmd, step.args).status !== 0) {
      deps.log(`publish stopped: ${shown} failed`);
      // A local tag left behind would refuse the rerun, so it goes; a pushed one is the owner's.
      if (tagged) {
        deps.run("git", ["tag", "-d", tag]);
        deps.log(`deleted the local tag ${tag} so a rerun can make it again`);
      }
      if (pushed)
        deps.log(
          `the tag ${tag} is on origin; remove it there before a rerun: git push origin :${tagRef}`,
        );
      return 1;
    }
    if (step.cmd === "git" && step.args[0] === "tag") tagged = true;
    if (step.cmd === "git" && step.args[0] === "push") pushed = true;
  }
  deps.log(
    opts.dryRun
      ? `dry run: nothing was built, tagged or published for ${tag}`
      : stage
        ? `staged ${tag} in dist/ (draft text: ${DRAFT}); nothing was tagged, pushed or published`
        : `published ${tag} as a pre-release`,
  );
  return 0;
}

/** This version's section of CHANGELOG.md (`## 0.1.0` or `## [0.1.0]`), if there is one. */
export function changelogSection(text: string, version: string): string | null {
  const lines = text.split(/\r?\n/);
  const head = new RegExp(
    `^##\\s+\\[?v?${version.replace(/\./g, "\\.")}\\]?(\\s|$)`,
  );
  const start = lines.findIndex((l) => head.test(l));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  return `${lines
    .slice(start + 1, end)
    .join("\n")
    .trim()}\n`;
}

if (import.meta.main) {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    version: string;
  };
  const deps: PublishDeps = {
    run(cmd, args) {
      // Bun runs the scripts with the Bun that runs this one. On Windows the system tar (bsdtar)
      // is named, since a GNU tar earlier on PATH (Git Bash) cannot write a zip.
      const program =
        cmd === "bun"
          ? process.execPath
          : cmd === "tar" && process.platform === "win32"
            ? `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\tar.exe`
            : cmd;
      const query =
        cmd === "git" &&
        ["status", "branch", "rev-parse", "ls-remote"].includes(args[0] ?? "");
      const r = spawnSync(program, args, {
        encoding: "utf8",
        stdio: query ? ["ignore", "pipe", "inherit"] : "inherit",
      });
      return { status: r.status ?? 1, stdout: r.stdout ?? "" };
    },
    sha256: (path) =>
      createHash("sha256").update(readFileSync(path)).digest("hex"),
    writeFile: (path, text) => writeFileSync(path, text),
    log: (line) => console.log(line),
    releaseNotes: () =>
      (existsSync("CHANGELOG.md") &&
        changelogSection(readFileSync("CHANGELOG.md", "utf8"), pkg.version)) ||
      `FleetCommand ${pkg.version}.\n`,
  };
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const stage = argv.includes("--stage");
  process.exit(publishRelease({ version: pkg.version, dryRun, stage }, deps));
}
