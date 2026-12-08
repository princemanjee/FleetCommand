// Task P8.SS1.SH1.T81: with a watcher now running on the PC, a check run caught the running fleet's
// `usage-cache.json.<pid>.tmp` between its write and its rename, and the real-fleet-home guard failed the run as
// if a test had written it. A live file's temporary sibling is the running fleet's too; any other file still counts.
import { expect, test } from "bun:test";
import { isLiveFile } from "./preload.ts";

test("a live file and its temporary sibling are the running fleet's; other files are compared", () => {
  expect(isLiveFile("usage-cache.json")).toBe(true);
  expect(isLiveFile("usage-cache.json.5416.tmp")).toBe(true);
  expect(isLiveFile("settings.json")).toBe(false);
  expect(isLiveFile("settings.json.12.tmp")).toBe(false);
  expect(isLiveFile("usage-cacheXjson.1.tmp")).toBe(false);
});
