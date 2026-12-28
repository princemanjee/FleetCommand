// `fleetctl window check` on Windows (ticket G6): the way to the made-up fleet's second machine. `hc machine add --via`
// gives its command an sh line to run "there". On a Mac that is `env NAME=... sh -c`; Windows has neither, so this
// program stands there: it takes the second machine's variables from a file and runs the line under git's sh, with the
// bytes passed both ways untouched.
//   bun dev/window-check-via.ts <env.json> <line>
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { gitShell } from "./find-program.ts";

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
