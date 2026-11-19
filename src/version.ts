import { readFileSync } from "node:fs";

/** Read the version from package.json (standard APIs only, so Node works too). */
export function getVersion(): string {
  const url = new URL("../package.json", import.meta.url);
  const pkg = JSON.parse(readFileSync(url, "utf8")) as { version: string };
  return pkg.version;
}
