// A symlinked path never makes a second registry entry (task P4.SS1.SH1.T3).
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listSpacedocks,
  readSpacedockRegistry,
  registerSpacedock,
  writeSpacedockRegistry,
} from "../src/fleet-home.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-realpath-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

// The Mac's case: ~/Documents/GitHub is a symlink to ~/Code/GitHub.
function world(tag: string) {
  const root = join(base, tag);
  const real = join(root, "Code", "GitHub");
  const repo = join(real, "FleetCommand");
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(root, "Documents"), { recursive: true });
  // A junction on Windows: a directory symlink needs a privilege not every account has.
  symlinkSync(
    real,
    join(root, "Documents", "GitHub"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const viaLink = join(root, "Documents", "GitHub", "FleetCommand");
  const fh = join(root, "fleet-home");
  mkdirSync(fh, { recursive: true });
  return { repo, viaLink, fh, root };
}

describe("registry real paths", () => {
  test("registering the symlinked path of a registered project adds nothing", () => {
    if (process.platform === "win32") return;
    const w = world("reg");
    registerSpacedock({
      fleetHome: w.fh,
      spacedock: { name: "FleetCommand", path: w.repo },
    });
    const again = registerSpacedock({
      fleetHome: w.fh,
      spacedock: { name: "FleetCommand", path: w.viaLink },
    });
    expect(again.registered).toBe(false);
    expect(readSpacedockRegistry(w.fh)).toHaveLength(1);
  });

  test("a project first registered by its symlinked path is stored by its real path", () => {
    if (process.platform === "win32") return;
    const w = world("first");
    const r = registerSpacedock({
      fleetHome: w.fh,
      spacedock: { name: "FleetCommand", path: w.viaLink },
    });
    expect(r.entry.path).toBe(w.repo);
    registerSpacedock({
      fleetHome: w.fh,
      spacedock: { name: "FleetCommand", path: w.repo },
    });
    expect(readSpacedockRegistry(w.fh)).toHaveLength(1);
  });

  test("existing duplicates (same path twice, and by a symlink) list once and the file is cleaned", () => {
    if (process.platform === "win32") return;
    const w = world("dupes");
    writeSpacedockRegistry(w.fh, [
      { name: "FleetCommand", path: w.repo, registered_at: "a" },
      { name: "FleetCommand", path: w.repo, registered_at: "b" },
      {
        name: "FleetCommand",
        path: w.viaLink,
        registered_at: "c",
        machines: ["rog"],
      },
    ]);
    const list = listSpacedocks({ fleetHome: w.fh });
    const fc = list.filter((s) => s.name === "FleetCommand");
    expect(fc).toHaveLength(1);
    expect(fc[0]?.path).toBe(w.repo);
    expect(fc[0]?.registered_at).toBe("a");
    expect(fc[0]?.machines).toEqual(["rog"]);
    const onDisk = readSpacedockRegistry(w.fh);
    expect(onDisk.filter((e) => e.name === "FleetCommand")).toHaveLength(1);
  });

  test("a missing folder keeps its own entry and never errors", () => {
    const w = world("gone");
    writeSpacedockRegistry(w.fh, [
      { name: "A", path: join(w.root, "nope") },
      { name: "B", path: join(w.root, "nope2") },
    ]);
    expect(listSpacedocks({ fleetHome: w.fh })).toHaveLength(2);
  });
});
