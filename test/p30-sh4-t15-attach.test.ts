// Task P30.SS2.SH4.T15: attaching a machine said "the change was written" and then that the machine was not attached.
// The write was true: the page read the project back from the window's copy, which the watcher had not renewed yet.
// Every project and machine here is made up.
import { afterEach, describe, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
await import("./herdr-mod-mock.ts");
// @ts-expect-error plain JS module of the FleetView mod
const lib: Any = await import("../mods/fleet-view/lib.js");

const list = (machines: string[]) => [
  { slug: "local:shop", name: "shop", machines },
  { slug: "local:docs", name: "docs", machines: [] },
];
const of = (projects: Any[]) => projects.map((p) => p.machines);
afterEach(() => (globalThis as Any).__fvAttachHeld.clear());

// @ts-expect-error plain JS module of the FleetView mod
const vm: Any = await import("../mods/fleet-view/vmview.js");

describe("why an attach failed", () => {
  test("a crash is said in its one line of reason, not the source around it", () => {
    const crash = `644 | ): void {
649 |   writeFileSync(file, text);
        ^
EACCES: permission denied, open '/made/up/fleet/spacedocks.json'
    path: "/made/up/fleet/spacedocks.json",
      at writeSpacedockRegistry (/made/up/src/fleet-home.ts:649:3)

Bun v1.5.0 (macOS arm64)`;
    expect(vm.failureReason(crash)).toBe("permission denied: spacedocks.json");
  });

  test("a plain answer is said as it is", () => {
    expect(vm.failureReason("no spacedock named shop")).toBe(
      "no spacedock named shop",
    );
    expect(vm.failureReason("")).toBe("The engine gave no reason.");
  });
});

describe("what the window has just written stands until the copy shows it", () => {
  test("an attached machine is attached on the next read, and only there", () => {
    const old = list(["pc"]);
    lib.holdAttach("local:shop", "box", true, 0);
    const now = lib.withHeldAttach(old, false, 1);
    expect(of(now)).toEqual([["pc", "box"], []]);
    expect(now[1]).toBe(old[1]);
  });

  test("a detached machine is gone on the next read", () => {
    lib.holdAttach("local:shop", "pc", false, 0);
    expect(of(lib.withHeldAttach(list(["pc"]), false, 1))).toEqual([[], []]);
  });

  test("once the copy agrees it alone is believed again", () => {
    lib.holdAttach("local:shop", "box", true, 0);
    lib.withHeldAttach(list(["box"]), true, 1);
    expect(of(lib.withHeldAttach(list([]), true, 2))).toEqual([[], []]);
  });

  test("a copy that never agrees is believed after ten minutes", () => {
    lib.holdAttach("local:shop", "box", true, 0);
    expect(of(lib.withHeldAttach(list([]), false, 599_000))[0]).toEqual([
      "box",
    ]);
    expect(of(lib.withHeldAttach(list([]), false, 601_000))[0]).toEqual([]);
  });

  test("with nothing held the list is the same list", () => {
    const l = list([]);
    expect(lib.withHeldAttach(l)).toBe(l);
  });
});

// The same fault for Pause (window check: "Pause spacedock" was pressed and the header did not change).
describe("a pause just written is the project's state until the copy shows it", () => {
  afterEach(() => (globalThis as Any).__fvStatusHeld.clear());
  const copy = (status: string) => [{ slug: "local:shop", status }];
  const read = (status: string, own: boolean, now: number) =>
    lib.withHeldAttach(copy(status), own, now)[0].status;

  test("paused on the next read, and resumed on the one after a resume", () => {
    lib.holdStatus("local:shop", "paused", 0);
    expect(read("active", false, 1)).toBe("paused");
    lib.holdStatus("local:shop", "active", 2);
    expect(read("paused", false, 3)).toBe("active");
  });

  test("the copy alone is believed once it agrees", () => {
    lib.holdStatus("local:shop", "paused", 0);
    expect(read("paused", true, 1)).toBe("paused");
    expect(read("active", true, 2)).toBe("active");
  });
});
