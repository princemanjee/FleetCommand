import { spawnSync } from "node:child_process";

/** One release artifact: a Bun compile target and the file it produces. */
export interface ReleaseTarget {
  readonly target: string;
  readonly file: string;
}

/** The release artifacts, one per supported operating system. */
export const RELEASE_TARGETS: readonly ReleaseTarget[] = [
  { target: "bun-windows-x64", file: "fleetctl-windows-x64.exe" },
  { target: "bun-darwin-arm64", file: "fleetctl-macos-arm64" },
  { target: "bun-linux-x64", file: "fleetctl-linux-x64" },
];

/**
 * The arguments for `bun build` that compile one target into `dist/`. `build` (the commit
 * and date, see `buildLabel`) is compiled in, so `fleetctl --version` names the build.
 */
export function buildArgs(
  t: ReleaseTarget,
  outDir = "dist",
  build?: string,
  icon?: string,
): string[] {
  return [
    "build",
    "--compile",
    `--target=${t.target}`,
    ...(icon !== undefined && t.target.startsWith("bun-windows")
      ? [`--windows-icon=${icon}`]
      : []),
    ...(build === undefined
      ? []
      : ["--define", `FLEET_BUILD=${JSON.stringify(build)}`]),
    "src/cli.ts",
    "--outfile",
    `${outDir}/${t.file}`,
  ];
}

/** This checkout's short commit and today's date (UTC), for example `abc1234 2026-11-24`. */
export function buildLabel(): string {
  const r = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
    encoding: "utf8",
  });
  const commit = r.status === 0 ? r.stdout.trim() : "unknown-commit";
  return `${commit} ${new Date().toISOString().slice(0, 10)}`;
}
