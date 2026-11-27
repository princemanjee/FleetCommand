// Task P8.SS1.SH1.T10, seen in the owner's window: a Mac's Editor tab (Neovim on this PC, oil.nvim over SSH) stayed
// empty and Files said "Loading" forever. Logging oil's lines proved it: under ConPTY the first line oil collects is
// "<ConPTY codes>===READY===", so its exact "===READY===" check never matched. The editor strips the codes first.
import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
// The first line oil collected in the owner's window (Windows OpenSSH under ConPTY).
const SEEN =
  "\u001b[?9001h\u001b[?1004h\u001b[?25l\u001b[2J\u001b[m\u001b[2;1H\u001b]0;C:\\Windows\\System32\\OpenSSH\\ssh.EXE\u0007\u001b[?25h===READY===";

describe("oil over SSH from Windows: ConPTY codes do not hide the ready marker (T10)", () => {
  it("init.lua strips the codes before oil reads its lines, on Windows only", async () => {
    const src = await Bun.file(initLua).text();
    expect(src).toContain('if vim.fn.has("win32") == 1 then');
    expect(src).toContain(
      'local ok, C = pcall(require, "oil.adapters.ssh.connection")',
    );
    expect(src).toContain(
      '(l:gsub("\\27%][^\\7]*\\7", ""):gsub("\\27%[[%d;?]*[%a@]", ""))',
    );
    expect(src).toContain('if ev.data == "oil.nvim" then patch_oil_ssh() end');
  });

  const nvim =
    process.platform === "win32"
      ? "C:\\Program Files\\Neovim\\bin\\nvim.exe"
      : "/opt/homebrew/bin/nvim";
  it.skipIf(!existsSync(nvim))(
    "the same patterns turn the line seen into the marker",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "fv-oil-"));
      const lua = join(dir, "t.lua");
      writeFileSync(
        lua,
        [
          `local l = ${JSON.stringify(SEEN)
            .replace(/\\u001b/g, "\\27")
            .replace(/\\u0007/g, "\\7")}`,
          'local s = (l:gsub("\\27%][^\\7]*\\7", ""):gsub("\\27%[[%d;?]*[%a@]", ""))',
          "io.stdout:write(s)",
        ].join("\n"),
      );
      const r = spawnSync(nvim, ["-l", lua], {
        encoding: "utf8",
        timeout: 20000,
      });
      expect(r.stdout).toBe("===READY===");
    },
  );
});
