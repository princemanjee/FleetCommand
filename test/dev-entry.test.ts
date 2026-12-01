// `fleetctl dev ...` (decision D23): the dev gates live in the top-level dev folder, which the
// product loads only at run time and only from a source checkout.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { DEV_SOURCE_ONLY, runDevEntry } from "../src/dev-entry.ts";

test("from source, `dev gate 1` routes to the dev gates as before", async () => {
  const out: string[] = [];
  const err: string[] = [];
  // A bad flag reaches the gate's own usage without starting a core.
  const code = await main(
    ["dev", "gate", "1", "--bogus"],
    (l) => out.push(l),
    (l) => err.push(l),
  );
  expect(code).toBe(1);
  expect(err.join("\n")).toContain(
    "Usage: fleetctl dev gate 1 [--class <ship class>]",
  );
  expect(err.join("\n")).not.toContain(DEV_SOURCE_ONLY);
});

test("without the dev entry on disk, dev commands say they need a source checkout and exit non-zero", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-dev-entry-"));
  try {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runDevEntry(
      ["gate", "1"],
      { out: (l) => out.push(l), err: (l) => err.push(l) },
      join(dir, "dev", "index.ts"),
    );
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err).toEqual([DEV_SOURCE_ONLY]);
    expect(DEV_SOURCE_ONLY).toContain("source checkout");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
