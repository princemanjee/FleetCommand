// Plan task 130 (V6, V7): the screens read events mapped from the ledger shape, for every fleet.
// Throwaway repositories only; the other fleet is simulated by running the screen command in process.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { extractFleetFlag } from "../src/fleets.ts";
import { say } from "../src/mailbox.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { runScreenCommand } from "../src/screen-helpers.ts";
import { getVersion } from "../src/version.ts";
import { resetSharedStore, setExecHandler } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };

interface Lib {
  clearSpacedockCache: () => void;
  listSpacedockGroups: () => Promise<
    Array<{ spacedocks: Array<{ slug: string; fleet: string }> }>
  >;
  loadEvents: (slug: string) => Promise<Array<Record<string, unknown>>>;
  mapLedgerEvents: (r: unknown[]) => Array<Record<string, unknown>>;
}

describe("fleet-view events come from the ledger", () => {
  let tmp = "";
  let repo = "";
  let lib: Lib;

  beforeAll(async () => {
    tmp = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-fv-ev-")));
    repo = joinPath(p, tmp, "remote-app");
    spawnSync("git", ["init", "-q", repo]);
    await commission(repo);
    await say(repo, "bob", "alice", "need review");
    await say(repo, "alice", "admiral", "Ship it?");
    lib = (await import(
      pathToFileURL(
        joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "lib.js"),
      ).href
    )) as Lib;
  });
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("V6: maps kind/actor/data to type/from/to/text and the admiral to ty", async () => {
    const lines: string[] = [];
    expect(
      runScreenCommand(
        ["events", "--root", repo],
        (l) => lines.push(l),
        () => {},
      ),
    ).toBe(0);
    const records = JSON.parse(lines.join("\n")) as unknown[];
    const ev = lib.mapLedgerEvents(records).filter((e) => e.type === "message");
    expect(ev.length).toBe(2);
    expect(ev[0]).toMatchObject({
      type: "message",
      from: "bob",
      to: "alice",
      text: "need review",
    });
    expect(ev[1]).toMatchObject({ from: "alice", to: "ty", text: "Ship it?" });
  });

  it("V7: a spacedock of another fleet is read through its fleet", async () => {
    const calls: string[][] = [];
    const V = getVersion();
    lib.clearSpacedockCache();
    resetSharedStore();
    setExecHandler(async (_c, args = []) => {
      calls.push([...args]);
      const ok = (o: unknown) => ({
        code: 0,
        stdout: JSON.stringify(o),
        stderr: "",
      });
      if (args[0] === "fleet") {
        return ok({
          fleets: [
            {
              name: "local",
              local: true,
              version: V,
              reachable: true,
              compatible: true,
            },
            {
              name: "far",
              local: false,
              version: V,
              reachable: true,
              compatible: true,
            },
          ],
        });
      }
      const x = extractFleetFlag(args);
      if (x.fleet === "far" && x.rest[0] === "spacedock")
        return ok([{ name: "remote-app", path: repo }]);
      if (x.fleet === "far" && x.rest[0] === "screen") {
        const lines: string[] = [];
        const code = await runScreenCommand(
          x.rest.slice(1),
          (l) => lines.push(l),
          () => {},
        );
        return { code, stdout: lines.join("\n"), stderr: "" };
      }
      return ok([]);
    });
    const groups = await lib.listSpacedockGroups();
    const sd = groups
      .flatMap((g) => g.spacedocks)
      .find((s) => s.fleet === "far");
    expect(sd).toBeDefined();
    const events = await lib.loadEvents(sd?.slug as string);
    expect(
      events.filter((e) => e.type === "message").map((e) => e.text),
    ).toEqual(["need review", "Ship it?"]);
    expect(
      calls.some(
        (a) =>
          a[0] === "--fleet" &&
          a[1] === "far" &&
          a.includes("screen") &&
          a.includes("events"),
      ),
    ).toBe(true);
  });
});
