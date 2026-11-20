// SSH config import (plan task 74). Parses an OpenSSH client config and lists
// the hosts it names, so `fleetctl sector import` can add them as Sectors
// through herdr-core's `machine.add`. Wildcard and negated patterns are not
// hosts. `Include` of a plain file is followed; globs are skipped. Standard
// library only; every path comes from the path module.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { joinPath, type Platform } from "./paths.ts";

export interface SshHost {
  /** The Host alias, which is also the Sector's name and the ssh target. */
  name: string;
  hostname?: string;
  user?: string;
  port?: string;
}

/** The default config file: `.ssh/config` in the home folder. */
export function defaultSshConfig(
  home: string = homedir(),
  platform: Platform = process.platform as Platform,
): string {
  return joinPath({ platform }, home, ".ssh", "config");
}

function words(value: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m = re.exec(value); m; m = re.exec(value))
    out.push((m[1] ?? m[2]) as string);
  return out;
}

/** Parse config text. Hosts come in file order, each name once. */
export function parseSshConfig(
  text: string,
  read: (include: string) => string | undefined = () => undefined,
  depth = 0,
): SshHost[] {
  const hosts: SshHost[] = [];
  let current: SshHost[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const m = /^([A-Za-z]+)(?:\s*=\s*|\s+)(.*)$/.exec(line);
    if (!m) continue;
    const key = (m[1] as string).toLowerCase();
    const value = (m[2] as string).trim();
    if (key === "host") {
      current = [];
      for (const w of words(value)) {
        if (/[*?!]/.test(w)) continue;
        const host: SshHost = { name: w };
        current.push(host);
        if (!hosts.some((h) => h.name === w)) hosts.push(host);
      }
    } else if (key === "match") {
      current = [];
    } else if (key === "include" && depth < 5) {
      for (const w of words(value)) {
        if (/[*?]/.test(w)) continue;
        const inner = read(w);
        if (inner !== undefined)
          for (const h of parseSshConfig(inner, read, depth + 1))
            if (!hosts.some((x) => x.name === h.name)) hosts.push(h);
      }
      current = [];
    } else if (key === "hostname")
      for (const h of current) h.hostname ??= words(value)[0];
    else if (key === "user")
      for (const h of current) h.user ??= words(value)[0];
    else if (key === "port")
      for (const h of current) h.port ??= words(value)[0];
  }
  return hosts;
}

/** Read and parse a config file; relative Includes start in the config's folder. */
export function readSshConfig(
  file: string,
  platform: Platform = process.platform as Platform,
): SshHost[] {
  const base = dirname(file);
  const readFile = (p: string): string | undefined => {
    try {
      return existsSync(p) ? readFileSync(p, "utf8") : undefined;
    } catch {
      return undefined;
    }
  };
  return parseSshConfig(readFileSync(file, "utf8"), (inc) =>
    readFile(
      /^([A-Za-z]:)?[\\/]/.test(inc) || inc.startsWith("~")
        ? inc.startsWith("~")
          ? joinPath({ platform }, homedir(), inc.slice(2))
          : inc
        : joinPath({ platform }, base, inc),
    ),
  );
}
