import pkg from "../package.json" with { type: "json" };

/**
 * The version comes from package.json. The JSON import is resolved when the
 * code is bundled, so a compiled binary carries it and reads nothing from
 * disk at run time. Node supports the same import attribute.
 */
export function getVersion(): string {
  return pkg.version;
}
