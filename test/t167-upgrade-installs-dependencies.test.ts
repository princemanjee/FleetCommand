// Task P10.SS1.SH1.T167: `bun run upgrade` installs new dependencies first, the Mac's clean copy
// (~/fc-release-check) is recognised without FLEETCTL_CLEAN_COPY, and a failed machine update is a
// wake that names the machine and the error.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installDependencies } from "../src/dependency-install.ts";
import { cleanCopyAllowed } from "../src/land-update-guard.ts";
import { machineUpdateWakes } from "../src/land.ts";

const base = mkdtempSync(join(tmpdir(), "t167-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("installDependencies", () => {
  test("runs bun install --frozen-lockfile in the checkout", () => {
    const calls: { cmd: string; args: string[]; cwd: string }[] = [];
    const r = installDependencies("/repo", "/bin/bun", (cmd, args, cwd) => {
      calls.push({ cmd, args, cwd });
      return 0;
    });
    expect(r).toEqual({ ok: true });
    expect(calls).toEqual([
      { cmd: "/bin/bun", args: ["install", "--frozen-lockfile"], cwd: "/repo" },
    ]);
  });
  test("a failed install says so and is not ok", () => {
    const r = installDependencies("/repo", "bun", () => 1);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.reason).toContain("bun install --frozen-lockfile");
  });
});

describe("the Mac's clean copy", () => {
  function cleanMain(dir: string): void {
    mkdirSync(dir, { recursive: true });
    spawnSync("git", ["init", "-q", "-b", "main", dir]);
    spawnSync("git", ["-C", dir, "config", "user.email", "t@example.invalid"]);
    spawnSync("git", ["-C", dir, "config", "user.name", "t"]);
    spawnSync("git", ["-C", dir, "config", "commit.gpgsign", "false"]);
    writeFileSync(join(dir, "a"), "a");
    spawnSync("git", ["-C", dir, "add", "a"]);
    spawnSync("git", ["-C", dir, "commit", "-q", "-m", "i"]);
  }
  test("~/fc-release-check passes without the env var when clean on main", () => {
    const home = join(base, "home");
    const copy = join(home, "fc-release-check");
    cleanMain(copy);
    expect(cleanCopyAllowed(copy, {}, home)).toBe(true);
  });
  test("another folder still needs the env var", () => {
    const home = join(base, "home2");
    const other = join(home, "somewhere");
    cleanMain(other);
    expect(cleanCopyAllowed(other, {}, home)).toBe(false);
    expect(cleanCopyAllowed(other, { FLEETCTL_CLEAN_COPY: "1" }, home)).toBe(
      true,
    );
  });
  test("a dirty clean copy is still refused", () => {
    const home = join(base, "home3");
    const copy = join(home, "fc-release-check");
    cleanMain(copy);
    writeFileSync(join(copy, "a"), "changed");
    expect(cleanCopyAllowed(copy, {}, home)).toBe(false);
  });
});

describe("machineUpdateWakes", () => {
  const entry = (warnings: string[], state = "landed") =>
    ({
      task: "P1.T1",
      accepted_at: "2026-12-19T10:00:00Z",
      state,
      steps: [],
      catchups: 0,
      warnings,
      updated_at: "2026-12-19T10:05:00Z",
    }) as never;
  test("a degraded machine becomes a wake naming machine and error", () => {
    const w = machineUpdateWakes("dock", [
      entry([
        "sectors: git pull --ff-only && bun run upgrade: mac is degraded: git pull --ff-only && bun run upgrade failed there (exit 1): Could not resolve: quickjs-emscripten-core",
        "teardown: left a berth",
      ]),
    ]);
    expect(w).toHaveLength(1);
    expect(w[0]?.line).toContain("mac");
    expect(w[0]?.line).toContain("quickjs-emscripten-core");
    expect(w[0]?.spacedock).toBe("dock");
    expect(w[0]?.reason).toBe("machine-update-failed");
  });
  test("the machine running the landing counts too", () => {
    const w = machineUpdateWakes("dock", [
      entry(["sectors: bun run upgrade: this machine is degraded: boom"]),
    ]);
    expect(w).toHaveLength(1);
  });
  test("a skipped machine and unrelated warnings raise nothing", () => {
    expect(
      machineUpdateWakes("dock", [
        entry(["sectors: x: not run on mac: it is on a branch", "teardown: x"]),
      ]),
    ).toEqual([]);
  });
  test("ids are stable so a wake is queued once", () => {
    const e = entry([
      "sectors: x: rog is degraded: y failed there (exit 1): z",
    ]);
    expect(machineUpdateWakes("d", [e])[0]?.id).toBe(
      machineUpdateWakes("d", [e])[0]?.id,
    );
  });
});
