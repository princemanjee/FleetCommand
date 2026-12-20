// A template's skills are wanted (task P10.SS1.SH1.T177): the marketplace lookup and the
// install step of src/template-skills.ts, on a throwaway home.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  findPluginMarketplace,
  NO_PLUGIN_INSTALL_ENV,
  settleTemplateSkills,
} from "../src/template-skills.ts";

const home = mkdtempSync(join(tmpdir(), "fleetctl-tpl-skills-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const plugins = join(home, ".claude", "plugins");
const market = join(home, "m");
mkdirSync(join(market, ".claude-plugin"), { recursive: true });
writeFileSync(
  join(market, ".claude-plugin", "marketplace.json"),
  JSON.stringify({ plugins: [{ name: "listed" }] }),
);
mkdirSync(plugins, { recursive: true });
writeFileSync(
  join(plugins, "known_marketplaces.json"),
  JSON.stringify({ mk: { installLocation: market } }),
);
const opts = { home, skillsDir: join(home, "lib"), builtinDir: null };

describe("template skills on this machine", () => {
  test("a known marketplace that lists the plugin is found; others are not", () => {
    expect(findPluginMarketplace("listed", { home })).toBe("mk");
    expect(findPluginMarketplace("unlisted", { home })).toBeUndefined();
    expect(
      findPluginMarketplace("listed", { home: join(home, "none") }),
    ).toBeUndefined();
  });

  test("only a listed plugin is installed; the rest are returned as missing", () => {
    const calls: string[] = [];
    const r = settleTemplateSkills(["listed:a", "unlisted:b", "plain"], "t", {
      ...opts,
      install: (p, m) => {
        calls.push(`${p}@${m}`);
        const dir = join(plugins, "cache", m, p, "1", "skills", "a");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "SKILL.md"), "---\nname: a\n---\n");
        return { ok: true, detail: "" };
      },
    });
    expect(calls).toEqual(["listed@mk"]);
    expect(r.installed).toEqual(["listed@mk"]);
    expect(r.missing.map((m) => m.name)).toEqual(["unlisted:b", "plain"]);
    rmSync(join(plugins, "cache"), { recursive: true, force: true });
  });

  test(`${NO_PLUGIN_INSTALL_ENV}=1 or install: false never installs`, () => {
    let called = 0;
    const install = () => {
      called++;
      return { ok: true, detail: "" };
    };
    const off = settleTemplateSkills(["listed:a"], "t", {
      ...opts,
      install,
      env: { [NO_PLUGIN_INSTALL_ENV]: "1" },
    });
    expect(called).toBe(0);
    expect(off.missing.map((m) => m.name)).toEqual(["listed:a"]);
    settleTemplateSkills(["listed:a"], "t", { ...opts, install: false });
    expect(called).toBe(0);
  });
});
