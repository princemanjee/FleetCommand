// src/fleet-main-ref.ts: the Mac keeps refs/fleet/main at origin's main without touching the owner's branch (T216).
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FLEET_MAIN_REF, syncFleetMain } from "../src/fleet-main-ref.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function rig() {
  const base = mkdtempSync(join(tmpdir(), "fleet-main-ref-"));
  made.push(base);
  const origin = join(base, "origin.git");
  const mac = join(base, "mac");
  const other = join(base, "other");
  mkdirSync(origin);
  git(origin, "init", "-q", "--bare", "-b", "main");
  git(base, "clone", "-q", origin, mac);
  git(mac, "checkout", "-q", "-b", "main");
  writeFileSync(join(mac, "a.txt"), "1\n");
  git(mac, "add", ".");
  git(mac, "commit", "-q", "-m", "one");
  git(mac, "push", "-q", "origin", "main");
  git(base, "clone", "-q", origin, other);
  return { mac, other };
}

test("moves refs/fleet/main to origin's main and leaves the owner's branch, files and local main alone", () => {
  const t = rig();
  const localMain = git(t.mac, "rev-parse", "main");
  // The owner's session: a feature branch with uncommitted work.
  git(t.mac, "checkout", "-q", "-b", "feat/kali-desktop");
  writeFileSync(join(t.mac, "work.txt"), "owner's uncommitted work\n");

  const first = syncFleetMain(t.mac);
  expect(first.state).toBe("moved");
  expect(git(t.mac, "rev-parse", FLEET_MAIN_REF)).toBe(localMain);
  expect(syncFleetMain(t.mac).state).toBe("same");

  // Someone pushes to origin's main; nobody touches the Mac checkout.
  writeFileSync(join(t.other, "b.txt"), "2\n");
  git(t.other, "add", ".");
  git(t.other, "commit", "-q", "-m", "two");
  git(t.other, "push", "-q", "origin", "main");
  const pushed = git(t.other, "rev-parse", "HEAD");

  const second = syncFleetMain(t.mac);
  expect(second.state).toBe("moved");
  expect(second.sha).toBe(pushed);
  expect(git(t.mac, "rev-parse", FLEET_MAIN_REF)).toBe(pushed);
  // Untouched: local main, the checked-out branch, the working tree.
  expect(git(t.mac, "rev-parse", "main")).toBe(localMain);
  expect(git(t.mac, "rev-parse", "--abbrev-ref", "HEAD")).toBe(
    "feat/kali-desktop",
  );
  expect(readFileSync(join(t.mac, "work.txt"), "utf8")).toBe(
    "owner's uncommitted work\n",
  );
  expect(git(t.mac, "status", "--porcelain")).toBe("?? work.txt");
});

test("follows a main that was rewritten on origin", () => {
  const t = rig();
  syncFleetMain(t.mac);
  git(t.other, "checkout", "-q", "--orphan", "rewritten");
  git(t.other, "commit", "-q", "-m", "rewritten");
  git(t.other, "push", "-q", "--force", "origin", "rewritten:main");
  const sha = git(t.other, "rev-parse", "HEAD");
  expect(syncFleetMain(t.mac).sha).toBe(sha);
});

test("says it failed, and leaves the ref where it was, when origin cannot be reached", () => {
  const t = rig();
  syncFleetMain(t.mac);
  const before = git(t.mac, "rev-parse", FLEET_MAIN_REF);
  git(t.mac, "remote", "set-url", "origin", join(t.mac, "no-such-origin"));
  const r = syncFleetMain(t.mac);
  expect(r.state).toBe("failed");
  expect(git(t.mac, "rev-parse", FLEET_MAIN_REF)).toBe(before);
});
