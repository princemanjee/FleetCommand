// Plan task P9.SS2.SH3.T3: on the PC the Spacedocks row read "FleetC... has the work", so the owner
// could not see FleetCommand in the list. The row is rendered through FleetView's stub harness
// (herdr-mod-mock, with element recording on) and the built tree is read back: the name keeps its
// own width, the status text is the part that shrinks and ends in "…", and the tooltip has it whole.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type RecordedElement,
  type RecordedOp,
  setRecordElements,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const has = (e: unknown, name: string) => ops(e).some(([n]) => n === name);
const arg = (e: unknown, name: string) =>
  ops(e).find(([n]) => n === name)?.[1][0];
const children = (e: unknown): unknown[] =>
  ops(e)
    .filter(([n]) => n === "child")
    .map(([, a]) => a[0]);
// The element whose own text child is `text`.
const holding = (e: unknown, text: string): unknown =>
  children(e).find((c) => c === text)
    ? e
    : children(e)
        .map((c) => (typeof c === "string" ? null : holding(c, text)))
        .find(Boolean);

const theme = {
  foreground: "#fff",
  muted: "#aaa",
  dim: "#888",
  accent: "#0af",
  border: "#333",
  selected: "#222",
  hover: "#111",
  raised: "#1a1a1a",
};

describe("FleetView sidebar keeps the Spacedock name readable (P9.SS2.SH3.T3)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
  let sb: any;
  // biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
  let copies: any;
  beforeAll(async () => {
    sb = await load("sidebar.js");
    copies = await load("copies.js");
    setRecordElements(true);
  });
  afterAll(() => setRecordElements(false));

  // The row from the PC: FleetCommand on two machines, this copy holding the work, one stray clone.
  const pc = {
    slug: "fleetcommand",
    name: "FleetCommand",
    fleet: "local",
    fleetLabel: "PC",
    remote: "github.com/example/fleetcommand",
    path: "W:/Code/Github/FleetCommand",
    strays: ["W:/Code/Github/firstmate/projects/FleetCommand"],
  };
  const mac = {
    ...pc,
    slug: "fleetcommand-mac",
    fleet: "mac",
    fleetLabel: "Mac",
    path: "~/Code/FleetCommand",
    strays: [],
  };
  const renderRow = () => {
    const groups = copies.projectCopies([pc, mac], { [pc.slug]: 2 });
    const right = copies.sidebarProjectRight(
      pc,
      copies.copyNote(pc.slug, groups),
      { colors: { WARN: "#d4a35a", BAD: "#e06c75", OK: "#98c379" } },
    );
    const n = {
      key: `p:${pc.slug}`,
      level: 2,
      label: pc.name,
      sec: "spacedocks",
      exp: false,
      right,
    };
    const view = Object.create(sb.Sidebar.prototype);
    view.q = "";
    view.kbOn = false;
    return { el: sb.Sidebar.prototype.row.call(view, theme, n), right };
  };

  it("the status text gives way first; the name keeps its own width", () => {
    const { el, right } = renderRow();
    expect(right.text).toBe("1 stray clone · has the work");
    const name = holding(el, "FleetCommand");
    const status = holding(el, right.text);
    expect(name).toBeDefined();
    expect(status).toBeDefined();
    // The name is sized from its text (not flex_1's zero basis, which left it only what the
    // status did not take) and still ends in "…" if the row itself is narrower than the name.
    expect(has(name, "flex_auto")).toBe(true);
    expect(has(name, "flex_1")).toBe(false);
    expect(has(name, "truncate")).toBe(true);
    // The status shrinks (down to nothing), far harder than the name, and ends in "…".
    expect(has(status, "flex_none")).toBe(false);
    expect(arg(status, "min_w")).toBe(0);
    expect(has(status, "truncate")).toBe(true);
    expect(Number(arg(status, "flex_shrink"))).toBeGreaterThanOrEqual(100);
    expect(sb.STATUS_SHRINK).toBe(arg(status, "flex_shrink"));
  });

  it("the row's tooltip carries the name and the whole status text", () => {
    const { el, right } = renderRow();
    const tip = String(arg(el, "tooltip"));
    expect(tip).toContain("FleetCommand");
    expect(tip).toContain("1 stray clone · has the work");
    expect(tip).toBe(right.tip);
  });

  it("a copy note alone (no stray) is in the tooltip too", () => {
    const groups = copies.projectCopies([{ ...pc, strays: [] }, mac], {
      [pc.slug]: 2,
    });
    const r = copies.sidebarProjectRight(
      { ...pc, strays: [] },
      copies.copyNote(pc.slug, groups),
    );
    expect(r.text).toBe("has the work");
    expect(r.tip).toContain("has the work");
  });
});
