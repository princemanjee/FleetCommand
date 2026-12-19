// scripts/vendor-design-systems.ts (P24.SS1.SH1.T1): copies, rescopes, writes SOURCE.md, refuses a zip without the expected files.
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import {
  checkHyperrealAngles,
  EXPECTED_FILES,
  parseArgs,
  type ReactFetcher,
  rescopeTokens,
  SYSTEMS,
  vendorDesignSystems,
} from "../scripts/vendor-design-systems.ts";

const tmp = mkdtempSync(join(tmpdir(), "vendor-ds-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A minimal zip writer (deflate), enough to build fixtures. */
function makeZip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const comp = deflateRawSync(data);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE((12 << 5) | 5, 12); // date: 2024-12-05
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const rec = Buffer.concat([local, nameBuf, comp]);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(8, 10);
    c.writeUInt16LE(((2024 - 1980) << 9) | (12 << 5) | 5, 14);
    c.writeUInt32LE(comp.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([c, nameBuf]));
    parts.push(rec);
    offset += rec.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

const HYPER_CSS =
  '/* Hyperreal */\n:root, [data-theme="light"] {\n  --panel-shadow: 1px 2px 2px oklch(0.2 0.04 263 / 0.35), 3px 6px 6px oklch(0.2 0.04 263 / 0.3); /* shadow */\n  --primary: red;\n}\n[data-theme="dark"] {\n  --primary: blue;\n}\n:root {\n  --font: sans-serif;\n}\n.hyp-display {\n  font-size: 3rem;\n}\n';
const HYPER_BUNDLE =
  '.hyp-m-panel::before{content:"";position:absolute;top:calc(var(--d) * -1);left:calc(var(--d) * -1)}\n.x{background:linear-gradient(135deg,red,blue)}';
const TERM_CSS =
  ':root, [data-theme="dark"] {\n  --text: green;\n}\n.display {\n  font-size: 2rem;\n}\n';

function fixtureZips(dir: string, drop?: { zip: string; file: string }) {
  mkdirSync(dir, { recursive: true });
  for (const sys of SYSTEMS) {
    const files: Record<string, string> = {
      [`${sys.root}/README.md`]: "readme",
      [`${sys.root}/tokens.css`]:
        sys.slug === "hyperreal" ? HYPER_CSS : TERM_CSS,
      [`${sys.root}/components/bundle.css`]:
        sys.slug === "hyperreal" ? HYPER_BUNDLE : ".t{}",
      [`${sys.root}/components/bundle.js`]: "var a=1;",
    };
    if (drop && drop.zip === sys.zip) delete files[`${sys.root}/${drop.file}`];
    writeFileSync(join(dir, sys.zip), makeZip(files));
  }
}

const fakeReact: ReactFetcher = async (pkg) =>
  Buffer.from(`/* ${pkg.name} umd */`);

function tree(dir: string, base = dir): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) Object.assign(out, tree(p, base));
    else
      out[p.slice(base.length).replaceAll("\\", "/")] = readFileSync(p, "utf8");
  }
  return out;
}

describe("vendor-design-systems", () => {
  test("copies the three files of each system, React, and SOURCE.md", async () => {
    const zips = join(tmp, "a-zips");
    const out = join(tmp, "a-out");
    fixtureZips(zips);
    await vendorDesignSystems({
      zipsDir: zips,
      outDir: out,
      fetchReact: fakeReact,
    });
    const t = tree(out);
    for (const slug of ["hyperreal", "terminal"])
      for (const f of EXPECTED_FILES)
        expect(t[`/${slug}/${f.to}`]).toBeDefined();
    expect(t["/vendor/react.production.min.js"]).toContain("react umd");
    const source = t["/SOURCE.md"] ?? "";
    expect(source).toContain("Hyperreal 3D.zip");
    expect(source).toContain("Terminal.zip");
    expect(source).toContain("2024-12-05");
    expect(source).toMatch(/hyperreal\/bundle\.js.*[0-9a-f]{64}/);
  });

  test("a second run gives the same files and the same SOURCE.md", async () => {
    const zips = join(tmp, "b-zips");
    const out = join(tmp, "b-out");
    fixtureZips(zips);
    await vendorDesignSystems({
      zipsDir: zips,
      outDir: out,
      fetchReact: fakeReact,
    });
    const first = tree(out);
    await vendorDesignSystems({
      zipsDir: zips,
      outDir: out,
      fetchReact: async () => {
        throw new Error("must not fetch again");
      },
    });
    expect(tree(out)).toEqual(first);
  });

  test("a zip missing an expected file is refused with its name, and nothing is written", async () => {
    const zips = join(tmp, "c-zips");
    const out = join(tmp, "c-out");
    fixtureZips(zips, { zip: "Terminal.zip", file: "components/bundle.js" });
    await expect(
      vendorDesignSystems({
        zipsDir: zips,
        outDir: out,
        fetchReact: fakeReact,
      }),
    ).rejects.toThrow("Terminal/components/bundle.js");
    expect(() => readdirSync(out)).toThrow();
  });

  test("rescoped tokens set no custom property on :root and sit under the wrapper", async () => {
    const zips = join(tmp, "d-zips");
    const out = join(tmp, "d-out");
    fixtureZips(zips);
    await vendorDesignSystems({
      zipsDir: zips,
      outDir: out,
      fetchReact: fakeReact,
    });
    for (const [slug, wrapper] of [
      ["hyperreal", "ds-hyperreal"],
      ["terminal", "ds-terminal"],
    ] as const) {
      const css = readFileSync(join(out, slug, "tokens.scoped.css"), "utf8");
      expect(css).not.toContain(":root");
      expect(css).toContain(`.${wrapper}`);
    }
    const h = readFileSync(join(out, "hyperreal", "tokens.scoped.css"), "utf8");
    expect(h).toContain('.ds-hyperreal, .ds-hyperreal[data-theme="light"] {');
    expect(h).toContain('.ds-hyperreal[data-theme="dark"] {');
    expect(h).toContain(".ds-hyperreal .hyp-display {");
  });

  test("no file under the output names a CDN", async () => {
    const zips = join(tmp, "e-zips");
    const out = join(tmp, "e-out");
    fixtureZips(zips);
    await vendorDesignSystems({
      zipsDir: zips,
      outDir: out,
      fetchReact: fakeReact,
    });
    for (const body of Object.values(tree(out)))
      expect(body).not.toMatch(
        /unpkg|jsdelivr|cdnjs|googleapis|cloudflare|cdn\./i,
      );
  });

  test("the angle check passes the owner's angles and flags a difference without changing anything", () => {
    const ok = checkHyperrealAngles(HYPER_BUNDLE, "", HYPER_CSS);
    expect(ok.differences).toEqual([]);
    expect(ok.extrusionDeg).toBe(225);
    const bad = checkHyperrealAngles(
      HYPER_BUNDLE.replace("135deg", "225deg"),
      "",
      HYPER_CSS,
    );
    expect(bad.differences.join()).toContain("225°, the owner's is 135°");
  });

  test("rescopeTokens refuses an at-rule", () => {
    expect(() =>
      rescopeTokens("@media (x) { :root { --a: 1 } }", "ds-x"),
    ).toThrow("at-rule");
  });

  test("parseArgs needs --zips", () => {
    expect(() => parseArgs([])).toThrow("usage");
    expect(parseArgs(["--zips", "/x"]).zips).toBe("/x");
  });
});
