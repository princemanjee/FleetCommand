// `fleetctl window check` on Windows (ticket G6): the way to the made-up fleet's second machine. `hc machine add --via`
// gives its command an sh line to run "there". On a Mac that is `env NAME=... sh -c`; Windows has neither, so this
// program stands there: it takes the second machine's variables from a file and runs the line under git's sh, with the
// bytes passed both ways untouched.
//   bun dev/window-check-via.ts <env.json> <line>
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { findProgram, gitShell } from "./find-program.ts";

/** The `--via` text. Windows splits it into a program and its arguments, with no shell, so each part is quoted. */
export function viaCommand(bun: string, envFile: string): string {
  return [bun, import.meta.path, envFile]
    .map((s) => `"${s.replaceAll("\\", "/")}"`)
    .join(" ");
}

if (import.meta.main) {
  const [envFile, line] = process.argv.slice(2) as [string, string];
  const theirs = JSON.parse(readFileSync(envFile, "utf8")) as Record<
    string,
    string
  >;
  // Windows takes a variable's name in any case, and PATH is often spelled "Path": the old spelling must go.
  const names = new Set(Object.keys(theirs).map((k) => k.toUpperCase()));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !names.has(k.toUpperCase())),
  );
  // Never start the second machine's core. Its line ends in `herdr-core connect`, which starts a core that is not
  // running, and on Windows a core started that way gets no FLEET_HOME: its programs then read the real fleet.
  if (theirs.HC_SESSION !== undefined) {
    const hc = findProgram("hc");
    const up =
      hc !== undefined &&
      spawnSync(hc, ["server", "status", "--json"], {
        env: { ...env, ...theirs },
        windowsHide: true,
        timeout: 30_000,
      }).status === 0;
    if (!up) {
      console.error(
        "window check: the second machine's core is not running, and it is not started from here",
      );
      process.exit(1);
    }
  }
  const sh = gitShell();
  if (!sh) {
    console.error("window check: no sh found (it comes with Git for Windows)");
    process.exit(127);
  }
  const kid = spawn(sh, ["-c", line], {
    env: { ...env, ...theirs },
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  process.stdin.pipe(kid.stdin);
  kid.stdout.pipe(process.stdout);
  kid.on("exit", (code) => process.exit(code ?? 1));
}
