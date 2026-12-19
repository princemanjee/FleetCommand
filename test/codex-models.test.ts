// Task P10.SS1.SH1.T147: the Codex class's default (cheapest) model must be one Codex itself
// lists. `gpt-5.1-codex-mini` was gone from Codex 0.172 ("does not exist or you do not have
// access to it" on the Mac) and nothing noticed until a real dispatch failed.
//
// The live check asks the installed Codex for its model catalog with `codex debug models
// --bundled` (the catalog shipped in the binary: no network, no sign-in) in a throwaway
// CODEX_HOME, so the owner's own Codex home is never read or written. It is skipped only where
// no `codex` program is installed.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findShipClass, unwrapNpmShim } from "../src/adapters.ts";
import { codexListedModels } from "../src/codex-models.ts";

const codex = findShipClass("codex");

describe("codexListedModels", () => {
  test("keeps the models Codex lists, drops hidden ones", () => {
    const catalog = JSON.stringify({
      models: [
        { slug: "gpt-6.2-sol", visibility: "list" },
        { slug: "gpt-6-luna", visibility: "list" },
        { slug: "codex-auto-review", visibility: "hide" },
        { visibility: "list" },
      ],
    });
    expect(codexListedModels(catalog)).toEqual(["gpt-6.2-sol", "gpt-6-luna"]);
  });

  test("reads the catalog after any warning lines Codex prints first", () => {
    const out = `WARNING: something\n${JSON.stringify({ models: [{ slug: "a", visibility: "list" }] })}`;
    expect(codexListedModels(out)).toEqual(["a"]);
  });

  test("an unreadable catalog is an error, never an empty list", () => {
    expect(() => codexListedModels("not json")).toThrow();
    expect(() => codexListedModels(JSON.stringify({ x: 1 }))).toThrow();
  });
});

const program = Bun.which("codex");

describe("the codex class's default model", () => {
  test("is the cheapest current model, gpt-6-luna", () => {
    expect(codex?.cheapModel).toBe("gpt-6-luna");
  });

  test.skipIf(program === null)(
    "is in the installed Codex's own model list",
    () => {
      const home = mkdtempSync(join(tmpdir(), "codex-models-"));
      try {
        // On Windows `codex` is an npm batch shim, which spawnSync cannot start: run what it runs.
        const argv = unwrapNpmShim(program as string) ?? [program as string];
        const r = spawnSync(
          argv[0] as string,
          [...argv.slice(1), "debug", "models", "--bundled"],
          {
            env: { ...process.env, CODEX_HOME: home },
            encoding: "utf8",
            windowsHide: true,
            timeout: 60_000,
          },
        );
        expect(r.status).toBe(0);
        const listed = codexListedModels(r.stdout);
        expect(listed.length).toBeGreaterThan(0);
        expect(listed).toContain(codex?.cheapModel as string);
      } finally {
        rmSync(home, { recursive: true, force: true, maxRetries: 5 });
      }
    },
    90_000,
  );
});
