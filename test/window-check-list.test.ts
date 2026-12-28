// The written list of what should happen (task P30.SS2.SH1.T3): every page and every button of FleetView has a row.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderReport } from "../src/window-check.ts";
import { named, RULES } from "../src/window-check-buttons.ts";
import {
  BUTTON_LINES,
  NOT_CONTROLS,
  OPEN_ITEMS,
  PAGE_LINES,
  pageLine,
  printList,
  sentenceOf,
  UNDRAWN,
  WINDOW_PARTS,
  WRITES,
} from "../src/window-check-list.ts";
import { pagesFor } from "../src/window-check-pages.ts";

const pages = pagesFor({ shop: "sample-shop", here: "sample-mac" }).map(
  (p) => p.id,
);
const wanted = [...pages, "frame"];

/** Whether some text matches both names, `*` standing for any text: a name built in the code is such a name too. */
function meet(a: string, b: string): boolean {
  const memo = new Map<string, boolean>();
  const go = (i: number, j: number): boolean => {
    const k = `${i},${j}`;
    let v = memo.get(k);
    if (v !== undefined) return v;
    if (i === a.length && j === b.length) v = true;
    else if (a[i] === "*") v = go(i + 1, j) || (j < b.length && go(i, j + 1));
    else if (b[j] === "*") v = go(i, j + 1) || (i < a.length && go(i + 1, j));
    else v = i < a.length && a[i] === b[j] && go(i + 1, j + 1);
    memo.set(k, v);
    return v;
  };
  return go(0, 0);
}

/** The controls FleetView's own code names in the source: `button(t, "id"`, `iconButton(t, ...)`, `chip(t, ...)`. */
function inCode(): string[] {
  const dir = join(import.meta.dir, "..", "mods", "fleet-view");
  const found = new Set<string>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".js"))) {
    const text = readFileSync(join(dir, file), "utf8");
    for (const m of text.matchAll(
      /\b(?:button|iconButton|chip)\(t, (?:"([^"]+)"|`([^`]+)`)/g,
    ))
      found.add((m[1] ?? (m[2] as string)).replace(/\$\{[^}]*\}/g, "*"));
  }
  return [...found].filter((id) => !NOT_CONTROLS.includes(id));
}

// Lines for keys, fields and the right button ("field:*") are not lines for a press on a button.
const PRESSES = RULES.filter((r) => !/^(right|key|keys|field):/.test(r.name));
const covered = (id: string) =>
  PRESSES.some((r) => meet(r.name, id)) ||
  UNDRAWN.some(([, name]) => meet(name, id));

describe("window check: the written list", () => {
  test("every page in the code has one row, and no row names a page that is gone", () => {
    expect(PAGE_LINES.map((l) => l.page).sort()).toEqual([...wanted].sort());
  });

  test("every page row covers the whole window, says its seconds and its true value", () => {
    for (const l of PAGE_LINES) {
      for (const part of WINDOW_PARTS)
        expect(`${l.page} ${part} ${l.see[part]}`).toMatch(/\w+ \w+ \S.{10,}/);
      expect(l.do).toMatch(/\S/);
      expect(`${l.page}: ${l.truth}`).toMatch(/: (fleetctl |none: )\S/);
      expect(l.within).toEqual({ content: 3, complete: 10 });
    }
  });

  test("every button line has its row", () => {
    expect(BUTTON_LINES.length).toBe(RULES.length + UNDRAWN.length);
    for (const l of BUTTON_LINES) {
      expect(l.do).toMatch(/\S/);
      expect(l.see).toMatch(/\S/);
      expect(l.within).toBeGreaterThan(0);
      expect(l.truth).toMatch(/^(fleetctl |none: )\S/);
    }
  });

  test("every button the code names has a written line", () => {
    const ids = inCode();
    // The search finds the controls: a search that finds none would pass for nothing.
    expect(ids.length).toBeGreaterThan(150);
    expect(covered("mp-nobody-wrote-this")).toBe(false);
    expect(ids.filter((id) => !covered(id))).toEqual([]);
  });

  test("a row written beside the check's lines names a button that is still in the code, and that no line presses", () => {
    const code = inCode();
    expect(
      UNDRAWN.filter(([, name]) => !code.some((id) => meet(name, id))),
    ).toEqual([]);
    expect(
      UNDRAWN.filter(([, name]) =>
        PRESSES.some((r) => named(r.name, name)),
      ).map(([, name]) => name),
    ).toEqual([]);
  });

  test("a command written for a button names a button that is still there", () => {
    const have = new Set(RULES.map((r) => `${r.page}|${r.name}`));
    expect(Object.keys(WRITES).filter((k) => !have.has(k))).toEqual([]);
  });

  test("each item the audit did not check names rows that exist, or says why not", () => {
    for (const o of OPEN_ITEMS) {
      expect(o.ticket).toMatch(/\S/);
      if (Array.isArray(o.checkedBy)) {
        expect(o.checkedBy.length).toBeGreaterThan(0);
        for (const p of o.checkedBy) expect(wanted).toContain(p);
      } else expect(o.checkedBy.notYet).toMatch(/\S/);
    }
    for (const name of [
      "agents 2",
      "agents 8",
      "agents 14",
      "agents 16",
      "V-2",
      "TA-2",
      "ST-6",
    ])
      expect(OPEN_ITEMS.some((o) => o.item.includes(name))).toBe(true);
  });

  test("the report shows the sentence beside the pictures of its page", () => {
    const spec = pagesFor({ shop: "sample-shop", here: "sample-mac" }).find(
      (p) => p.id === "bugs",
    );
    const html = renderReport({
      at: "2026-12-27T12:00:00.000Z",
      machine: "sample-mac",
      commit: "abc1234",
      truth: {},
      pages: [
        { spec: spec as NonNullable<typeof spec>, captures: [], findings: [] },
      ],
    });
    const at = html.indexOf('<p class="should">');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(html.indexOf('<div class="pictures">'));
    expect(html).toContain("the number reported in the header");
    expect(html).toContain("fleetctl bug list --json");
  });

  test("a page in another look has the same row, and the list prints all of it", () => {
    expect(pageLine("bugs@dark")).toBe(pageLine("bugs"));
    const text = printList();
    for (const l of PAGE_LINES) expect(text).toContain(sentenceOf(l));
    for (const o of OPEN_ITEMS) expect(text).toContain(o.item);
  });
});
