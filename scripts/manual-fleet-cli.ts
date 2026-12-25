// The fleetctl of the made-up fleet (task P24.SS3.SH1.T6): this checkout's own fleetctl, except that the machine it
// runs on answers with the made-up machine's name and system. scripts/manual-pictures.ts compiles it into the
// throwaway home, so no manual picture can carry this computer's name or account. It is never installed.
//
// FC_MANUAL_HOST names the machine, FC_MANUAL_OS its system (`win32` or `darwin`); both come from the made-up machine's
// private herdr-core. Without them it refuses to run, so it can never answer for a real machine.
//
// Two verbs of its own serve the script:
//   manual-replay <file> <state>    an agent's terminal: shows the file's lines, says its state, then waits
//   manual-via <env file> <line>    the way to the second made-up machine, a private core on this same computer
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";

const argv = process.argv.slice(2);
if (argv[0] === "manual-replay") {
  const osc = (s: string) => process.stdout.write(`\x1b]7501;${s}\x07`);
  const state = `state=${argv[2] ?? "working"}`;
  process.stdout.write("\x1b[2J\x1b[H");
  process.stdout.write(
    readFileSync(argv[1] as string, "utf8").replaceAll("\n", "\r\n"),
  );
  osc(state);
  await new Promise(() => {
    setInterval(() => {}, 60_000);
  });
}
if (argv[0] === "manual-via") {
  const add = JSON.parse(readFileSync(argv[1] as string, "utf8")) as Record<
    string,
    string
  >;
  const env: Record<string, string | undefined> = { ...process.env, ...add };
  for (const k of ["HC_SOCKET", "HC_TERMINAL_SOCKET", "HC_TERMINAL_ID"])
    delete env[k];
  const r = spawnSync("sh", ["-c", argv[2] ?? ""], {
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  process.exit(r.status ?? 1);
}

const host = process.env.FC_MANUAL_HOST;
const system = process.env.FC_MANUAL_OS;
if (!host || !system) {
  console.error("this fleetctl belongs to the made-up fleet of the manuals");
  process.exit(2);
}
const info = os.userInfo();
os.hostname = () => host;
os.userInfo = (() => ({
  ...info,
  username: "demo",
})) as unknown as typeof os.userInfo;
os.platform = () => system as NodeJS.Platform;
os.release = () => (system === "win32" ? "10.0.26100" : "26.1");
os.networkInterfaces = () => ({});
// A round number of cores and gigabytes, not this computer's own.
const cores = os.cpus();
os.cpus = () =>
  Array.from({ length: 12 }, (_, i) => ({
    ...(cores[i % cores.length] as os.CpuInfo),
    model: "Sample CPU",
  }));
const GB = 1024 ** 3;
os.totalmem = () => 32 * GB;
os.freemem = () => (system === "win32" ? 13 : 11) * GB;
os.uptime = () => (system === "win32" ? 3.2 : 5.4) * 86_400;
syncBuiltinESMExports();

const { main } = await import("../src/cli.ts");
process.exit(await main(argv));
