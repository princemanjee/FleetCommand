// The disk every test run reads in place of the machine's own (task P30.SS1.SH1.T52): a test never
// passes or fails by how full the disk it runs on is. test/preload.ts puts it in place.
import { BYTES_PER_GB, type DiskSpaceReader } from "../src/disk-guard.ts";

export const STAND_IN_FREE_GB = 500;
export const STAND_IN_TOTAL_GB = 1000;
export const STAND_IN_VOLUME = "test-stand-in-disk";

export const standInDisk: DiskSpaceReader = (path) => ({
  path,
  volume: STAND_IN_VOLUME,
  freeBytes: STAND_IN_FREE_GB * BYTES_PER_GB,
  totalBytes: STAND_IN_TOTAL_GB * BYTES_PER_GB,
  freeGb: STAND_IN_FREE_GB,
  totalGb: STAND_IN_TOTAL_GB,
});
