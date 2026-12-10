// Task P4.SS1.SH1.T10: the owner, 10 Dec 2026, right after the PC took 0d1aeb4: "decsions page is not showing".
// Herdr stops a view's draw after about 50 ms of script time and shows "This view could not be re-rendered ...
// interrupted". T8 scanned every text of the page for paths and links three times on every draw (51-82 ms in
// QuickJS on the live page), so the page never drew. Here the page is drawn with open decisions, paths, links and
// the unsynced banner, and the scanning a draw does is counted: none for a text with no slash, none on a redraw.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type RecordedElement,
  resetSharedStore,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const url = (f: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
    .href;
const refs: Mod = await import(url("textrefs.js"));
const dec: Mod = await import(url("decisions.js"));

// Words no other test draws, so nothing is already remembered from another file.
const tag = `t10x${Date.now().toString(36)}`;
const OPEN = 40;

const hold = (i: number) => ({
  id: `P15.SS4.SH1.T${i}.D1`,
  prompt:
    i % 2
      ? `${tag} ${i}: ship W:\\Games\\GambitFighters\\review\\polish\\spec-${i}.md as it is?`
      : `${tag} ${i}: fighter models need your hands; keep the current Queen?`,
  choices: [
    {
      text: "Keep the current models",
      recommended: true,
      reason: `${tag} the Rook, Queen and King are built on them`,
    },
    {
      text: "Redo them",
      recommended: false,
      reason:
        i % 3
          ? `${tag} see https://example.com/vroid/${i}`
          : `${tag} costs a day`,
    },
  ],
  reasons: `${tag} reasons for ${i}, in plain words and long enough to wrap over two lines on the page.`,
  state: "open",
  blocking: i % 4 === 0,
});
const unsynced = {
  fleet: "local",
  spacedock: "GambitFighters",
  path: "/g/GambitFighters",
  answers: [
    {
      id: "P15.SS4.SH1.T1.D1",
      at: "2026-12-10T13:49:00Z",
      option: "Files",
      reason: `${tag} not pushed: git fetch failed`,
    },
  ],
};

const words = (tree: unknown): string[] => {
  const out: string[] = [];
  const seen = new Set<unknown>();
  const walk = (e: unknown) => {
    if (typeof e === "string") out.push(e);
    if (!e || typeof e === "string" || seen.has(e)) return;
    seen.add(e);
    for (const [n, a] of (e as RecordedElement).__ops ?? [])
      if (n === "child" || n === "content") walk(a[0]);
      else if (n === "children") for (const c of a[0] as unknown[]) walk(c);
  };
  walk(tree);
  return out;
};

describe("the Decisions page draws within Herdr's draw time", () => {
  const G = () => (globalThis as Mod).__fvDec3;
  let kept: Mod;
  const cx = { spawn: () => {}, notify: () => {}, timer: { after: () => {} } };
  const theme = {
    foreground: "#fff",
    muted: "#aaa",
    dim: "#888",
    accent: "#0af",
  };
  const page = () => dec.decisionsView({ projects: [] }, theme, cx, () => {});

  beforeAll(() => {
    kept = { ...G() };
    resetSharedStore();
    setRecordElements(true);
    setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
    const raw = dec.bearingsToRaw({
      decisions: [
        {
          spacedock: "GambitFighters",
          path: "/g/GambitFighters",
          holds: Array.from({ length: OPEN }, (_, i) => hold(i + 1)),
        },
      ],
      answered: [],
    });
    Object.assign(G(), {
      raw,
      unsynced: [unsynced],
      at: Date.now(),
      sugAt: Date.now(),
      sel: "all",
      projects: [],
      error: null,
      busy: 0,
    });
    sharedStore.set("mp.view", { kind: "decisions", at: 1 });
  });
  afterAll(() => {
    setRecordElements(false);
    Object.assign(G(), kept, { unsynced: [] });
  });

  test("open decisions, their paths and links, and the unsynced banner are drawn", () => {
    const text = words(page()).join("\n");
    expect(text).toContain("1 answer has not reached the other machines");
    expect(text).toContain(`${tag} not pushed: git fetch failed`);
    expect(text).toContain(`${tag} 2: fighter models need your hands`);
    expect(text).toContain(`${tag} reasons for ${OPEN}`);
    // A path and a link of a row are listed under it with a copy button.
    expect(text).toContain(
      "W:\\Games\\GambitFighters\\review\\polish\\spec-1.md",
    );
    expect(text).toContain("https://example.com/vroid/1");
  });

  test("a redraw scans no text again, and a text with no slash is never scanned", () => {
    // The first draw above already scanned what it had to; drawing again scans nothing.
    page();
    const before = refs.scanCount();
    page();
    page();
    expect(refs.scanCount() - before).toBe(0);

    const plain = `${tag} no path here: keep the Queen, a 10:30 call, and/or not`;
    const n = refs.scanCount();
    expect(refs.findRefs(plain.replace("and/or", "and or"))).toEqual([]);
    expect(refs.scanCount()).toBe(n);
    // A slash alone is scanned once and the answer kept.
    expect(refs.findRefs(plain)).toEqual([]);
    expect(refs.findRefs(plain)).toEqual([]);
    expect(refs.scanCount()).toBe(n + 1);
  });

  test("a first draw scans only the texts with a slash in them, each once", () => {
    const before = refs.scanCount();
    const fresh = `${tag}-fresh`;
    for (const r of G().raw)
      for (const x of r.items ?? []) {
        x.title = `${fresh} ${x.title}`;
        x.why = `${fresh} ${x.why ?? ""}`;
      }
    const all = words(page());
    const slashed = new Set(
      all.filter((w) => w.includes(fresh) && /[\\/]/.test(w)),
    );
    const scans = refs.scanCount() - before;
    // 80 new texts, 20 of them with a slash: each of those is scanned once, the rest not at all.
    expect(all.filter((w) => w.includes(fresh)).length).toBe(OPEN * 2);
    expect(slashed.size).toBe(OPEN / 2);
    expect(scans).toBe(slashed.size);
  });
});
