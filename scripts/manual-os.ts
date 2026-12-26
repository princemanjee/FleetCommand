// node:os for the made-up fleetctl (task P24.SS3.SH1.T6): this computer answers as the made-up machine. The build in
// scripts/manual-build.ts puts this file in the place of node:os in every module, so no version of Bun and no way of
// importing can reach the real name, account or figures.
import real from "node:os";

export * from "node:os";

const said = (k: string) => process.env[`FC_MANUAL_${k}`] ?? "";
const isPc = () => said("OS") === "win32";
const GB = 1024 ** 3;
// Busy for the same share of every second: a little over 27 and 18 percent, so that both windows round the average alike
// (see freemem).
const busy = () => (isPc() ? 0.272 : 0.182);

/** The pipe this computer's private core listens on: Windows puts the real account's name in it. Only to connect. */
export const corePipe = (session: string) =>
  `\\\\.\\pipe\\herdr-core-${real.userInfo().username}-${session}.sock`;

export const hostname = () => said("HOST");
export const homedir = () => said("HOME");
export const platform = () => (isPc() ? "win32" : "darwin") as NodeJS.Platform;
export const release = () => (isPc() ? "10.0.26100" : "26.1");
export const version = () => (isPc() ? "Windows 11 Pro" : "macOS");
export const networkInterfaces = () => ({});
export const userInfo = (() => ({
  ...real.userInfo(),
  username: "demo",
  homedir: said("HOME"),
})) as unknown as typeof real.userInfo;
// A round number of cores and gigabytes, not this computer's own.
export const cpus = () =>
  Array.from({ length: 12 }, () => ({
    model: "Sample CPU",
    speed: 3000,
    times: {
      user: Date.now() * busy(),
      nice: 0,
      sys: 0,
      idle: Date.now() * (1 - busy()),
      irq: 0,
    },
  }));
export const loadavg = () => [12 * busy(), 12 * busy(), 12 * busy()];
export const totalmem = () => 32 * GB;
// A little over 66 and 59 percent in use: each window rounds the other machine's figure first, and the average of the
// two must come out the same on both.
export const freemem = () => 32 * GB * (isPc() ? 0.408 : 0.338);
export const uptime = () => (isPc() ? 3.2 : 5.4) * 86_400;

export default {
  ...real,
  hostname,
  homedir,
  platform,
  release,
  version,
  networkInterfaces,
  userInfo,
  cpus,
  loadavg,
  totalmem,
  freemem,
  uptime,
};
