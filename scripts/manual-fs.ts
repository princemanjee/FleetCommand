// node:fs for the made-up fleetctl (task P24.SS3.SH1.T6): the same, but the disk is a made-up one of a terabyte, a
// little over half full. See scripts/manual-os.ts.
import real from "node:fs";

export * from "node:fs";

const blocks = 1e12 / 4096;
export const statfsSync = (() => ({
  bsize: 4096,
  blocks,
  bfree: blocks * 0.42,
  bavail: blocks * 0.42,
})) as unknown as typeof real.statfsSync;

export default { ...real, statfsSync };
