import { spawnSync } from "node:child_process";

/** One release artifact: a Bun compile target and the file it produces. */
export interface ReleaseTarget {
  readonly target: string;
  readonly file: string;
}

/** The release artifacts, one per supported operating system and processor. */
export const RELEASE_TARGETS: readonly ReleaseTarget[] = [
  { target: "bun-windows-x64", file: "fleetctl-windows-x64.exe" },
  { target: "bun-windows-arm64", file: "fleetctl-windows-arm64.exe" },
  { target: "bun-darwin-arm64", file: "fleetctl-macos-arm64" },
  { target: "bun-darwin-x64", file: "fleetctl-macos-x64" },
  { target: "bun-linux-x64", file: "fleetctl-linux-x64" },
  { target: "bun-linux-arm64", file: "fleetctl-linux-arm64" },
];

/**
 * The release artifact that runs on a system, from Node's `platform()` and `arch()`
 * (for example `linux` and `arm64`), or undefined when no target is built for it.
 */
export function artifactFor(
  platform: string,
  arch: string,
): ReleaseTarget | undefined {
  const os =
    platform === "win32"
      ? "windows"
      : platform === "darwin"
        ? "macos"
        : platform;
  return RELEASE_TARGETS.find((t) =>
    t.file.replace(/\.exe$/, "").endsWith(`-${os}-${arch}`),
  );
}

/**
 * The Linux release target for a machine name as `uname -m` prints it (`x86_64`, `aarch64`,
 * `arm64`), or undefined when no Linux target is built for that machine.
 */
export function linuxTargetFor(machine: string): ReleaseTarget | undefined {
  const arch: Record<string, string> = {
    x86_64: "x64",
    amd64: "x64",
    aarch64: "arm64",
    arm64: "arm64",
  };
  const a = arch[machine.trim()];
  return a === undefined ? undefined : artifactFor("linux", a);
}

/**
 * The arguments for `bun build` that compile one target into `dist/`. `build` (the commit
 * and date, see `buildLabel`) is compiled in, so `fleetctl --version` names the build.
 * `icon` goes into a Windows binary only when `host` (the building system, Node's
 * `platform()`) is Windows: Bun refuses `--windows-icon` anywhere else. A Windows binary
 * built elsewhere gets the insignia on the PC, from the `fleetctl upgrade` that installs it.
 */
export function buildArgs(
  t: ReleaseTarget,
  outDir = "dist",
  build?: string,
  icon?: string,
  host: string = process.platform,
): string[] {
  return [
    "build",
    "--compile",
    `--target=${t.target}`,
    ...(windowsIconBuilds(t, icon, host)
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

/** Whether `buildArgs` puts the icon into this target when built on `host`. */
export function windowsIconBuilds(
  t: ReleaseTarget,
  icon: string | undefined,
  host: string = process.platform,
): boolean {
  return (
    icon !== undefined && host === "win32" && t.target.startsWith("bun-windows")
  );
}

/** This checkout's short commit and today's date (UTC), for example `abc1234 2026-11-24`. */
export function buildLabel(): string {
  const r = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
    encoding: "utf8",
  });
  const commit = r.status === 0 ? r.stdout.trim() : "unknown-commit";
  return `${commit} ${new Date().toISOString().slice(0, 10)}`;
}
