// Plan task P27.SS4.SH1.T5: the builder's step-by-step and describe-the-job ways. All three ways edit one draft,
// so the same choices make the same `agent template new` call whichever way they were made in; a step does not
// let Next through while its check fails; and a drafted template (the real `agent template draft`, its model call
// faked) fills the draft and lists what was dropped, without saving anything.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { runTemplateDraft } from "../src/agent-template-draft.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("the builder's three ways (P27.SS4.SH1.T5)", () => {
  let B: Mod;
  let lib: Mod;
  const load = (f: string) =>
    import(pathToFileURL(joinPath(p, modDir, f)).href);
  beforeAll(async () => {
    B = await load("buildermodel.js");
    lib = await load("lib.js");
    await load("builderview.js");
  });
  const root = mkdtempSync(joinPath(p, tmpdir(), "fv-ways-"));
  const home = mkdtempSync(joinPath(p, tmpdir(), "fv-ways-home-"));
  mkdirSync(joinPath(p, root, ".git"), { recursive: true });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it("all three ways are ready, and the five steps are the owner's", () => {
    expect(
      B.WAYS.map((w: { id: string; ready: boolean }) => [w.id, w.ready]),
    ).toEqual([
      ["page", true],
      ["steps", true],
      ["describe", true],
    ]);
    expect(B.STEPS.map((s: { title: string }) => s.title)).toEqual([
      "Start from",
      "Role and model",
      "Kits and tools",
      "Machines and done",
      "Review and save",
    ]);
  });

  it("the same choices, made in any order or way, save the same template", () => {
    // One page: fields set as they come. Step by step: the same fields, in step order. Same draft, same call.
    const page = B.blankDraft();
    page.done = "A passing test";
    page.model = "opus";
    page.kits = ["test-first"];
    page.slug = "front-demo";
    page.from = "back-end";
    page.machines = ["mac"];
    const steps = B.blankDraft();
    steps.slug = "front-demo";
    steps.from = "back-end";
    steps.model = "opus";
    steps.kits = ["test-first"];
    steps.machines = ["mac"];
    steps.done = "A passing test";
    for (const opts of [
      { dryRun: true },
      { dryRun: false, scope: "project" },
    ]) {
      expect(JSON.stringify(B.newCall(steps, opts))).toBe(
        JSON.stringify(B.newCall(page, opts)),
      );
    }
  });

  it("Next is held by the step's own check", () => {
    const d = B.blankDraft();
    expect(B.stepProblems(0, d, null)[0]).toContain("Give it a name");
    d.slug = "Bad Name";
    expect(B.stepProblems(0, d, null).length).toBe(1);
    d.slug = "front-demo";
    expect(B.stepProblems(0, d, null)).toEqual([]);
    expect(B.stepProblems(1, d, null)).toEqual(["Checking…"]);
    const bad = B.previewOf({
      ok: false,
      out: "",
      err: "x",
      json: {
        fields: { tools: {} },
        check: {
          ok: false,
          problems: [
            { message: 'MCP server "nope" is not one FleetCommand knows' },
          ],
        },
      },
    });
    expect(B.stepProblems(2, d, bad)[0]).toContain("nope");
    const good = B.previewOf({
      ok: true,
      out: "",
      err: "",
      json: { fields: { tools: {} }, check: { ok: true, problems: [] } },
    });
    expect(B.stepProblems(2, d, good)).toEqual([]);
    expect(B.stepProblems(4, d, good)).toEqual([]);
    expect(B.stepProblems(4, B.blankDraft(), good)[0]).toContain(
      "Give it a name",
    );
  });

  it("Draft it: the real draft command's answer fills the draft, lists what it dropped and writes nothing", async () => {
    const out: string[] = [];
    const call = B.draftCall("reviews Godot netcode", { from: "", root });
    expect(call.positional).toEqual([
      "agent",
      "template",
      "draft",
      "reviews Godot netcode",
    ]);
    expect(lib.buildEngineArgs(call.positional, call.options)).toContain(
      "--json",
    );
    const code = await runTemplateDraft(
      [call.positional[3], "--json", "--root", root],
      {
        out: (l: string) => out.push(l),
        err: () => {},
        home,
        platform: p.platform,
        cwd: root,
        record: () => {},
        ask: async () => ({
          text: JSON.stringify({
            slug: "godot-netcode-reviewer",
            from: "",
            kits: ["read-only-review", "no-such-kit"],
            role: "Review netcode.",
            model: "opus",
            effort: "high",
            skills: ["no-such-skill"],
            tools: [],
            mcp: [],
            read_only: true,
            done: "A written review",
          }),
        }),
      },
    );
    const r = { ok: code === 0, out: out.join("\n"), err: "", json: null };
    const x = B.draftOf(r);
    expect(x.ok).toBe(true);
    expect(x.draft.model).toBe("opus");
    expect(x.draft.read_only).toBe(true);
    const names = x.dropped.map((d: { name: string }) => d.name);
    expect(names).toContain("no-such-skill");
    expect(B.droppedLine(x.dropped)).toContain("no-such-skill");
    // Nothing is saved by drafting.
    expect(
      existsSync(
        joinPath(p, root, ".fleet", "agents", "godot-netcode-reviewer.toml"),
      ),
    ).toBe(false);
    // It fills the one draft; a name the user typed is kept, and what the draft does not cover stays.
    const before = B.blankDraft();
    before.title = "Netcode";
    before.rank = "captain";
    before.machines = ["mac"];
    const d = B.applyDraft(before, x.draft);
    expect([
      d.slug,
      d.model,
      d.effort,
      d.readOnly,
      d.title,
      d.rank,
      d.machines,
    ]).toEqual([
      "godot-netcode-reviewer",
      "opus",
      "high",
      true,
      "Netcode",
      "captain",
      ["mac"],
    ]);
    expect(d.skills).toBeNull();
    const typed = { ...before, slug: "mine" };
    expect(B.applyDraft(typed, x.draft).slug).toBe("mine");
    // The adjusted draft is still one call: the model changed on the one-page view.
    d.model = "sonnet";
    expect(B.newCall(d).options.model).toBe("sonnet");
    expect(B.newCall(d).options["read-only"]).toBe(true);
  });

  it("a refused draft says why and fills nothing", () => {
    const x = B.draftOf({
      ok: false,
      out: "",
      err: "fleetctl agent template draft: could not reach the model (claude-code, haiku): x. Nothing was drafted.",
      json: null,
    });
    expect(x.ok).toBe(false);
    expect(x.refused).toContain("could not reach the model");
    expect(B.applyDraft(B.blankDraft(), x.draft).model).toBe("");
  });
});
