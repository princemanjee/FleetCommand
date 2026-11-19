import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

describe("fleet-view layout and mod", () => {
  const root = resolve(import.meta.dir, "..");
  const layoutPath = join(root, "layouts", "fleet-view.json");
  const modDir = join(root, "mods", "fleet-view");
  const modJsonPath = join(modDir, "mod.json");
  const libJsPath = join(modDir, "lib.js");
  const licensePath = join(modDir, "LICENSE");
  const noticePath = join(root, "NOTICE");

  it("layout file exists and references fleet-view mod", () => {
    expect(existsSync(layoutPath)).toBe(true);
    const layout = JSON.parse(readFileSync(layoutPath, "utf8"));
    expect(layout.id).toBe("root");

    // Collect all mod references in layout
    const mods: string[] = [];
    function walk(node: unknown) {
      if (!node || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      if (
        n.content &&
        typeof n.content === "object" &&
        typeof (n.content as Record<string, unknown>).mod === "string"
      ) {
        mods.push((n.content as Record<string, unknown>).mod as string);
      }
      if (Array.isArray(n.children)) {
        for (const child of n.children) {
          walk(child);
        }
      }
    }
    walk(layout);

    expect(mods.length).toBeGreaterThan(0);
    expect(mods).toContain("fleet-view");
    expect(mods).not.toContain("hyper-view");
  });

  it("mod manifest exists with name fleet-view", () => {
    expect(existsSync(modJsonPath)).toBe(true);
    const modJson = JSON.parse(readFileSync(modJsonPath, "utf8"));
    expect(modJson.name).toBe("fleet-view");
  });

  it("lib.js defines MOD constant as fleet-view", () => {
    expect(existsSync(libJsPath)).toBe(true);
    const libContent = readFileSync(libJsPath, "utf8");
    expect(libContent).toContain('export const MOD = "fleet-view";');
    expect(libContent).not.toContain('export const MOD = "hyper-view";');
  });

  it("preserves upstream MIT license and Marcel S author credit", () => {
    expect(existsSync(licensePath)).toBe(true);
    const licenseText = readFileSync(licensePath, "utf8");
    expect(licenseText).toContain("MIT License");
    expect(licenseText).toContain("Copyright (c) 2026 Marcel S");
  });

  it("NOTICE records HyperView fork base commit and carried files", () => {
    expect(existsSync(noticePath)).toBe(true);
    const noticeText = readFileSync(noticePath, "utf8");
    expect(noticeText).toContain("### HyperView");
    expect(noticeText).toContain(
      "Base Commit: d710af9bdfcaa2c51921984498ccdabb172cc47e",
    );
    expect(noticeText).toContain("layouts/fleet-view.json");
    expect(noticeText).toContain("mods/fleet-view/main.js");
  });

  it("internal command references use fleet-view prefix", () => {
    const notifierText = readFileSync(join(modDir, "notifier.js"), "utf8");
    expect(notifierText).toContain('"fleet-view.mailbox"');
    expect(notifierText).not.toContain('"hyper-view.mailbox"');

    const paletteText = readFileSync(join(modDir, "palette.js"), "utf8");
    expect(paletteText).toContain("fleet-view." + "${cmd}");
    expect(paletteText).not.toContain("hyper-view." + "${cmd}");
  });

  it("herdr-app check passes when herdr-app executable is found", () => {
    const candidates = [
      process.env.HERDR_APP_PATH,
      process.env.LOCALAPPDATA
        ? join(
            process.env.LOCALAPPDATA,
            "Programs",
            "herdr-app",
            "herdr-app.exe",
          )
        : undefined,
      "/Applications/herdr-app.app/Contents/MacOS/herdr-app",
      "herdr-app",
    ].filter(Boolean) as string[];

    let herdrBin: string | null = null;
    for (const cand of candidates) {
      if (existsSync(cand)) {
        herdrBin = cand;
        break;
      }
    }

    if (herdrBin) {
      const res = spawnSync(herdrBin, ["check", modDir], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      expect(res.status).toBe(0);
    }
  });
});
