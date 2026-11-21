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

/** The arguments for `bun build` that compile one target into `dist/`. */
export function buildArgs(t: ReleaseTarget, outDir = "dist"): string[] {
  return [
    "build",
    "--compile",
    `--target=${t.target}`,
    "src/cli.ts",
    "--outfile",
    `${outDir}/${t.file}`,
  ];
}
