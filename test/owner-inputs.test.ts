// Task P10.SS1.SH1.T234: every owner input is kept three times. The owner, 21 Dec 2026 08:54: "FROM NOW ON EVERY
// MESSAGE I SEND GETS TREATED LIKE GOLD AND HAS A BACK UP, A REDUNDANCY TO THE BACK UP, AND A CONTINGENCY TO THE
// REDUNDANCY". The window writes the backup (its own file); fleetctl keeps the ledger copy and the second machine's
// copy, and lists every input from all three. Here the second machine is a folder (FLEET_OWNER_INPUTS_COPY_DIR).
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import {
  copySectorFor,
  keepOwnerInputs,
  listOwnerInputs,
  OWNER_INPUT_KIND,
  parseBackup,
  receiveOwnerInputs,
  runOwnerInputsCommand,
} from "../src/owner-inputs.ts";

let tmp = "";
let repo = "";
let backup = "";
let copyDir = "";

const input = (
  id: string,
  text: string,
  at = "2026-12-21T09:00:00.000Z",
  extra = {},
) => ({
  v: 1,
  id,
  at,
  kind: "chat",
  to: "first-mate",
  text,
  ...extra,
});
function writeBackup(lines: unknown[], file = "2026-12-21.jsonl") {
  mkdirSync(backup, { recursive: true });
  appendFileSync(
    join(backup, file),
    lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
  );
}
const localCopy = async (inputs: Record<string, unknown>[]) =>
  receiveOwnerInputs(copyDir, inputs);

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), "owner-inputs-"));
  repo = join(tmp, "repo");
  mkdirSync(repo);
  Bun.spawnSync(["git", "init", "-q", repo]);
  process.env.FLEET_HOME = join(tmp, "home");
  commission(repo);
  backup = join(tmp, "backup");
  copyDir = join(tmp, "mac-home", "owner-inputs");
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("the backup file", () => {
  it("reads inputs and receipts, and a torn last line costs only that line", () => {
    const text = `${JSON.stringify(input("a", "one"))}\n${JSON.stringify({ v: 1, receipt: "a", step: "delivered", at: "x" })}\n{"v":1,"id":"b","te`;
    const r = parseBackup(text);
    expect(r.inputs.map((x) => x.id)).toEqual(["a"]);
    expect(r.receipts).toHaveLength(1);
  });
});

describe("keep: the ledger copy and the second machine's copy", () => {
  it("writes each input once into the ledger and the copy, read back, and a second keep adds nothing", async () => {
    writeBackup([input("a", "hello"), input("b", "hello")]); // the same words twice: kept twice
    const first = await keepOwnerInputs({
      dir: backup,
      root: repo,
      copy: localCopy,
    });
    expect(first.map((r) => [r.id, r.ledger, r.copy])).toEqual([
      ["a", "ok", "ok"],
      ["b", "ok", "ok"],
    ]);
    const again = await keepOwnerInputs({
      dir: backup,
      root: repo,
      copy: localCopy,
    });
    expect(again.every((r) => r.ledger === "ok" && r.copy === "ok")).toBe(true);
    const inLedger = readLedger(ledgerPath(repo)).records.filter(
      (r) => r.kind === OWNER_INPUT_KIND,
    );
    expect(inLedger.map((r) => (r.data as { id: string }).id)).toEqual([
      "a",
      "b",
    ]);
    const copied = readFileSync(join(copyDir, "copies.jsonl"), "utf8")
      .trim()
      .split("\n");
    expect(copied.map((l) => JSON.parse(l).id)).toEqual(["a", "b"]);
  });

  it("a failed ledger write is reported per input, the copy still lands, and a later keep fills the ledger", async () => {
    writeBackup([input("a", "the ledger is refused")]);
    // The ledger file is a folder: every write and read of it fails, as a refused or broken disk does.
    const lp = ledgerPath(repo);
    rmSync(lp, { force: true });
    mkdirSync(lp, { recursive: true });
    const r = await keepOwnerInputs({
      dir: backup,
      root: repo,
      copy: localCopy,
      lockTimeoutMs: 300,
    });
    expect(r[0]?.ledger).not.toBe("ok");
    expect(r[0]?.copy).toBe("ok");
    rmSync(lp, { recursive: true });
    const later = await keepOwnerInputs({
      dir: backup,
      root: repo,
      copy: localCopy,
    });
    expect(later[0]?.ledger).toBe("ok");
  });

  it("a second machine that does not answer is reported, and the input is listed from the other two copies", async () => {
    writeBackup([input("a", "the Mac is off")]);
    const r = await keepOwnerInputs({
      dir: backup,
      root: repo,
      copy: async () => {
        throw new Error("macstudios-mac-studio is unreachable");
      },
    });
    expect(r[0]?.ledger).toBe("ok");
    expect(r[0]?.copy).toContain("unreachable");
    const rows = await listOwnerInputs({
      dir: backup,
      root: repo,
      readCopy: async () => {
        throw new Error("unreachable");
      },
    });
    expect(rows[0]?.backup).toBe(true);
    expect(rows[0]?.ledger).toBe(true);
    expect(rows[0]?.copy).toBe(null);
  });
});

describe("list: every input from all three copies", () => {
  it("an input only the ledger or only the copy still holds is listed (the window's file lost)", async () => {
    writeBackup([
      input("a", "first"),
      input("b", "second", "2026-12-21T10:00:00.000Z"),
    ]);
    await keepOwnerInputs({ dir: backup, root: repo, copy: localCopy });
    rmSync(backup, { recursive: true });
    const rows = await listOwnerInputs({
      dir: backup,
      root: repo,
      readCopy: async () =>
        receiveOwnerInputs(copyDir, []).then(() => readCopies()),
    });
    expect(rows.map((r) => [r.id, r.backup, r.ledger, r.copy])).toEqual([
      ["a", false, true, true],
      ["b", false, true, true],
    ]);
  });

  it("--since leaves out older inputs; text sent twice is listed twice", async () => {
    writeBackup([
      input("old", "x", "2026-12-20T09:00:00.000Z"),
      input("n1", "same", "2026-12-21T09:00:00.000Z"),
      input("n2", "same", "2026-12-21T09:00:01.000Z"),
    ]);
    const rows = await listOwnerInputs({
      dir: backup,
      root: repo,
      since: "2026-12-21T00:00:00.000Z",
      readCopy: async () => [],
    });
    expect(rows.map((r) => r.id)).toEqual(["n1", "n2"]);
  });

  it("the delivered receipt shows; an input without one is waiting", async () => {
    writeBackup([
      input("a", "x"),
      input("b", "y"),
      { v: 1, receipt: "a", step: "delivered", at: "2026-12-21T09:00:02.000Z" },
    ]);
    const rows = await listOwnerInputs({
      dir: backup,
      root: repo,
      readCopy: async () => [],
    });
    expect(rows.find((r) => r.id === "a")?.delivered).toBe(
      "2026-12-21T09:00:02.000Z",
    );
    expect(rows.find((r) => r.id === "b")?.delivered).toBe(null);
  });

  it("keep reaches the second machine through `owner-inputs receive`, and sends only what it has not confirmed", async () => {
    writeBackup([input("a", "to the Mac"), input("b", "and this")]);
    const macHome = join(tmp, "mac-fleet-home");
    const sent: string[][] = [];
    // The second machine: its own fleetctl, run on its own fleet home.
    const runOn = async (sector: string, args: string[]) => {
      expect(sector).toBe("macstudios-mac-studio");
      sent.push(args);
      const out: string[] = [];
      expect(args[0]).toBe("owner-inputs");
      const code = await runOwnerInputsCommand(args.slice(1), {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        env: { ...process.env, FLEET_HOME: macHome },
      });
      if (code !== 0) throw new Error(out.join("\n"));
      // Another machine's name, as the real one gives.
      return out
        .join("\n")
        .replace(/"host":"[^"]*"/, '"host":"second-machine.test"');
    };
    const env = { ...process.env, FLEET_OWNER_INPUTS_COPY_DIR: undefined };
    const run = async () => {
      const out: string[] = [];
      const code = await runOwnerInputsCommand(
        [
          "keep",
          "--dir",
          backup,
          "--root",
          repo,
          "--copy-sector",
          "macstudios-mac-studio",
          "--json",
        ],
        { out: (l) => out.push(l), err: (l) => out.push(l), env, runOn },
      );
      return {
        code,
        rows: JSON.parse(out.at(-1) ?? "[]") as { id: string; copy: string }[],
      };
    };
    const first = await run();
    expect(first.rows.map((r) => [r.id, r.copy])).toEqual([
      ["a", "ok"],
      ["b", "ok"],
    ]);
    expect(sent.length).toBe(1);
    const copied = readFileSync(
      join(macHome, "owner-inputs", "copies.jsonl"),
      "utf8",
    )
      .trim()
      .split("\n");
    expect(copied.map((l) => JSON.parse(l).text)).toEqual([
      "to the Mac",
      "and this",
    ]);
    // Again: both confirmed already, so nothing travels.
    const again = await run();
    expect(again.rows.every((r) => r.copy === "ok")).toBe(true);
    expect(sent.length).toBe(1);
  });

  it("the command prints each input with its three copies", async () => {
    writeBackup([input("a", "hello there")]);
    await keepOwnerInputs({ dir: backup, root: repo, copy: localCopy });
    const out: string[] = [];
    const code = await runOwnerInputsCommand(
      ["--dir", backup, "--root", repo, "--since", "2026-12-21"],
      {
        out: (l) => out.push(l),
        err: (l) => out.push(`ERR ${l}`),
        env: { ...process.env, FLEET_OWNER_INPUTS_COPY_DIR: copyDir },
      },
    );
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("hello there");
    expect(out.join("\n")).toMatch(/backup ✓ +ledger ✓ +copy ✓/);
  });
});

describe("the second machine", () => {
  it("is the setting's Starfleet Command machine, else the plan home, never this machine", () => {
    expect(
      copySectorFor(
        {
          starfleet_command_sector: "macstudios-mac-studio",
          plan_home_sector: "prince-desktop",
        },
        "prince-desktop",
      ),
    ).toBe("macstudios-mac-studio");
    expect(
      copySectorFor(
        {
          starfleet_command_sector: "macstudios-mac-studio",
          plan_home_sector: "prince-desktop",
        },
        "macstudios-mac-studio",
      ),
    ).toBe("prince-desktop");
    expect(copySectorFor({ plan_home_sector: "pc" }, "pc")).toBe(undefined);
  });
});

function readCopies() {
  try {
    return readFileSync(join(copyDir, "copies.jsonl"), "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}
