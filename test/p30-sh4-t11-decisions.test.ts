// Task P30.SS2.SH4.T11: after an answer, the Decisions page names a second machine only when one is set. The rows are
// what `fleetctl owner-inputs keep` answers, in throwaway folders, turned into the window's states as ownerkeep.js does.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { runOwnerInputsCommand, writeFirst } from "../src/owner-inputs.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type RecordedElement,
  resetSharedStore,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const url = (f: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
    .href;
const dec: Mod = await import(url("decisions.js"));
const inputs: Mod = await import(url("ownerinputs.js"));

const temps: string[] = [];
const temp = () => {
  const d = mkdtempSync(joinPath(p, tmpdir(), "fc-t11-"));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const input = {
  v: 1,
  id: "t11-answer",
  at: "2026-12-28T10:00:00.000Z",
  kind: "decision",
  text: "Yes, buy it",
  where: "P1.SS1.SH1.T3.D1",
  title: "Buy the label font?",
};

/** The `copy` the program answers for one kept answer. */
async function copyState(
  more: string[] = [],
  runOn?: (sector: string, args: string[]) => Promise<string>,
): Promise<string> {
  const home = temp();
  writeFirst(joinPath(p, home, "owner-inputs"), input);
  const out: string[] = [];
  const root = temp();
  mkdirSync(joinPath(p, root, ".fleet"));
  await runOwnerInputsCommand(
    ["keep", "--dir", temp(), "--root", root, "--json", ...more],
    {
      env: { FLEET_HOME: home },
      out: (l: string) => out.push(l),
      err: (l: string) => out.push(l),
      runOn,
    },
  );
  const [row] = JSON.parse(out.at(-1) ?? "[]");
  expect(row.ledger).toBe("ok");
  return row.copy;
}

let none = "";
let held = "";
let failed = "";
beforeAll(async () => {
  none = await copyState();
  held = await copyState(["--copy-sector", "attic"], async () =>
    JSON.stringify({ host: "attic-host", held: [input.id] }),
  );
  failed = await copyState(["--copy-sector", "attic"], async () => {
    throw new Error("attic: ssh: connect timed out");
  });
});

const state = (more: object) => ({
  input,
  delivered: "2026-12-28T10:00:01.000Z",
  kept: null,
  superseded: null,
  err: null,
  copyErr: null,
  ...more,
});

/** Every word and colour of the page's banner with these states waiting. */
function banner(states: object[]) {
  const S = (globalThis as Mod).__fvOwnerInputs;
  const G = (globalThis as Mod).__fvDec3;
  const kept = { ...G };
  resetSharedStore();
  setRecordElements(true);
  try {
    S.states = new Map(states.map((s, i) => [String(i), s]));
    Object.assign(G, { at: Date.now(), raw: [], projects: [], sel: "all" });
    const theme = { foreground: "#111", muted: "#222", dim: "#333" };
    const cx = { spawn: () => {}, notify: () => {} };
    const words: string[] = [];
    const colors: unknown[] = [];
    const seen = new Set<unknown>();
    const walk = (e: unknown, inBanner: boolean) => {
      if (typeof e === "string" && inBanner) words.push(e);
      if (!e || typeof e === "string" || seen.has(e)) return;
      seen.add(e);
      const ops = (e as RecordedElement).__ops ?? [];
      const inside =
        inBanner ||
        ops.some(([n, a]) => n === "id" && a[0] === "mp-dec-waiting");
      for (const [n, a] of ops)
        if (n === "child" || n === "content") walk(a[0], inside);
        else if (n === "children")
          for (const c of a[0] as unknown[]) walk(c, inside);
        else if (inside && ["text_color", "bg", "border_color"].includes(n))
          colors.push(a[0]);
    };
    walk(
      dec.decisionsView({ projects: [] }, theme, cx, () => {}),
      false,
    );
    return { text: words.join("\n"), colors: colors.join(" ") };
  } finally {
    setRecordElements(false);
    S.states = new Map();
    Object.assign(G, kept);
  }
}

const lib: Mod = await import(url("lib.js"));
const RED: string = lib.BAD;

// Task P30.SS2.SH2.T2: the same answer stood under a delivered chat line as "Not yet delivered, retrying (copy: no second
// machine: set ..._sector ...)", though it was delivered and nothing was being sent.
describe("the mark on a line in the chat", () => {
  test("a delivered line has none when no second machine is set", () => {
    expect(none).toContain("no second machine");
    expect(inputs.inputMark(state({ copyErr: `copy: ${none}` }))).toBeNull();
  });

  test("a delivered line keeps it when the copy, or the ledger, failed for another reason", () => {
    expect(inputs.inputMark(state({ copyErr: `copy: ${failed}` }))).toBe(
      `Not yet delivered, retrying (copy: ${failed})`,
    );
    expect(inputs.inputMark(state({ copyErr: "ledger: it is locked" }))).toBe(
      "Not yet delivered, retrying (ledger: it is locked)",
    );
  });

  test("a line that did not reach its reader keeps it, second machine or not", () => {
    expect(
      inputs.inputMark(state({ delivered: null, copyErr: `copy: ${none}` })),
    ).toBe("Not yet delivered, retrying");
  });
});

describe("the banner after an answer", () => {
  test("with no second machine set says so in plain words, not in red", () => {
    const b = banner([state({ copyErr: `copy: ${none}` })]);
    expect(b.text).toContain(
      "1 answer recorded on this computer; no second machine is set",
    );
    expect(b.text).toContain("Buy the label font? · Yes, buy it · Recorded");
    expect(b.text).not.toContain("on the second machine");
    expect(b.text).not.toContain("backup copy");
    expect(b.text).not.toContain("_sector");
    expect(b.colors).not.toContain(RED);
  });

  test("an answer still being saved beside it names no second machine either", () => {
    const b = banner([
      state({ copyErr: `copy: ${none}` }),
      state({ delivered: null }),
    ]);
    expect(b.text).toContain("Saving 1 answer");
    expect(b.text).not.toContain("on the second machine");
  });

  test("with one that holds the copy, says what it said", () => {
    expect(held).toBe("ok");
    // Held, so kept; the answer itself has not reached the plan yet.
    const b = banner([
      state({ delivered: null, kept: "2026-12-28T10:00:02.000Z" }),
    ]);
    expect(b.text).toContain("Saving 1 answer");
    expect(b.text).toContain("in the ledger and on the second machine");
  });

  test("with one that failed for another reason, says what it said", () => {
    const b = banner([state({ copyErr: `copy: ${failed}` })]);
    expect(b.text).toContain("1 answer recorded, backup copy still being sent");
    expect(b.text).toContain("in the ledger and on the second machine");
    expect(b.text).toContain("Recorded; copy: attic: ssh: connect timed out");
  });
});
