// Plan task P27.SS3.SH1.T3: Agents > Templates. The page's model turns `agent template list|show --json` into rows
// and a draft, and a draft into the `agent template set` call (scope project|fleet). Same in PowerShell and zsh.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import {
  KNOWN_MCP_SERVERS,
  TEMPLATE_MACHINES,
} from "../src/agent-templates.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("Agents > Templates (P27.SS3.SH1.T3)", () => {
  let M: Mod;
  let lib: Mod;
  const load = (f: string) =>
    import(pathToFileURL(joinPath(p, modDir, f)).href);
  beforeAll(async () => {
    M = await load("templatesmodel.js");
    lib = await load("lib.js");
    await load("templatesview.js");
  });

  const show = {
    slug: "builder",
    title: "Builder agent",
    source: "built-in",
    path: "agents/templates/builder.toml",
    fields: {
      role: "builds",
      class: "claude-code",
      model: "sonnet",
      effort: "medium",
      skills: ["a:b"],
      machines: [],
      tools: { allow: ["Read", "Bash"], mcp: [], read_only: false },
      done: { checked_by: "the First Mate", steps: "Check passes." },
    },
    check: { ok: true, problems: [] },
    skills: [],
    load: { skills: 1, tools: 6, mcp_servers: 0 },
  };

  it("keeps the lists the page offers equal to fleetctl's", () => {
    expect(M.MCP_SERVERS).toEqual([...KNOWN_MCP_SERVERS]);
    expect(M.MACHINES).toEqual([...TEMPLATE_MACHINES]);
  });

  it("makes rows in the order fleetctl listed them", () => {
    const rows = M.rowsOf({
      templates: [
        {
          slug: "z",
          rank: "captain",
          class: "claude-code",
          model: "opus",
          effort: "high",
          source: "built-in",
          check: { ok: true, problems: 0 },
        },
        {
          slug: "a",
          rank: "commander",
          class: "codex",
          model: "gpt-5",
          effort: "low",
          source: "project",
          check: { ok: false, problems: 2 },
        },
      ],
    });
    expect(rows.map((r: { slug: string }) => r.slug)).toEqual(["z", "a"]);
    expect(rows[1].ok).toBe(false);
    expect(M.sourceWord("project-override")).toBe("This project's copy");
  });

  it("sends only what changed, with --scope", () => {
    const orig = M.draftOf(show);
    const changes = M.changesOf({ ...orig, effort: "high" }, orig);
    expect(changes).toEqual({ effort: "high" });
    const call = M.setCall("builder", changes, {
      scope: "project",
      root: "/r",
    });
    expect(call.positional).toEqual(["agent", "template", "set", "builder"]);
    expect(call.options).toEqual({
      scope: "project",
      root: "/r",
      effort: "high",
    });
    expect(lib.buildEngineArgs(call.positional, call.options)).toEqual([
      "agent",
      "template",
      "set",
      "builder",
      "--scope",
      "project",
      "--root",
      "/r",
      "--effort",
      "high",
    ]);
  });

  it("a fleet save carries its reason, and a list change joins with commas", () => {
    const call = M.setCall(
      "builder",
      { skills: ["a", "b"], tools: [] },
      { scope: "fleet", why: " faster ", root: "" },
    );
    expect(call.options).toEqual({
      scope: "fleet",
      skills: "a,b",
      tools: "",
      why: "faster",
    });
  });

  it("reads the refusal fleetctl prints, without its own heading", () => {
    const err =
      'fleetctl agent template set: invalid changes to builder:\n  model "gpt-5" is not a model of class claude-code';
    expect(M.refusalOf(err)).toEqual([
      'model "gpt-5" is not a model of class claude-code',
    ]);
    expect(
      M.refusalOf(
        'invalid changes to builder:\n  model "gpt-5" is not a model of class claude-code',
      ),
    ).toEqual(['model "gpt-5" is not a model of class claude-code']);
    expect(M.refusalOf("")).toEqual(["fleetctl gave no reason"]);
  });

  it("names the Task a fleet save opened and the file a project save wrote", () => {
    expect(
      M.savedOf(
        "Task P27.SS9.SH1.T4 created in FleetCommand's plan for the builder change",
        "fleet",
      ).task,
    ).toBe("P27.SS9.SH1.T4");
    expect(
      M.savedOf(
        "Template builder updated in /r/.fleet/agents/builder.toml",
        "project",
      ).file,
    ).toBe("/r/.fleet/agents/builder.toml");
  });

  it("puts the list over the template in a narrow window (P30.SS1.SH1.T27)", () => {
    // 779: the page's width in a 1900 wide window with both side panels open, where the fields ran out of the card.
    expect(M.layoutOf(1500)).toEqual({ narrow: false, slim: false });
    expect(M.layoutOf(779)).toEqual({ narrow: true, slim: false });
    expect(M.layoutOf(527)).toEqual({ narrow: true, slim: true });
    expect(M.layoutOf(undefined)).toEqual({ narrow: false, slim: false });
  });

  it("states the per-turn load", () => {
    expect(M.loadLine(show.load)).toBe("1 skill, 6 tools, 0 MCP servers");
  });

  it("reads the template calls without dropping kept answers", () => {
    expect(lib.isReadCall(["agent", "template", "list"])).toBe(true);
    expect(lib.isReadCall(["agent", "template", "set", "builder"])).toBe(false);
  });
});
