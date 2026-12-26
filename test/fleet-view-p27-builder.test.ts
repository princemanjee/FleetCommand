// Plan task P27.SS4.SH1.T3: the New agent builder (one page). The page's model turns one draft into the
// `agent template new` call, and the preview it shows is fleetctl's own `--dry-run --json` answer: the test runs the
// real command code on the same choices and checks the page's reading of it (fields, check, blocked save).
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { runTemplateNew } from "../src/agent-template-new.ts";
import {
  EDIT_TOOLS,
  ORCHESTRATOR_RANKS,
  TEMPLATE_RANKS,
} from "../src/agent-templates.ts";
import { BASH_LIMITED_RANKS } from "../src/level-bash.ts";
import { SHELL_HELD_CLASSES } from "../src/level-template.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { setRecordElements } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("the New agent builder (P27.SS4.SH1.T3)", () => {
  let B: Mod;
  let lib: Mod;
  const load = (f: string) =>
    import(pathToFileURL(joinPath(p, modDir, f)).href);
  beforeAll(async () => {
    B = await load("buildermodel.js");
    lib = await load("lib.js");
    await load("builderview.js");
    await load("templatesview.js");
  });

  // What fleetctl prints for the same call, as the page asks it (the real command, in a throwaway project and home).
  const root = mkdtempSync(joinPath(p, tmpdir(), "fv-bld-"));
  const home = mkdtempSync(joinPath(p, tmpdir(), "fv-bld-home-"));
  mkdirSync(joinPath(p, root, ".git"), { recursive: true });
  // A stand-in home holding the skills back-end and the Test-first kit name, so the check can find them.
  for (const [plugin, name] of [
    ["mattpocock-skills", "tdd"],
    ["mattpocock-skills", "codebase-design"],
  ] as const) {
    const dir = joinPath(
      p,
      home,
      ".claude",
      "plugins",
      "cache",
      "market",
      plugin,
      "1.0.0",
      "skills",
      name,
    );
    mkdirSync(dir, { recursive: true });
    writeFileSync(joinPath(p, dir, "SKILL.md"), "---\nname: x\n---\nbody\n");
  }
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  async function fleetctl(call: { positional: string[]; options: object }) {
    const out: string[] = [];
    const err: string[] = [];
    const args = lib
      .buildEngineArgs(call.positional, call.options)
      .slice(3) as string[];
    const code = await runTemplateNew(args, {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      home,
      platform: p.platform,
      cwd: root,
    });
    return {
      code,
      out: out.join("\n"),
      err: err.join("\n"),
    };
  }
  const asHp = (r: { code: number; out: string; err: string }) =>
    r.code === 0
      ? { ok: true, out: r.out, json: JSON.parse(r.out), err: "" }
      : { ok: false, out: r.out, json: null, err: r.err };

  it("makes the call from one draft: only what was chosen is sent", () => {
    const d = B.blankDraft();
    d.slug = "godot-netcode";
    d.from = "back-end";
    d.kits = ["test-first", "godot"];
    d.model = "opus";
    const call = B.newCall(d, { dryRun: true, root: "/r" });
    expect(call.positional).toEqual([
      "agent",
      "template",
      "new",
      "godot-netcode",
    ]);
    expect(lib.buildEngineArgs(call.positional, call.options)).toEqual([
      "agent",
      "template",
      "new",
      "godot-netcode",
      "--from",
      "back-end",
      "--kit",
      "test-first,godot",
      "--model",
      "opus",
      "--root",
      "/r",
      "--dry-run",
      "--json",
    ]);
  });

  it("a save drops --dry-run, adds the scope and, for every project, the reason", () => {
    const d = B.blankDraft();
    d.slug = "x";
    const mine = B.newCall(d, { dryRun: false, scope: "project", why: "no" });
    expect(mine.options["dry-run"]).toBeUndefined();
    expect(mine.options.scope).toBe("project");
    expect(mine.options.why).toBeUndefined();
    const all = B.newCall(d, {
      dryRun: false,
      scope: "fleet",
      why: " for all ",
    });
    expect(all.options).toMatchObject({ scope: "fleet", why: "for all" });
  });

  it("a list a user edits is sent whole; an untouched list is not sent", () => {
    const d = B.blankDraft();
    d.slug = "x";
    expect(B.newCall(d).options.mcp).toBeUndefined();
    const prev = {
      fields: { tools: { allow: ["Read"], mcp: ["context7"] }, skills: ["a"] },
    };
    d.mcp = B.addTo(d, "mcp", prev, "nope");
    expect(d.mcp).toEqual(["context7", "nope"]);
    expect(B.newCall(d).options.mcp).toBe("context7,nope");
    d.mcp = B.removeFrom(d, "mcp", prev, "context7");
    d.mcp = B.removeFrom(d, "mcp", prev, "nope");
    expect(B.newCall(d).options.mcp).toBe(""); // an empty list clears the field
  });

  it("names a bad name before fleetctl does", () => {
    expect(B.slugProblem("")).toContain("Give it a name");
    expect(B.slugProblem("Bad Name")).toContain("lower-case");
    expect(B.slugProblem("godot-netcode")).toBe("");
  });

  it("the preview is what fleetctl prints for the same choices", async () => {
    const d = B.blankDraft();
    d.slug = "builder-test";
    d.from = "back-end";
    d.kits = ["test-first"];
    d.model = "opus";
    const r = await fleetctl(B.newCall(d, { dryRun: true, root }));
    expect(r.code).toBe(0);
    const pv = B.previewOf(asHp(r));
    expect(pv.ok).toBe(true);
    expect(pv.fields.model).toBe("opus");
    expect(pv.fields.kits).toEqual(["test-first"]);
    expect(pv.fields.skills).toContain("mattpocock-skills:tdd");
    expect(pv.fields.tools.allow).toContain("Bash(bun test:*)");
    expect(B.saveBlockers(d, pv)).toEqual([]);
    expect(B.loadLine(B.loadOf(pv.fields))).toMatch(
      /^\d+ skills?, \d+ tools?, \d+ MCP servers?$/,
    );
    // Same text the command line prints, so the page shows exactly it.
    expect(JSON.parse(r.out).text).toBe(pv.text);
  });

  it("an unknown MCP server is shown with fleetctl's words and blocks the save", async () => {
    const d = B.blankDraft();
    d.slug = "builder-bad";
    d.from = "back-end";
    d.mcp = ["context7", "nope"];
    const r = await fleetctl(B.newCall(d, { dryRun: true, root }));
    expect(r.code).toBe(1); // a failing check still prints its JSON
    const pv = B.previewOf(asHp(r));
    expect(pv.ok).toBe(false);
    expect(pv.problems.join(" ")).toContain(
      'MCP server "nope" is not one FleetCommand knows',
    );
    const lines = B.checkLines(pv);
    expect(lines.some((l: { ok: boolean }) => !l.ok)).toBe(true);
    expect(B.saveBlockers(d, pv).join(" ")).toContain('"nope"');
  });

  it("a refusal with no JSON (a name already taken) blocks the save too", async () => {
    const d = B.blankDraft();
    d.slug = "builder";
    const r = await fleetctl(B.newCall(d, { dryRun: true, root }));
    const pv = B.previewOf(asHp(r));
    expect(pv.fields).toBeNull();
    expect(pv.refused).toContain("already a template");
    expect(B.saveBlockers(d, pv).length).toBeGreaterThan(0);
  });

  it("will not save before the check has answered or without a name", () => {
    const d = B.blankDraft();
    expect(B.saveBlockers(d, null).length).toBe(2);
  });

  // Task P28.SS2.SH1.T2: the page offered Commander, Lieutenant and Captain only.
  it("offers every rank a template can have, top first, each with the guard's rule", () => {
    expect(B.RANKS.map(([id]: [string]) => id)).toEqual(
      TEMPLATE_RANKS.filter((r) => r !== "first-mate"),
    );
    expect(B.rankId("first-mate")).toBe("machine");
    for (const rank of TEMPLATE_RANKS) {
      const rule = B.rankRule(rank);
      expect(rule).not.toBe("");
      const orchestrator = ORCHESTRATOR_RANKS.includes(rank);
      expect(`${rank}: ${rule.includes("edits no code")}`).toBe(
        `${rank}: ${orchestrator}`,
      );
      expect(`${rank}: ${rule.includes("Every tool call is checked")}`).toBe(
        `${rank}: ${BASH_LIMITED_RANKS.includes(rank)}`,
      );
      if (orchestrator && !BASH_LIMITED_RANKS.includes(rank))
        for (const tool of EDIT_TOOLS) expect(rule).toContain(tool);
      if (BASH_LIMITED_RANKS.includes(rank))
        for (const cls of SHELL_HELD_CLASSES) expect(rule).toContain(cls);
    }
  });

  it("an orchestrator's rank on a building template fails the check and names the template to start from", async () => {
    const d = B.blankDraft();
    d.slug = "my-commodore";
    d.from = "back-end";
    d.rank = "commodore";
    const ask = async () =>
      B.previewOf(asHp(await fleetctl(B.newCall(d, { dryRun: true, root }))));
    const bad = await ask();
    expect(bad.fields.rank).toBe("commodore");
    expect(bad.ok).toBe(false);
    expect(bad.problems.join("\n")).toContain("rank commodore) allows Edit");
    expect(B.rankStart("commodore", d.from, bad)).toBe("commodore");
    expect(B.rankStart("commander", d.from, bad)).toBe("");
    // The line beside the greyed-out Save says why, whenever something blocks the save.
    expect(B.whyNotSaved(d, bad)).toBe(
      `The check fails: fix the ${bad.problems.length} problems listed above`,
    );
    expect(B.whyNotSaved(d, null)).toBe("Checking…");
    expect(B.whyNotSaved(B.blankDraft(), bad)).toContain("Give it a name");
    expect(B.whyNotSaved(d, { ok: true, refused: "", problems: [] })).toBe("");
    d.from = "commodore";
    const good = await ask();
    // The stand-in home has none of its skills; nothing else is wrong with it.
    expect(good.problems.filter((x: string) => !/skill/i.test(x))).toEqual([]);
    expect(B.rankStart("commodore", d.from, good)).toBe("");
  });

  it("a line break typed in Role or Done means is a space in the template", () => {
    const d = B.blankDraft();
    d.role = " Builds screens\r\n  and checks them.\n";
    d.done = "One\n\ntwo";
    const o = B.newCall(d).options;
    expect(o.role).toBe("Builds screens and checks them.");
    expect(o.done).toBe("One two");
  });

  it("a button that is off takes no click", () => {
    setRecordElements(true);
    try {
      const ops = (disabled: boolean) =>
        lib
          .button({ accent: "#ffffff" }, "b", "Save", () => {}, { disabled })
          .__ops.map(([name]: [string]) => name) as string[];
      expect(ops(false)).toContain("on_click");
      expect(ops(true)).not.toContain("on_click");
      expect(ops(true)).not.toContain("hover");
      expect(ops(true)).toContain("cursor_not_allowed");
    } finally {
      setRecordElements(false);
    }
  });

  it("reads kits from fleetctl's tables", () => {
    const kits = B.kitsOfList(
      "SLUG              TITLE             COPY      WHAT\ntest-first        Test-first        built-in  Write the failing test first.\nread-only-review  Read-only review  built-in  Read code and report.",
    );
    expect(kits.map((k: { slug: string }) => k.slug)).toEqual([
      "test-first",
      "read-only-review",
    ]);
    expect(kits[1].title).toBe("Read-only review");
    const detail = B.kitDetailOf(
      '# test-first: built-in, agents/kits/test-first.toml\nslug = "test-first"\nskills = ["mattpocock-skills:tdd"]\ntools = ["Bash(bun test:*)"]\nmcp = []\nread_only = false\n',
    );
    expect(B.kitSummary(detail)).toBe("tdd; Bash(bun test:*)");
  });

  it("sets a Task's agent with plan set --agent", () => {
    const call = B.useOnTaskCall(" P1.T2 ", "godot-netcode", "/r");
    expect(lib.buildEngineArgs(call.positional, call.options)).toEqual([
      "plan",
      "set",
      "P1.T2",
      "--agent",
      "godot-netcode",
      "--root",
      "/r",
    ]);
    expect(lib.isReadCall(call.positional)).toBe(false);
  });

  it("the dry run is a read (kept, shared); a real save is a change", () => {
    const d = B.blankDraft();
    d.slug = "x";
    const dry = B.newCall(d, { dryRun: true });
    const real = B.newCall(d, { dryRun: false });
    expect(
      lib.isReadCall(lib.buildEngineArgs(dry.positional, dry.options)),
    ).toBe(true);
    expect(
      lib.isReadCall(lib.buildEngineArgs(real.positional, real.options)),
    ).toBe(false);
    expect(lib.isReadCall(["agent", "kit", "list"])).toBe(true);
  });

  it("the three ways are named, and all are built (P27.SS4.SH1.T5)", () => {
    expect(B.WAYS.map((w: { id: string }) => w.id)).toEqual([
      "page",
      "steps",
      "describe",
    ]);
    expect(B.WAYS.filter((w: { ready: boolean }) => w.ready).length).toBe(3);
  });

  it("saves what the real command saves, and says where", async () => {
    const d = B.blankDraft();
    d.slug = "builder-saved";
    d.from = "back-end";
    d.kits = ["test-first"];
    const r = await fleetctl(
      B.newCall(d, { dryRun: false, scope: "project", root }),
    );
    expect(r.code).toBe(0);
    const pv = B.previewOf(asHp(r));
    expect(pv.saved).toBe(true);
    expect(B.savedLine(pv, "project")).toContain("builder-saved.toml");
  });
});
