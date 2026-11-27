// Task P8.SS1.SH1.T10, seen in the owner's window once Neovim was installed: the Editor's file tree (Files button,
// Ctrl+B, the start screen) failed every time with "Invalid buffer id: 2". lazy.nvim leaves its progress diagnostics
// on its own window's buffer; the editor's start closes that window, the buffer goes, the diagnostics stay, and the
// Snacks explorer reads every diagnostic's buffer name. They are dropped before each open of the tree.
import { describe, expect, it } from "bun:test";
import { joinPath, type Platform } from "../src/paths.ts";

const p = { platform: process.platform as Platform };
const initLua = joinPath(
  p,
  import.meta.dir,
  "..",
  "mods",
  "fleet-view",
  "nvim",
  "init.lua",
);

describe("Editor file tree with lazy.nvim's leftover diagnostics (T10)", () => {
  it("drops diagnostics on buffers that no longer exist", async () => {
    const src = await Bun.file(initLua).text();
    expect(src).toContain("local function drop_dead_diagnostics()");
    expect(src).toContain(
      "if d.bufnr and not vim.api.nvim_buf_is_valid(d.bufnr) then pcall(vim.diagnostic.reset, d.namespace, d.bufnr) end",
    );
  });

  it("every open of the tree drops them first", async () => {
    const src = await Bun.file(initLua).text();
    const opens = src.split("\n").filter((l) => /Snacks\.explorer\(/.test(l));
    expect(opens.length).toBe(3);
    const lines = src.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i] ?? "";
      if (!/Snacks\.explorer\(/.test(l)) continue;
      const here = `${lines[i - 1] ?? ""}\n${l}`;
      expect(here).toContain("drop_dead_diagnostics()");
    }
    // Defined before its first use (a Lua local).
    expect(src.indexOf("local function drop_dead_diagnostics()")).toBeLessThan(
      src.indexOf("drop_dead_diagnostics();"),
    );
  });
});
