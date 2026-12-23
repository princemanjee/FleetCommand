// Task P30.SS1.SH1.T23: the seven Linux containers join the Mac's live store over Docker networking.
// Reads the shipped files only; no Docker, no store.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dir, "..", "containers", "linux");

test("every container maps host.docker.internal to the Mac, so the join never needs the Tailscale address", () => {
  const c = readFileSync(join(dir, "compose.yaml"), "utf8");
  const services = c.match(/^ {4}container_name: fc-/gm)?.length ?? 0;
  expect(services).toBe(7);
  expect(c.match(/- "host\.docker\.internal:host-gateway"/g)?.length).toBe(7);
  expect(c).not.toMatch(/100\.\d+\.\d+\.\d+/);
});

test("the keeper joins again at every pass, so a restart or an upgrade never leaves a container unjoined", () => {
  const s = readFileSync(join(dir, "fleet-install.sh"), "utf8");
  expect(s).toContain("livestore join --if-needed");
  const loop = s.slice(s.indexOf("--watch)"));
  expect(loop).toContain("join_store");
  // the hub is the Mac's own sector name, which the Mac writes beside the relay key; and the watcher (the feeder) is kept running
  expect(s).toContain("/run/fleet/mac/mac-name");
  expect(s).toContain("watch --background");
  expect(
    readFileSync(
      join(import.meta.dir, "..", "scripts", "linux-fleet-join.ts"),
      "utf8",
    ),
  ).toContain('"mac-name"');
  expect(s).not.toMatch(/livestore join[^\n]*100\.\d+/);
});
