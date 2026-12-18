// Task P10.SS1.SH1.T132: the Fleet Admiral, team chat 18 Dec 17:17Z: "why do chat messages keep getting erased or
// showing no messages for first mate?" The PC's FleetCommand ledger held all 83 chat messages, yet the PC window
// showed none of the First Mate's. FleetView read this machine's ledger with the app's readTextFile, which reads at
// most 1 MiB (gpui-kit.d.ts), and fell back to the app's fs, which reads only inside the home folder: the PC's
// spacedocks live on W:, outside it. The PC ledger passed 1 MiB at 11:56Z that day (1,109,285 bytes at 17:22Z), so
// from then on the chat got a cut file (the newest records missing) or nothing.
// Now a local ledger that was not read whole is read through fleetctl (`screen events`, every message whole), as
// another machine's copy already was.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { extractFleetFlag } from "../src/fleets.ts";
import { ledgerPath, makeRecord } from "../src/ledger.ts";
import { say } from "../src/mailbox.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { runScreenCommand } from "../src/screen-helpers.ts";
import { getVersion } from "../src/version.ts";
import {
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setReadTextFileHandler,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const MiB = 1024 * 1024;

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;

describe("T132: a local ledger over the app's 1 MiB read still shows every message", () => {
  let tmp = "";
  let repo = "";
  let file = "";
  let lib: Any;
  const calls: string[][] = [];

  beforeAll(async () => {
    tmp = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t132-")));
    repo = joinPath(p, tmp, "FleetCommand");
    spawnSync("git", ["init", "-q", repo]);
    await commission(repo);
    await say(repo, "ty", "first-mate", "first line, 27 Nov");
    file = ledgerPath(repo);
    // 1.2 MiB of other records (landing steps, as on the PC), then today's messages at the end.
    const lines: string[] = [];
    for (let i = 0; i < 5000; i++)
      lines.push(
        JSON.stringify(
          makeRecord({
            kind: "land.step",
            actor: "fleetctl",
            data: { step: i, line: "x".repeat(160) },
          }),
        ),
      );
    appendFileSync(file, `${lines.join("\n")}\n`);
    await say(repo, "ty", "all", "why do chat messages keep getting erased");
    await say(repo, "first-mate", "admiral", "Looking now, Fleet Admiral.");
    lib = await import(
      pathToFileURL(
        joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "lib.js"),
      ).href
    );
  });
  afterAll(() => {
    resetReadTextFileHandler();
    rmSync(tmp, { recursive: true, force: true });
  });
  afterEach(() => resetReadTextFileHandler());

  const fleet = () => {
    const V = getVersion();
    lib.clearSpacedockCache();
    resetSharedStore();
    calls.length = 0;
    setExecHandler(async (_c, args = []) => {
      calls.push([...args]);
      const ok = (o: unknown) => ({
        code: 0,
        stdout: JSON.stringify(o),
        stderr: "",
      });
      if (args[0] === "fleet")
        return ok({
          fleets: [
            {
              name: "local",
              local: true,
              version: V,
              reachable: true,
              compatible: true,
            },
          ],
        });
      const x = extractFleetFlag(args);
      if (x.fleet === undefined && x.rest[0] === "spacedock")
        return ok([{ name: "FleetCommand", path: repo }]);
      if (
        x.fleet === undefined &&
        x.rest[0] === "screen" &&
        x.rest[1] === "events"
      ) {
        const out: string[] = [];
        const code = await runScreenCommand(
          x.rest.slice(1),
          (l) => out.push(l),
          () => {},
        );
        return { code, stdout: out.join("\n"), stderr: "" };
      }
      return ok([]);
    });
  };
  const localSlug = async () => {
    const groups = await lib.listSpacedockGroups();
    const sd = groups
      .flatMap((g: Any) => g.spacedocks)
      .find((s: Any) => s.name === "FleetCommand");
    expect(sd).toBeDefined();
    return sd.slug as string;
  };
  const texts = (events: Any[]) =>
    events.filter((e) => e.type === "message").map((e) => e.text);
  const WANT = [
    "first line, 27 Nov",
    "why do chat messages keep getting erased",
    "Looking now, Fleet Admiral.",
  ];

  it("the ledger really is over 1 MiB", async () => {
    expect((await readFile(file)).length).toBeGreaterThan(MiB);
  });

  it("the app's read stops at 1 MiB on a line end: the newest messages still show", async () => {
    fleet();
    // What readTextFile hands back at its cap: the first 1 MiB, here cut at a line end, so it looks whole.
    setReadTextFileHandler(async (path) => {
      const buf = await readFile(path).catch(() => null);
      if (buf === null) return null;
      if (path.replace(/\\/g, "/") !== file.replace(/\\/g, "/"))
        return buf.toString("utf8");
      const head = buf.subarray(0, MiB).toString("utf8");
      return head.slice(0, head.lastIndexOf("\n") + 1);
    });
    expect(texts(await lib.loadEvents(await localSlug()))).toEqual(WANT);
    expect(
      calls.some((a) => a.includes("screen") && a.includes("events")),
    ).toBe(true);
  });

  it("no ledger yet (the app answers null, its word for absent): no records and no fleetctl call", async () => {
    fleet();
    setReadTextFileHandler(async (path) =>
      path.replace(/\\/g, "/") === file.replace(/\\/g, "/")
        ? null
        : readFile(path, "utf8").catch(() => null),
    );
    expect(texts(await lib.loadEvents(await localSlug()))).toEqual([]);
    expect(
      calls.some((a) => a.includes("screen") && a.includes("events")),
    ).toBe(false);
  });

  it("the app refuses the file: every message still shows", async () => {
    fleet();
    setReadTextFileHandler(async (path) => {
      if (path.replace(/\\/g, "/") === file.replace(/\\/g, "/"))
        throw new Error("file is larger than 1 MiB");
      return readFile(path, "utf8").catch(() => null);
    });
    expect(texts(await lib.loadEvents(await localSlug()))).toEqual(WANT);
  });

  it("a small ledger is still read straight from the file (no fleetctl call)", async () => {
    const small = joinPath(p, tmp, "Small");
    spawnSync("git", ["init", "-q", small]);
    await commission(small);
    await say(small, "ty", "all", "hello");
    const V = getVersion();
    lib.clearSpacedockCache();
    resetSharedStore();
    calls.length = 0;
    setExecHandler(async (_c, args = []) => {
      calls.push([...args]);
      const ok = (o: unknown) => ({
        code: 0,
        stdout: JSON.stringify(o),
        stderr: "",
      });
      if (args[0] === "fleet")
        return ok({
          fleets: [
            {
              name: "local",
              local: true,
              version: V,
              reachable: true,
              compatible: true,
            },
          ],
        });
      if (args[0] === "spacedock") return ok([{ name: "Small", path: small }]);
      return ok([]);
    });
    const groups = await lib.listSpacedockGroups();
    const sd = groups
      .flatMap((g: Any) => g.spacedocks)
      .find((s: Any) => s.name === "Small");
    expect(texts(await lib.loadEvents(sd.slug))).toEqual(["hello"]);
    expect(
      calls.some((a) => a.includes("screen") && a.includes("events")),
    ).toBe(false);
  });
});
