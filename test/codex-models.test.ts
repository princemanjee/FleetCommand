// Task P10.SS1.SH1.T147: the Codex class's default (cheapest) model must be one Codex itself
// lists. `gpt-5.1-codex-mini` was gone from Codex 0.172 ("does not exist or you do not have
// access to it" on the Mac) and nothing noticed until a real dispatch failed.
//
// Nothing here runs the machine's own `codex`: a broken one failed every check on the Mac (task
// P30.SS1.SH1.T49). `bun dev/codex-models-live.ts` asks the installed Codex, by hand after an upgrade.
import { describe, expect, test } from "bun:test";
import { findShipClass } from "../src/adapters.ts";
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

describe("the codex class's default model", () => {
  test("is the cheapest current model, gpt-6-luna", () => {
    expect(codex?.cheapModel).toBe("gpt-6-luna");
  });
});
