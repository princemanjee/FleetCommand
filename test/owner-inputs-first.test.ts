// Task P30.SS1.SH1.T24: an owner's answer is written whole to disk before anything else can fail. On 23 Dec 13:54 his
// second decision answer (oi-20261223T195424439-t3u69d) stopped at "writing the backup" and its words were in no file.
// The first step is now one append to `<fleet home>/owner-inputs/first.jsonl` (`fleetctl owner-inputs first`); here
// the window's side runs against the real command in a throwaway fleet home.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import {
  listOwnerInputs,
  OWNER_INPUT_KIND,
  runOwnerInputsCommand,
} from "../src/owner-inputs.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { keepModState, setExecHandler } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modUrl = (f: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
    .href;
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const core: Any = await import(modUrl("ownerinputs.js"));
const keep: Any = await import(modUrl("ownerkeep.js"));

let tmp = "";
let repo = "";
let dir = "";
let home = "";
let oldHome: string | undefined;
let storeUp = true;
let answered: string[][] = [];

function realBackup() {
  const read = async (f: string) => readFile(f, "utf8").catch(() => null);
  return core.makeBackup({
    dir,
    read,
    write: async (f: string, text: string, expected: string | null) => {
      if ((await read(f)) !== expected) throw new Error("stale snapshot");
      writeFileSync(f, text);
    },
    mkdir: async (d: string) => {
      mkdirSync(d, { recursive: true });
    },
  });
}
const brokenBackup = () => ({
  append: async () => {
    throw new Error("the backup step threw");
  },
  readAll: async () => ({ inputs: [], receipts: [] }),
});
const hungBackup = () => ({
  append: () => new Promise(() => {}),
  readAll: () => new Promise(() => {}),
});

const firstLines = () => {
  const f = join(home, "owner-inputs", "first.jsonl");
  return existsSync(f)
    ? readFileSync(f, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
};
const ledgerIds = () =>
  readLedger(ledgerPath(repo))
    .records.filter((r) => r.kind === OWNER_INPUT_KIND)
    .map((r) => (r.data as { id: string }).id);

const WAITS = { ...keep.WAITS };
let putBack = () => {};
beforeEach(() => {
  putBack = keepModState();
  tmp = mkdtempSync(join(tmpdir(), "fc-first-"));
  repo = join(tmp, "repo");
  home = join(tmp, "home");
  dir = join(tmp, "backup");
  mkdirSync(repo);
  Bun.spawnSync(["git", "init", "-q", repo]);
  oldHome = process.env.FLEET_HOME;
  process.env.FLEET_HOME = home;
  commission(repo);
  storeUp = true;
  answered = [];
  Object.assign(keep.WAITS, WAITS);
  // The window's fleetctl: `owner-inputs` is the real command, on this test's fleet home; `answer` the store. The app's
  // exec takes no standard input (herdr.d.ts: cwd, on, timeout), so none is passed on here.
  setExecHandler(async (_cmd, args) => {
    const a = (args ?? []).map(String);
    const at = a.indexOf("owner-inputs");
    if (at >= 0) {
      // The window names its own backup folder; here that is this test's.
      const d = a.indexOf("--dir");
      if (d >= 0) a[d + 1] = dir;
      const out: string[] = [];
      const err: string[] = [];
      const code = await runOwnerInputsCommand(
        [...a.slice(at + 1), "--root", repo],
        {
          out: (l) => out.push(l),
          err: (l) => err.push(l),
          env: {
            ...process.env,
            FLEET_HOME: home,
            FLEET_OWNER_INPUTS_COPY_DIR: join(tmp, "mac"),
          },
        },
      );
      return { code, stdout: out.join("\n"), stderr: err.join("\n") };
    }
    if (a.includes("answer")) {
      answered.push(a);
      return storeUp
        ? { code: 0, stdout: "recorded", stderr: "" }
        : { code: 1, stdout: "", stderr: "the store is down" };
    }
    return { code: 0, stdout: "", stderr: "" };
  });
});
afterEach(() => {
  // Bun 1.4 shares the modules between the files of a run: the next file must not get this one's backup or program.
  keep.setBackupForTest(null);
  putBack();
  Object.assign(keep.WAITS, WAITS);
  if (oldHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = oldHome;
  rmSync(tmp, { recursive: true, force: true });
});

const WORDS = "Two, and also: every word of this answer.\nSecond line.";
const answer = (words = WORDS) => ({
  kind: "decision",
  where: "P1.D1",
  choice: "Two",
  text: words,
  act: { type: "fleetctl", argv: ["answer", "P1.D1", "--words", words] },
});

describe("the first write of an owner's input", () => {
  it("is whole on disk when the backup step throws, reaches the ledger, and the backup is retried", async () => {
    keep.setBackupForTest(brokenBackup());
    writeFileSync(dir, "a file where the backup's folder goes");
    const id = await keep.keepInput(answer());
    expect(firstLines()).toEqual([
      expect.objectContaining({
        id,
        where: "P1.D1",
        choice: "Two",
        text: WORDS,
      }),
    ]);
    await keep.retryNow();
    expect(ledgerIds()).toEqual([id]);
    // The backup works again: the input goes into it from the line kept.
    rmSync(dir);
    const good = realBackup();
    keep.setBackupForTest(good, { keepStates: true });
    await keep.retryNow();
    expect((await good.readAll()).inputs.map((x: Any) => x.text)).toEqual([
      WORDS,
    ]);
  });

  it("does not wait for ever on a backup step that never answers", async () => {
    keep.setBackupForTest(hungBackup());
    keep.WAITS.backup = 20;
    const id = await keep.keepInput(answer());
    expect(firstLines().map((x) => x.id)).toEqual([id]);
    await keep.sentOk(id);
    expect(keep.inputState(id)?.delivered).toBeTruthy();
  });

  it("is sent again by the next window when this one died before the backup", async () => {
    keep.setBackupForTest(hungBackup());
    keep.WAITS.backup = 20;
    const id = await keep.keepInput(answer());
    const good = realBackup();
    keep.setBackupForTest(good);
    await keep.startOwnerInputs();
    await keep.retryNow();
    expect(answered).toHaveLength(1);
    expect(answered[0]).toContain(id);
    expect((await good.readAll()).inputs.map((x: Any) => x.id)).toEqual([id]);
  });

  it("is not sent again when only its delivered receipt missed the backup", async () => {
    keep.setBackupForTest(brokenBackup());
    const id = await keep.keepInput(answer());
    await keep.sentOk(id);
    const good = realBackup();
    keep.setBackupForTest(good, { keepStates: true });
    await keep.retryNow();
    // The next window: the input is in the backup, its receipt in the first-write file alone.
    keep.setBackupForTest(good);
    await keep.startOwnerInputs();
    await keep.retryNow();
    expect(keep.inputState(id)?.delivered).toBeTruthy();
    expect(answered).toEqual([]);
    const rows = await listOwnerInputs({
      dir,
      firstDir: join(home, "owner-inputs"),
      root: repo,
      readCopy: async () => [],
    });
    expect(rows.map((r) => [r.id, Boolean(r.delivered)])).toEqual([[id, true]]);
  });

  it("three decisions answered in a row are all in the ledger", async () => {
    keep.setBackupForTest(realBackup());
    const ids: string[] = [];
    for (const words of ["one", "two", "three"]) {
      const id = await keep.keepInput(answer(words));
      ids.push(id);
      await keep.sentOk(id);
    }
    await keep.retryNow();
    expect(ledgerIds()).toEqual(ids);
  });

  it("still keeps in the backup when the first write cannot be made, and rejects only when both fail", async () => {
    writeFileSync(join(home, "owner-inputs"), "a file where the folder goes");
    keep.setBackupForTest(realBackup());
    await keep.keepInput(answer());
    keep.setBackupForTest(brokenBackup());
    await expect(keep.keepInput(answer())).rejects.toThrow(
      "the backup step threw",
    );
  });
});
