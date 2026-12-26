// The fleetctl of the made-up fleet (task P24.SS3.SH1.T6): this checkout's own fleetctl, except that the machine it
// runs on answers with the made-up machine's name and system (scripts/manual-os.ts). scripts/manual-build.ts compiles it into the
// throwaway home, so no manual picture can carry this computer's name or account. It is never installed.
//
// FC_MANUAL_HOST names the machine, FC_MANUAL_OS its system (`win32` or `darwin`), FC_MANUAL_HOME its home; all come from the made-up machine's
// private herdr-core. Without them it refuses to run, so it can never answer for a real machine.
//
// Under two other kinds of name it does a job of its own:
//   claude|codex|shell <file> <state>  this program under an agent's name: shows the file's lines, says its state, waits
//   ssh [options] <machine> <line>  this program under the name ssh: the way to the second made-up machine, which is a
//                                   private core on this same computer (its environment is in ssh.json beside it)
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, hostname, release, totalmem } from "node:os";
import { basename, dirname, join } from "node:path";
import { corePipe } from "./manual-os.ts";

const argv = process.argv.slice(2);
const program = basename(process.execPath).replace(/\.exe$/i, "");
if (/^(claude|codex|shell)$/.test(program)) {
  const osc = (s: string) => process.stdout.write(`\x1b]7501;${s}\x07`);
  const state = `state=${argv[1] ?? "working"}`;
  process.stdout.write("\x1b[2J\x1b[H");
  process.stdout.write(
    readFileSync(argv[0] as string, "utf8").replaceAll("\n", "\r\n"),
  );
  if (program !== "shell") osc(state);
  await new Promise(() => {
    setInterval(() => {}, 60_000);
  });
}
if (program === "ssh") {
  const add = JSON.parse(
    readFileSync(join(dirname(process.execPath), "ssh.json"), "utf8"),
  ) as Record<string, string>;
  // ssh's own options, some with a value of their own, come before the machine's name.
  let i = 0;
  while (argv[i]?.startsWith("-"))
    i += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(argv[i] as string) ? 2 : 1;
  const line = argv.slice(i + 1).join(" ");
  // Windows has no sh of its own; Git brings one.
  const shell =
    process.platform === "win32" ? "C:\\Program Files\\Git\\bin\\sh.exe" : "sh";
  const env: Record<string, string | undefined> = { ...process.env };
  // Windows reads "Path" and "PATH" as one variable, so the old spelling goes first.
  const names = new Set(Object.keys(add).map((k) => k.toUpperCase()));
  if (process.platform === "win32")
    for (const k of Object.keys(env))
      if (names.has(k.toUpperCase())) delete env[k];
  Object.assign(env, add);
  for (const k of ["HC_SOCKET", "HC_TERMINAL_SOCKET", "HC_TERMINAL_ID"])
    delete env[k];
  const r = spawnSync(shell, ["-c", line], {
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  process.exit(r.status ?? 1);
}

// The account's name is hidden from fleetctl, which would look for its core at a pipe that is not there.
if (process.platform === "win32" && process.env.HC_SESSION)
  process.env.HC_SOCKET = corePipe(process.env.HC_SESSION);

// Settings asks which editors a machine has: the made-up machines answer the same few, not the ones installed here.
if (argv.slice(0, 3).join(" ") === "screen editor list") {
  const far = argv.includes("--ssh");
  const editor = (id: string, name: string) => ({
    id,
    name,
    kind: "terminal",
    path: id,
    args: [],
    here: !far || id === "neovim",
  });
  console.log(
    JSON.stringify({
      machine: argv[3],
      where: far ? `over SSH (${argv[3]})` : "this computer",
      remote: far,
      editors: [
        editor("neovim", "Neovim"),
        editor("vim", "Vim"),
        editor("nano", "nano"),
      ],
      choice: null,
      default: "neovim",
    }),
  );
  process.exit(0);
}

const host = process.env.FC_MANUAL_HOST;
const system = process.env.FC_MANUAL_OS;
const home = process.env.FC_MANUAL_HOME;
if (!host || !system || !home) {
  console.error("this fleetctl belongs to the made-up fleet of the manuals");
  process.exit(2);
}
// Windows gives a core's programs the account's own home again, whatever the core was started with.
process.env.HOME = home;
process.env.USERPROFILE = home;
// It asks the other made-up machine by its own full path: by name alone, Windows finds the fleetctl installed there.
process.env.FLEETCTL_REMOTE_PROGRAM = process.execPath;
if (argv[0] === "manual-check") {
  // Read through node:os, as every module does: a real name or size here means the build left something out.
  console.log(
    `made-up ${hostname()} ${homedir()} ${release()} ${totalmem() / 1024 ** 3} GB`,
  );
  process.exit(0);
}
const { main } = await import("../src/cli.ts");
process.exit(await main(argv));
