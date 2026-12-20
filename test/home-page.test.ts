// The home page (P24.SS2.SH1.T5): index.md on _layouts/home.html, in the words the owner approved
// (.scratch/site-redo/copy.md, P24.SS2.SH1.T3.D1). These tests read what a visitor and the publish get: the
// approved headings in every section, the demos from the one real run, the feature views from _data/features.yml,
// savings only from _data/savings.yml with the word Estimate and a basis on each, no money, and a manual link in
// every section. The page itself is checked in Chrome (widths, keyboard, reduced motion, no script) by the Task's
// try-it steps; the built-site link check runs in `bun run pages:publish -- --dry-run`.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rebuild, type Run, runDataScript } from "../scripts/demo-static.ts";

const repo = join(import.meta.dir, "..");
const read = (rel: string) => readFileSync(join(repo, rel), "utf8");
const inc = (name: string) => read(`_includes/home-${name}.html`);
const run = JSON.parse(read("assets/demo/run.json")) as Run;
const vtt = read("assets/demo/captions.vtt");

/** Every section include the layout draws for the home page, with the approved heading it must carry. */
const SECTIONS: [string, string][] = [
  ["hero", "Install on a Mac or Linux"],
  ["story-bug", "One bug, followed from the report to the merged fix"],
  ["areas", "Five jobs that usually take five tools"],
  ["features", "Find what FleetCommand does for you"],
  ["savings", "What it saved on a real fleet"],
  ["story-fleet", "Your machines, your models, your costs"],
  ["how", "One supervisor, many agents, and you"],
  ["numbers", "From one working fleet"],
  ["works-with", "Works with the agents and machines you already have"],
  ["install", "Install in one line"],
  ["questions", "Questions"],
];

describe("index.md", () => {
  const home = read("index.md");
  test("is on the home layout with the approved headline and sentence", () => {
    expect(home).toMatch(/^layout: home$/m);
    expect(home).toMatch(/^home_sections: true$/m);
    expect(home).toMatch(
      /^headline: Run a fleet of AI coding agents on your own machines$/m,
    );
    expect(home).toContain(
      "FleetCommand plans the work, starts an agent on each task in its own copy of your repository, checks the result before it merges, and brings you only what needs a person.",
    );
    expect(home).toContain(
      "Coding, devops, bug tracking, agents and orchestration, in one tool.",
    );
  });

  test("keeps the site's tag include in the head", () => {
    expect(inc("head")).toMatch(/^\{% include tag\.html %\}$/m);
  });
});

describe("the sections", () => {
  test("every section the owner chose is drawn, in the approved order, with its approved heading", () => {
    const layout = read("_layouts/home.html");
    const order = [...layout.matchAll(/\{% include home-([\w-]+)\.html %\}/g)]
      .map((m) => m[1] as string)
      .filter((n) => SECTIONS.some(([s]) => s === n));
    expect(order).toEqual(SECTIONS.map(([s]) => s));
    for (const [name, heading] of SECTIONS)
      expect(inc(name), name).toContain(heading);
  });

  test("every section links to its manual", () => {
    for (const [name] of SECTIONS)
      expect(inc(name), name).toMatch(
        /\{% include home-doc\.html to="?[\w/#.-]*"? %\}|include home-doc\.html to=\w+/,
      );
  });

  test("the story keeps only the steps the recorded run shows (copy note 6): no 'saved as it moves' panel", () => {
    const story = inc("story-bug");
    expect(story).not.toContain("The work is saved as it moves");
    for (const step of [
      "Step 1. The bug is filed.",
      "Step 2. The supervisor starts an agent.",
      "Step 3. The agent works in its own copy.",
      "Step 4. The check runs before the merge.",
      "Step 5. The fix is accepted, merged and the bug closes.",
    ])
      expect(story).toContain(step);
  });
});

describe("the demos", () => {
  test("the hero's replay and the video's caption list are exactly run.json and captions.vtt", () => {
    for (const rel of [
      "_includes/home-demo-run.html",
      "_includes/home-story-bug.html",
    ]) {
      const text = read(rel);
      expect(rebuild(text, run, vtt), rel).toBe(text);
    }
    expect(read("_includes/home-demo-run.html")).toContain(
      "<!-- demo:transcript:start --><span",
    );
    expect(inc("story-bug")).toContain(
      "<!-- demo:captions:start -->\n<li data-cue-start",
    );
  });

  test("run.data.js is the same session, so the replay plays from a page opened from disk", () => {
    expect(read("assets/demo/run.data.js")).toBe(runDataScript(run));
    expect(read("assets/demo/player.js")).toContain(
      "window.FleetCommandDemoRun",
    );
  });

  test("every line of an area card's small demo is a line of the real run, copied exactly", () => {
    const lines = new Set(
      run.lines.map((l) => (l.k === "cmd" ? `$ ${l.s}` : l.s)),
    );
    const snips = [
      ...inc("areas").matchAll(
        /<pre class="home-demo-snip"[^>]*>([\s\S]*?)<\/pre>/g,
      ),
    ];
    expect(snips.length).toBe(1);
    const body = (snips[0]?.[1] as string)
      .replace(/\{%-?[\s\S]*?-?%\}/g, "\n")
      .replace(/<[^>]+>/g, "");
    const shown = body
      .split("\n")
      .map((l) => l.replace(/&quot;/g, '"'))
      .filter((l) => l.trim() !== "");
    expect(shown.length).toBe(10);
    for (const l of shown) expect(lines.has(l), l).toBe(true);
  });

  test("the video is muted, never autoplays, has captions and a poster", () => {
    const story = inc("story-bug");
    expect(story).toMatch(/<video controls muted playsinline preload="none"/);
    expect(story).not.toContain("autoplay");
    expect(story).toContain('<track kind="captions"');
    expect(story).toContain("poster.jpg");
  });

  test("the sample fleet is mounted, labelled sample data, with a picture for no script", () => {
    const fleet = inc("story-fleet");
    expect(fleet).toContain("data-sample-fleet");
    expect(fleet).toContain("Sample data");
    expect(fleet).toMatch(
      /<noscript>[\s\S]*sample-fleet\.svg[\s\S]*<\/noscript>/,
    );
    const layout = read("_layouts/home.html");
    for (const s of [
      "run.data.js",
      "player.js",
      "sample-fleet.data.js",
      "sample-fleet.js",
      "home-page.js",
    ])
      expect(layout).toContain(
        `assets/${s.startsWith("home") ? "js" : "demo"}/${s}`,
      );
  });
});

describe("the features", () => {
  const features = inc("features");
  test("three views from _data/features.yml, by job, by area and by team size", () => {
    for (const [tab, group] of [
      ["By job", "site.data.features.jobs"],
      ["By the five areas", "site.data.features.areas"],
      ["By team size", "site.data.features.sizes"],
    ]) {
      expect(features).toContain(`>${tab}</button>`);
      expect(features).toContain(`>${tab}</h3>`);
      expect(features).toContain(`for g in ${group}`);
    }
  });

  test("without JavaScript all three views show: the panels start shown and the tab list starts hidden", () => {
    const panels = [
      ...features.matchAll(/<div class="hyp-tabpanel[^"]*"([^>]*)>/g),
    ];
    expect(panels.length).toBe(3);
    for (const p of panels) expect(p[1]).not.toContain("hidden");
    expect(features).toMatch(/role="tablist"[^>]*hidden/);
  });

  test("the tabs work by keyboard: arrow keys, Home and End move the selection and the focus", () => {
    const js = read("assets/js/home-page.js");
    for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"])
      expect(js).toContain(`"${key}"`);
    expect(js).toContain("t.tabIndex = on ? 0 : -1");
  });

  test("the card lines and the group openings are the approved words", () => {
    const data = read("_data/features.yml");
    for (const line of [
      "Run Claude Code, Codex, Antigravity, OpenCode, Perplexity in Chrome or a local model, and send any of them a message while it works.",
      "Agents build each task in an isolated copy of your repository, so work in progress never touches your main branch.",
      "Someone used to ask for a status round. Now one screen shows every project and machine, and decisions are recorded with their answer. Product direction and money are still yours.",
      "One person and a few agents on one or two machines. Install in one line, add a task, and review what comes back.",
    ])
      expect(data).toContain(line);
    expect(data).not.toContain("; now ");
  });
});

describe("the savings", () => {
  const savings = inc("savings");
  const js = read("assets/js/home-page.js");
  test("every figure and ratio comes from _data/savings.yml and shows its Estimate label and basis line", () => {
    expect(savings).toContain("site.data.savings");
    expect(savings.match(/\{\{ fig\.label \}\}/g)?.length).toBe(1);
    expect(savings).toContain("{{ fig.basis_line }}");
    expect(savings).toContain("{{ r.label }}");
    expect(savings).toContain("{{ r.basis_line }}");
    // No number is typed into the section: every value is read from the data.
    expect(savings.replace(/\{[{%][\s\S]*?[}%]\}/g, "")).not.toMatch(
      /\b\d[\d,.]*\s*(tokens|hours|%)/,
    );
  });

  test("no money anywhere in the savings, the numbers or the calculator", () => {
    for (const [name, text] of [
      ["savings", savings],
      ["numbers", inc("numbers")],
      ["num", read("_includes/home-num.html")],
      ["home-page.js", js],
    ])
      expect(text, name).not.toMatch(/\$\s?\d|\bdollars?\b|\bUSD\b|€|£/i);
  });

  test("the calculator takes team size and agent hours, and its ratios show as a table without JavaScript", () => {
    expect(savings).toMatch(
      /<label[^>]*for="calc-team"[^>]*>Team size \(people\)</,
    );
    expect(savings).toMatch(
      /<label[^>]*for="calc-hours"[^>]*>Agent hours a week</,
    );
    expect(savings).toMatch(/<form class="home-calc-form" data-calc hidden/);
    expect(savings).toContain('<table class="hyp-table');
    expect(savings).toContain("{{ home_savings.ratios | jsonify }}");
  });

  test("each calculator result names the basis of every ratio it applies, and applies only recorded ratios", () => {
    for (const id of [
      "unattended-hours-per-task",
      "tokens-per-task",
      "share-time-waiting-on-a-person",
      "share-merged-without-redo",
    ])
      expect(js).toContain(`byId.get("${id}")`);
    expect(js).toContain("item.append(document.createTextNode(r.basis_line))");
    expect(js).toMatch(/if \(applied\.length\)\s*v\.append/);
  });
});

describe("the numbers and the installers", () => {
  test("the numbers are the four counts only", () => {
    const numbers = inc("numbers");
    const fields = [...numbers.matchAll(/home_numbers\.(\w+)/g)].map(
      (m) => m[1],
    );
    expect([...new Set(fields)].sort()).toEqual([
      "agents_run",
      "machines",
      "merges",
      "tasks_done",
    ]);
  });

  test("the three installers already served from the site, each with a Copy button", () => {
    const root = read("_includes/home-root.html");
    for (const f of ["install.sh", "install.ps1", "install.cmd"])
      expect(root).toContain(`{{ home_site }}/${f}`);
    const install = inc("install");
    for (const v of ["home_install_sh", "home_install_ps1", "home_install_cmd"])
      expect(install).toContain(`cmd=${v} `);
    expect(read("_includes/home-copy-line.html")).toMatch(
      /<button type="button"[^>]*data-copy="\{\{ include\.id \}\}"[^>]*hidden>Copy<\/button>/,
    );
  });
});
