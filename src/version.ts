import pkg from "../package.json" with { type: "json" };

/** Set by the release build (`--define`): the commit and date it was built from. */
declare const FLEET_BUILD: string | undefined;

/**
 * The version, with the build it came from: `0.1.0 (abc1234 2026-11-24)` for a compiled
 * build, `0.1.0 (source checkout)` when run from source, so an old installed copy shows as
 * old. The package version comes from package.json; the JSON import and the build label are
 * both resolved when the code is bundled, so a compiled binary reads nothing from disk at run
 * time. Node supports the same import attribute.
 */
export function getVersion(): string {
  const build =
    typeof FLEET_BUILD === "string" ? FLEET_BUILD : "source checkout";
  return `${pkg.version} (${build})`;
}
