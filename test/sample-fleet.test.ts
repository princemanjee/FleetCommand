// The interactive sample fleet (task P24.SS2.SH1.T8): the sample data holds no real machine name, home path, key or
// cost; it is shaped like FleetCommand's plan and ledger records; the files the page reads are generated from it and
// current; and the test page makes no network call and shows a picture and caption without JavaScript.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  build,
  DATA_JS_PATH,
  DEMO_DIR,
  JSON_PATH,
  localNames,
  privacyProblems,
  type SampleFleet,
  SVG_PATH,
  shapeProblems,
} from "../scripts/sample-fleet.ts";

const jsonText = readFileSync(JSON_PATH, "utf8");
const fleet = JSON.parse(jsonText) as SampleFleet;
const html = readFileSync(join(DEMO_DIR, "sample-fleet.html"), "utf8");
const app = readFileSync(join(DEMO_DIR, "sample-fleet.js"), "utf8");

describe("the sample data", () => {
  test("holds no real machine name, home path, key or cost", () => {
    expect(privacyProblems(jsonText, localNames())).toEqual([]);
  });

  test("is labelled sample data", () => {
    expect(fleet.sample).toBe(true);
    expect(fleet.label).toBe("Sample data");
  });

  test("is shaped like the plan and ledger records, with one Task to open in full", () => {
    expect(shapeProblems(fleet)).toEqual([]);
  });

  test("gives costs as tokens only", () => {
    for (const a of fleet.agents) expect(Number.isInteger(a.tokens)).toBe(true);
    expect(jsonText).not.toMatch(/"(cost|usd|price|spend)"/i);
  });
});

describe("the privacy check", () => {
  const base = JSON.parse(jsonText) as SampleFleet;
  const withTitle = (title: string) => {
    const f = structuredClone(base);
    f.plan.items[0] = { ...f.plan.items[0], title } as (typeof f.plan.items)[0];
    return JSON.stringify(f);
  };

  test.each([
    ["a real machine name", "Runs on rog tonight", "a real name (rog)"],
    ["this machine's name", "Runs on test-host-xyz", "a real name"],
    ["a Mac home path", "Saved in /Users/someone/code", "a home path"],
    ["a Linux home path", "Saved in /home/someone/code", "a home path"],
    ["a Windows home path", "Saved in C:\\Users\\someone", "a home path"],
    ["a home shortcut", "Saved in ~/code", "a home path"],
    ["an API key", "key sk-abcdefghijklmnop", "an API key"],
    ["a GitHub token", "ghp_abcdefghijklmnopqrstu", "a GitHub token"],
    ["a dollar cost", "This Task cost $4.20", "a cost in money"],
    ["a cost in USD", "This Task cost 4 USD", "a cost in money"],
  ])("refuses %s", (_what, title, problem) => {
    const found = privacyProblems(withTitle(title), ["test-host-xyz"]);
    expect(found.some((p) => p.includes(problem))).toBe(true);
  });

  test("refuses a money field", () => {
    const f = structuredClone(base) as unknown as {
      agents: Record<string, unknown>[];
    };
    f.agents[0] = { ...f.agents[0], cost: 3 };
    expect(
      privacyProblems(JSON.stringify(f)).some((p) =>
        p.includes("a money field"),
      ),
    ).toBe(true);
  });

  test("passes words that only contain a real name", () => {
    expect(
      privacyProblems(withTitle("Show progress on the frog page")),
    ).toEqual([]);
  });
});

describe("the generated files", () => {
  const out = build(jsonText, localNames());

  test("are current with sample-fleet.json (rerun bun scripts/sample-fleet.ts)", () => {
    expect(out.problems).toEqual([]);
    expect(readFileSync(DATA_JS_PATH, "utf8")).toBe(out.dataJs);
    expect(readFileSync(SVG_PATH, "utf8")).toBe(out.svg);
  });

  test("the data script sets exactly the JSON", () => {
    const text = readFileSync(DATA_JS_PATH, "utf8");
    const body = text
      .slice(text.indexOf("= ") + 2)
      .trim()
      .replace(/;$/, "");
    expect(JSON.parse(body)).toEqual(fleet);
  });

  test("the picture is labelled sample data", () => {
    expect(out.svg).toContain("Sample data");
    expect(out.svg).toContain("<title");
  });
});

describe("the test page", () => {
  const refs = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map(
    (m) => m[1] as string,
  );

  test("loads only local files that exist", () => {
    expect(refs.length).toBeGreaterThan(0);
    for (const r of refs) {
      expect(r).not.toMatch(/^(https?:)?\/\//);
      expect(() => readFileSync(join(DEMO_DIR, r))).not.toThrow();
    }
  });

  test("reads the sample data through its generated script", () => {
    expect(refs).toContain("sample-fleet.data.js");
    expect(html.indexOf("sample-fleet.data.js")).toBeLessThan(
      html.indexOf('src="sample-fleet.js"'),
    );
  });

  test("the screen script makes no network call", () => {
    expect(app).not.toMatch(
      /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|import\s*\(/,
    );
    expect(app).not.toMatch(/https?:\/\//);
  });

  test("labels it sample data", () => {
    expect(html).toContain("Sample data");
    expect(app).toContain("fleet.label");
  });

  test("shows the picture and a caption without JavaScript", () => {
    const ns = html.match(/<noscript>([\s\S]*?)<\/noscript>/)?.[1] ?? "";
    expect(ns).toContain('src="sample-fleet.svg"');
    expect(ns).toMatch(/alt="Sample data[^"]+"/);
    expect(ns).toMatch(/<figcaption>Sample data\.[^<]+<\/figcaption>/);
  });

  test("the screen is keyboard reachable: real buttons, tabs with arrow keys, a focusable Task heading", () => {
    expect(app).toContain('role: "tablist"');
    expect(app).toMatch(/ArrowRight[\s\S]*ArrowLeft[\s\S]*Home[\s\S]*End/);
    expect(app).toContain('"aria-expanded"');
    expect(app).toMatch(
      /h\("h3", \{ className: "sf-task-title", tabindex: "-1" \}/,
    );
    expect(app).not.toMatch(/h\("(div|span|li)", \{[^}]*onclick/);
  });
});
