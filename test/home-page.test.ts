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
  ["areas", "Five jobs, usually spread over many tools"],
  ["value", "Less spent per finished task, more time back"],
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
    // A section drawn by a look include carries its links in its card include (card="home-card-<x>.html").
    const withCards = (name: string) =>
      [inc(name)]
        .concat(
          [...inc(name).matchAll(/card="home-(card-[\w-]+)\.html"/g)].map((m) =>
            inc(m[1] as string),
          ),
        )
        .join("\n");
    for (const [name] of SECTIONS)
      expect(withCards(name), name).toMatch(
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
      ...inc("card-job").matchAll(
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
      expect(
        features.includes(`for g in ${group}`) ||
          features.includes(`items=${group} `),
        group,
      ).toBe(true);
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

// P24.SS2.SH1.T9: the five jobs as cards with picture slots, and the value section with measured figures only.
type Slot = {
  id: string;
  ratio: string;
  alt: string;
  file?: string | null;
  brief?: string;
  pivot?: string;
  alt_brief?: string;
  alt_alt?: string;
  use?: string;
  alt_file?: string | null;
  file_ratio?: string;
  fill?: string;
  stand_in?: string;
  label?: string;
  basis?: string;
};
type Row = {
  id: string;
  period: string;
  short: string;
  tasks: number;
  percent: number;
};
type Layer = {
  id: string;
  icon: string;
  title: string;
  does: string;
  figure?: string;
  figure_says?: string;
  label: string;
  basis: string;
};
const art = Bun.YAML.parse(read("_data/home_art.yml")) as { slots: Slot[] };
const value = Bun.YAML.parse(read("_data/home_value.yml")) as {
  measured_by: string;
  price_basis: string;
  cost_per_task: Row[];
  layers: Layer[];
  time_back: { id: string; icon: string; title: string; line: string }[];
  merged_basis: string;
  merged_per_day: {
    date: string;
    short: string;
    tasks: number;
    note?: string;
  }[];
};
const areaIds = ["coding", "devops", "bugs", "agents", "orchestration"];
const icons = read("_includes/home-icon.html");

describe("the five jobs", () => {
  const areas = inc("areas");
  test("each card has a wide and a square picture slot, an icon and a benefit line", () => {
    expect(areas).toContain(
      '{% include look-cards.html items=site.data.features.areas card="home-card-job.html" art="areas-" id="area-" %}',
    );
    const card = inc("card-job");
    for (const id of areaIds) {
      for (const r of ["16x9", "1x1"])
        expect(
          art.slots.some((s) => s.id === `areas-${id}-${r}`),
          `${id} ${r}`,
        ).toBe(true);
      expect(icons, id).toContain(`{%- when "${id}" -%}`);
      expect(card, id).toMatch(new RegExp(`${id}\\|[A-Z][^;|]+\\.`));
    }
  });

  test("all three looks are reusable includes with their own stylesheet of custom properties, one per section", () => {
    const head = read("_includes/home-head.html");
    const uses: Record<string, string> = {
      cards: "areas",
      bento: "value",
      rows: "features",
    };
    for (const [look, section] of Object.entries(uses)) {
      const look_ = read(`_includes/look-${look}.html`);
      expect(look_, look).toContain(
        `<div class="look-${look}"{% if include.vars %} style="{{ include.vars }}"{% endif %}>`,
      );
      expect(look_, look).toContain(
        "{% include {{ include.card }} item=look_item id=look_id icon=look_icon",
      );
      expect(look_, look).toContain('aria-labelledby="{{ look_id }}"');
      const css = read(`assets/css/look-${look}.css`);
      expect(css, look).toMatch(
        new RegExp(
          `\\.look-${look} \\{\\n(  --look-${look}-[\\w-]+: [^;]+;\\n)+`,
        ),
      );
      expect(head, look).toContain(`assets/css/look-${look}.css`);
      expect(inc(section), look).toContain(
        `{% include look-${look}.html items=`,
      );
    }
    for (const f of [
      "assets/css/home.css",
      "assets/js/home-page.js",
      "_includes/home-areas.html",
      "index.md",
    ])
      expect(read(f), f).not.toMatch(/data-look|areas_look|previewLook/);
    // Liquid runs inside an HTML comment: a usage example there would include itself (Jekyll's "Nesting too deep").
    for (const f of new Bun.Glob("_includes/{home,look}-*.html").scanSync(repo))
      for (const c of read(f).matchAll(/<!--([\s\S]*?)-->/g))
        expect(c[1], f).not.toMatch(/\{%-?\s*include\b/);
  });
});

describe("the picture slots", () => {
  const has = (f: string | null | undefined) =>
    expect(
      Bun.file(join(repo, "assets/img/home", f as string)).size,
      f ?? "",
    ).toBeGreaterThan(0);

  test("every art slot is 16:9, 1:1 or 4:5 with alt text, and has an alternate on one of the three themes", () => {
    const arts = art.slots.filter((s) => s.ratio !== "window");
    expect(arts.length).toBeGreaterThan(0);
    for (const s of arts) {
      expect(["16x9", "1x1", "4x5"], s.id).toContain(s.ratio);
      expect(s.id.endsWith(`-${s.ratio}`), s.id).toBe(true);
      expect(s.alt.trim().length, s.id).toBeGreaterThan(10);
      expect(s.brief?.trim().length, s.id).toBeGreaterThan(10);
      expect(["style", "metric", "vs-tools"], s.id).toContain(
        s.pivot as string,
      );
      expect(s.alt_brief?.trim().length, s.id).toBeGreaterThan(10);
      expect(s.alt_alt?.trim().length, s.id).toBeGreaterThan(10);
      expect(["main", "alt"], s.id).toContain(s.use as string);
      if (s.file) has(s.file);
      if (s.alt_file) has(s.alt_file);
      // The alternate is shown only once its picture is in.
      if (s.use === "alt") expect(s.alt_file, s.id).toBeTruthy();
    }
  });

  test("a metric alternate names only measured figures, with their label", () => {
    const figures = [
      ...value.layers.flatMap((l) =>
        l.figure ? (l.figure.match(/\d[\d.]*%/g) ?? []) : [],
      ),
      // the value chart headline, computed from the cost rows
      "92%",
    ];
    for (const s of art.slots.filter((x) => x.pivot === "metric")) {
      const nums = s.alt_brief?.match(/\d[\d.]*%?/g) ?? [];
      const shown = nums.filter((n) => !/^(1|13|15|18|20|2026)$/.test(n));
      expect(shown.length, s.id).toBeGreaterThan(0);
      for (const n of shown) expect(figures, `${s.id}: ${n}`).toContain(n);
      expect(s.alt_brief, s.id).toMatch(/measured/i);
    }
  });

  test("the product shots are FleetView screens, labelled sample data, never drawn", () => {
    const shots = art.slots.filter((s) => s.ratio === "window");
    expect(shots.map((s) => s.id).sort()).toEqual([
      "shot-agents",
      "shot-dashboard",
      "shot-decisions",
      "shot-map",
      "shot-plans",
      "shot-spend",
    ]);
    for (const s of shots) {
      expect(s.alt, s.id).toStartWith("FleetView");
      expect(s.pivot, s.id).toBeUndefined();
      if (s.file) has(s.file);
    }
    expect(read("_includes/home-art.html")).toContain(">Sample data</span>");
  });

  test("the slots are placed across the page: hero, five jobs, value, time back, install, how it works", () => {
    const placed = (name: string) =>
      [...inc(name).matchAll(/home-art\.html slot="([\w-]+)"/g)].map(
        (m) => m[1],
      );
    expect(placed("hero")).toEqual(["shot-dashboard", "hero-16x9"]);
    expect(placed("areas")).toEqual([
      "compare-16x9",
      "shot-plans",
      "shot-agents",
      "shot-map",
    ]);
    expect(placed("value")).toEqual([
      "value-16x9",
      "shot-spend",
      "value-stack-4x5",
      "value-timeback-16x9",
      "shot-decisions",
    ]);
    expect(placed("install")).toEqual(["install-16x9"]);
    expect(placed("how")).toEqual(["ranks-infographic-4x5"]);
    for (const id of art.slots
      .map((s) => s.id)
      .filter(
        (id) =>
          !id.startsWith("areas-") &&
          !id.startsWith("features-job-") &&
          !/^value-(family|travel|on-time)/.test(id),
      ))
      expect(
        ["hero", "areas", "value", "install", "how"].some((n) =>
          placed(n).includes(id),
        ),
        id,
      ).toBe(true);
  });

  test("a picture carries its alt text; a slot with no picture draws nothing", () => {
    const inc_ = read("_includes/home-art.html");
    expect(inc_).toContain('alt="{{ art_text }}"');
    expect(inc_).toContain("{%- assign art_text = art.alt -%}");
    expect(inc_).toContain("{%- assign art_text = art.alt_alt -%}");
    // No empty box with a code name on the page (site review, P24.SS3.SH1.T3).
    expect(inc_).toContain('{%- if art_file and art_file != "" -%}');
    expect(inc_).not.toContain("home-art-ph");
    expect(inc_).not.toContain("home-art-name");
  });

  test("a picture with a figure drawn in it shows its label and the basis of every figure", () => {
    for (const s of art.slots.filter((x) => x.ratio !== "window")) {
      if (s.file && /\$\s?\d|\d\s?%/.test(s.alt))
        expect(s.basis?.trim().length, s.id).toBeGreaterThan(20);
      if (s.basis) {
        expect(["Measured", "Illustrative"], s.id).toContain(s.label as string);
        if (s.label === "Measured") expect(s.basis, s.id).toMatch(/2026/);
        else expect(s.basis, s.id).toMatch(/not measurements?\b/);
      }
    }
    const inc_ = read("_includes/home-art.html");
    expect(inc_).toContain(
      "{{ art_label }}</span> {{ art_basis }}</figcaption>",
    );
  });

  test("a picture of another shape, or a stand-in, is shown whole on its own colour", () => {
    const ids = art.slots.map((s) => s.id);
    for (const s of art.slots) {
      if (s.file_ratio)
        expect(["16x9", "1x1", "4x5", "3x4"], s.id).toContain(s.file_ratio);
      if (s.fill) expect(s.fill, s.id).toMatch(/^#[0-9a-f]{6}$/i);
      if (s.stand_in) {
        expect(ids, s.id).toContain(s.stand_in);
        expect(s.stand_in, s.id).not.toBe(s.id);
      }
    }
    expect(read("assets/css/home.css")).toContain(
      ".home-art--fit img {\n  object-fit: contain;",
    );
  });

  test("the home page's link preview card is the social card picture", () => {
    const front = read("index.md");
    const img = front.match(/^og_image: (.+)$/m)?.[1] as string;
    expect(Bun.file(join(repo, img)).size).toBeGreaterThan(0);
    expect(front).toMatch(/^og_image_alt: .{20,}$/m);
    const head = read("_includes/home-head.html");
    expect(head).toContain(
      '<meta property="og:image" content="{{ page.og_image | absolute_url }}">',
    );
    expect(head).toContain(
      '<meta property="og:image:alt" content="{{ page.og_image_alt | escape }}">',
    );
  });

  test("the time-back tiles each have a square slot", () => {
    for (const t of value.time_back)
      expect(
        art.slots.some((s) => s.id === `value-${t.id}-1x1`),
        t.id,
      ).toBe(true);
  });
});

describe("the value section", () => {
  const section = inc("value");
  test("the velocity chart is drawn in code from the real merged-task counts, 13 to 20 Dec 2026", () => {
    const days = value.merged_per_day;
    expect(days.map((d) => d.tasks)).toEqual([4, 0, 5, 41, 6, 85, 86, 54]);
    expect(days.map((d) => d.date)).toEqual(
      [13, 14, 15, 16, 17, 18, 19, 20].map((n) => `2026-12-${n}`),
    );
    expect(days.at(-1)?.note).toBe("to 1 pm");
    // The same counts as the cost chart: 13 to 15 Dec add up to its 9 tasks, and 18, 19 and 20 Dec match.
    const per = (id: string) =>
      value.cost_per_task.find((r) => r.id === id)?.tasks as number;
    expect(days.slice(0, 3).reduce((n, d) => n + d.tasks, 0)).toBe(
      per("dec-13-15") as number,
    );
    expect(days.slice(5).map((d) => d.tasks)).toEqual([
      per("dec-18"),
      per("dec-19"),
      per("dec-20"),
    ]);
    expect(value.merged_basis).toMatch(/fleetctl usage[\s\S]*2026/);
    expect(section).toContain("{%- assign days = hv.merged_per_day -%}");
    expect(section).toContain('style="--h: {{ h }}%"');
    expect(art.slots.some((s) => /velocity/.test(s.id))).toBe(false);
  });

  test("no figure is typed into the section: every number is read from _data/home_value.yml", () => {
    expect(section).toContain("site.data.home_value");
    const plain = section
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/\{[{%][\s\S]*?[}%]\}/g, "");
    expect(plain).not.toMatch(
      /\$\s?\d|\d\s?%|\b\d+(\.\d+)?\s*(tokens|tasks)\b/,
    );
  });

  test("the money is labelled list-price equivalents, with who measured it, beside the chart", () => {
    expect(value.price_basis).toContain("API list-price equivalents");
    expect(value.price_basis).toContain("not the subscription bill");
    expect(value.measured_by).toContain("fleetctl usage");
    expect(section.match(/\{\{ hv\.price_basis \}\}/g)?.length).toBe(2);
  });

  test("the cost rows are the measured ones the owner was given (20 Dec 2026)", () => {
    expect(
      value.cost_per_task.map((r) => [r.short, r.tasks, r.percent]),
    ).toEqual([
      ["13-15 Dec", 9, 100],
      ["18 Dec", 85, 7.4],
      ["19 Dec", 86, 8.9],
      ["20 Dec (to 1 pm)", 54, 5.8],
    ]);
    for (const r of value.cost_per_task)
      expect(r.period, r.id).toMatch(/Dec 2026/);
    expect(section).toContain("{{ r.tasks }} merged tasks, {{ r.period }}");
  });

  test("each savings layer shows Measured with a figure, or says Not measured yet; every one has a basis", () => {
    expect(value.layers.map((l) => l.id)).toEqual([
      "cache",
      "templates",
      "local",
      "lessons",
      "director",
    ]);
    for (const l of value.layers) {
      expect(l.basis.trim().length, l.id).toBeGreaterThan(0);
      expect(icons, l.id).toContain(`{%- when "${l.icon}" -%}`);
      if (l.figure) expect(l.label, l.id).toMatch(/^Measured/);
      else expect(l.label, l.id).toBe("Not measured yet");
    }
    expect(value.layers[0]?.figure).toBe("97 to 99%");
    expect(value.layers[1]?.figure).toBe(
      "82.7% fewer tokens, 93.1% lower cost",
    );
    expect(value.layers[1]?.label).toContain("n=1");
    expect(section).toContain("{{ l.basis }}");
    expect(section).toContain("not drawn to scale");
  });

  test("the time-back band says it is our expectation, not a measurement, and holds no number", () => {
    expect(section).toContain(">Our expectation</span>");
    expect(section).toContain("Not a measurement.");
    for (const t of value.time_back) {
      expect(t.line, t.id).not.toMatch(/\d/);
      expect(icons, t.id).toContain(`{%- when "${t.icon}" -%}`);
    }
  });
});

describe("all-in-one against many tools", () => {
  const compare = Bun.YAML.parse(read("_data/home_compare.yml")) as {
    rows: { id: string; job: string; usual: string[]; here: string }[];
  };
  test("one row per job, in the cards' order, each with usual tool types and what FleetCommand does", () => {
    expect(compare.rows.map((r) => r.id)).toEqual(areaIds);
    for (const r of compare.rows) {
      expect(r.usual.length, r.id).toBeGreaterThan(0);
      expect(r.here.trim().length, r.id).toBeGreaterThan(20);
    }
    const areas = inc("areas");
    expect(areas).toContain("site.data.home_compare.rows");
    expect(areas).toContain('<th scope="col">Usually takes</th>');
  });

  test("the usual tools are kinds of tool in plain text: no product names and no logos", () => {
    const brands =
      /\b(GitHub|GitLab|Jira|Linear|Asana|Trello|Slack|Teams|Discord|Jenkins|CircleCI|Copilot|Cursor|Notion|Excel|Sheets|VS ?Code|TeamViewer|Datadog|Sentry|Docker|Kubernetes)\b/i;
    for (const r of compare.rows)
      for (const u of r.usual) {
        expect(u, r.id).not.toMatch(brands);
        expect(u, r.id).toMatch(/^[a-z]/);
      }
    const table = inc("areas").split("home-compare")[1] ?? "";
    expect(table).not.toMatch(/<img|<svg[^>]*logo/i);
  });
});
