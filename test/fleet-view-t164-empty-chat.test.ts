// Task P10.SS1.SH1.T164, the supervisor's message 0002: the owner, 19 Dec 12:09 on the PC, "why i smy chat window
// empty again?". The PC's FleetCommand ledger (2.9 MB, on W:, outside the home folder) held the lines; the window
// reads a ledger it cannot read whole through `fleetctl screen events`, and a failed or timed-out read gave [] and an
// empty chat over the lines it had (the PC window had restarted at 12:08:32, its fleetctl calls queued behind the
// screens' reads of ten machines). Now a failed read leaves the last read that worked, and the first read of a
// spacedock starts at once.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { extractFleetFlag } from "../src/fleets.ts";
import { ledgerPath, makeRecord } from "../src/ledger.ts";
import { runMailboxCommand, say } from "../src/mailbox.ts";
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

describe("T164: a failed read of a big ledger never empties the chat", () => {
  let tmp = "";
  let repo = "";
  let file = "";
  let lib: Any;
  let fail = false;
  const calls: string[][] = [];

  beforeAll(async () => {
    tmp = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t164-empty-")));
    repo = joinPath(p, tmp, "FleetCommand");
    spawnSync("git", ["init", "-q", repo]);
    await commission(repo);
    file = ledgerPath(repo);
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
    await say(repo, "ty", "first-mate", "I Need A status update.");
    await say(repo, "first-mate", "admiral", "All green, Fleet Admiral.");
    lib = await import(
      pathToFileURL(
        joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "lib.js"),
      ).href
    );
    // The app refuses a file over 1 MiB outside the home folder, as on the PC's W:.
    setReadTextFileHandler(async (path) => {
      if (path.replace(/\\/g, "/") === file.replace(/\\/g, "/"))
        throw new Error("file is larger than 1 MiB");
      return readFile(path, "utf8").catch(() => null);
    });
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
      if (x.fleet === undefined && x.rest[0] === "say") {
        const out: string[] = [];
        const code = await runMailboxCommand("say", x.rest.slice(1), {
          out: (l) => out.push(l),
          err: () => {},
        });
        return { code, stdout: out.join("\n"), stderr: "" };
      }
      if (
        x.fleet === undefined &&
        x.rest[0] === "screen" &&
        x.rest[1] === "events"
      ) {
        // A read that times out behind the screens' reads, as on the PC.
        if (fail)
          return {
            code: 124,
            stdout: "",
            stderr: "fleetctl timed out after 60000 ms",
          };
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
  });
  afterAll(() => {
    resetReadTextFileHandler();
    rmSync(tmp, { recursive: true, force: true });
  });
  afterEach(() => {
    fail = false;
  });
  const slugOf = async () =>
    (await lib.listSpacedockGroups())
      .flatMap((g: Any) => g.spacedocks)
      .find((s: Any) => s.name === "FleetCommand").slug as string;
  const texts = (events: Any[]) =>
    events.filter((e) => e.type === "message").map((e) => e.text);

  it("the ledger is over 1 MiB, so it is read through fleetctl", async () => {
    expect((await readFile(file)).length).toBeGreaterThan(MiB);
    expect(texts(await lib.loadEvents(await slugOf()))).toEqual([
      "I Need A status update.",
      "All green, Fleet Admiral.",
    ]);
    expect(
      calls.some((a) => a.includes("screen") && a.includes("events")),
    ).toBe(true);
  });

  it("a later read that fails (timed out) leaves the lines on screen, not an empty chat", async () => {
    const slug = await slugOf();
    // A line sent from the window drops its kept reads, so the next read really runs, and fails.
    expect((await lib.say(slug, "first-mate", "and the PC?")).ok).toBe(true);
    fail = true;
    const before = calls.length;
    expect(texts(await lib.loadEvents(slug))).toEqual([
      "I Need A status update.",
      "All green, Fleet Admiral.",
    ]);
    expect(
      calls
        .slice(before)
        .some((a) => a.includes("screen") && a.includes("events")),
    ).toBe(true);
    // And the merged conversation the chat draws from shows them too; it reads the chat-only file (task
    // P10.SS1.SH1.T176), so it already has the line just sent, fleetctl failing or not.
    const { loadConversation } = await import(
      pathToFileURL(
        joinPath(
          p,
          import.meta.dir,
          "..",
          "mods",
          "fleet-view",
          "conversation.js",
        ),
      ).href
    );
    expect(texts((await loadConversation(slug)).events)).toEqual([
      "I Need A status update.",
      "All green, Fleet Admiral.",
      "and the PC?",
    ]);
  });

  it("once a read works again it is what shows (a new line appears)", async () => {
    const slug = await slugOf();
    expect((await lib.say(slug, "first-mate", "still there?")).ok).toBe(true);
    expect(texts(await lib.loadEvents(slug)).slice(-2)).toEqual([
      "and the PC?",
      "still there?",
    ]);
  });
});
