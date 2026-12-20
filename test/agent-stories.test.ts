// Build an agent backwards from user stories (task P27.SS4.SH1.T6).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  analyseStories,
  composeStory,
  formatStories,
  parseStories,
  renderProposal,
  runFromStories,
  STORY_ACTIONS,
  STORY_OBJECTS,
  STORY_ROLES,
  type Story,
} from "../src/agent-stories.ts";
import { loadTemplates, toAgentTemplate } from "../src/agent-templates.ts";
import { parseToml } from "../src/toml.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-stories-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const STORIES = `# Orders
As a client I want to view a record in a table so that I can check my order status.
Given I am signed in
When I open the orders table
Then I see only my own orders
And I cannot change them
Outcome: a client sees their orders and no one else's

Story 2: As an employee I want to edit a record in a table so that I can correct a mistake.
Given I am signed in as an employee
When I change the address on an order
Then the table shows the new address
Outcome: the order record holds the corrected address

As an admin I want to export a report so that I can share it with finance.
Given orders exist
When I ask for the monthly report
Then a file with every order of the month is written
Outcome: a monthly report file exists
`;

function run(args: string[], files: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = runFromStories(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: base,
    readFile: (p) => {
      const t = files[p];
      if (t === undefined) throw new Error("no such file");
      return t;
    },
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("the drop-downs", () => {
  test("hold the common roles, actions and objects", () => {
    expect(STORY_ROLES).toEqual(
      expect.arrayContaining(["user", "client", "employee", "admin"]),
    );
    expect(STORY_ACTIONS).toEqual(
      expect.arrayContaining([
        "view",
        "create",
        "edit",
        "delete",
        "approve",
        "export",
      ]),
    );
    expect(STORY_OBJECTS).toEqual(
      expect.arrayContaining(["a record in a table", "a file", "a report"]),
    );
  });

  test("a story assembled from them reads in the standard form", () => {
    expect(
      composeStory({
        role: "client",
        action: "view",
        object: "a record in a table",
        benefit: "I can check my order",
      }),
    ).toBe(
      "As a client I want to view a record in a table so that I can check my order.",
    );
    expect(
      composeStory({
        role: "employee",
        action: "edit",
        object: "a file",
        benefit: "",
      }),
    ).toBe("As an employee I want to edit a file.");
  });
});

describe("parseStories", () => {
  test("reads role, action, object, benefit, criteria and outcome", () => {
    const { stories, problems } = parseStories(STORIES);
    expect(problems).toEqual([]);
    expect(stories).toHaveLength(3);
    expect(stories[0]).toMatchObject({
      n: 1,
      role: "client",
      action: "view",
      object: "a record in a table",
      benefit: "I can check my order status",
      givens: ["I am signed in"],
      whens: ["I open the orders table"],
      thens: ["I see only my own orders", "I cannot change them"],
      outcome: "a client sees their orders and no one else's",
    });
    expect(stories[1]?.role).toBe("employee");
    expect(stories[2]?.action).toBe("export");
  });

  test("formatStories is the reverse of parseStories", () => {
    const { stories } = parseStories(STORIES);
    expect(parseStories(formatStories(stories)).stories).toEqual(stories);
  });

  test("names what a story lacks and guesses nothing", () => {
    const { problems } = parseStories(
      "As a user I want to view a file\nGiven I am here\n",
    );
    expect(problems.map((p) => p.message)).toEqual([
      expect.stringContaining("no Then line"),
      expect.stringContaining("no Outcome line"),
    ]);
    expect(parseStories("nothing here").problems[0]?.message).toContain(
      "no story found",
    );
  });
});

describe("analyseStories", () => {
  const stories = parseStories(STORIES).stories;

  test("ties every skill, tool and server to the stories that need it", () => {
    const p = analyseStories(stories);
    const sql = p.skills.find((s) => s.name === "pl-terminals:sql-terminal");
    expect(sql?.stories).toEqual([1, 2]);
    expect(sql?.why).toContain("database");
    expect(
      p.skills.find((s) => s.name.includes("tech-writer"))?.stories,
    ).toEqual([3]);
    expect(p.tools.find((t) => t.name === "Read")?.stories).toEqual([1, 2, 3]);
    expect(p.tools.find((t) => t.name === "Edit")?.stories).toEqual([2, 3]);
    for (const n of [...p.skills, ...p.tools, ...p.mcp]) {
      expect(n.stories.length).toBeGreaterThan(0);
      expect(n.why).not.toBe("");
    }
  });

  test("view-only stories give a read-only, cheap template with no write tool", () => {
    const view: Story[] = [
      parseStories(
        "As a user I want to view a record in a table so that I can see it.\nThen it is shown\nOutcome: shown",
      ).stories[0] as Story,
    ];
    const p = analyseStories(view);
    expect(p.readOnly).toBe(true);
    expect(p.tools.map((t) => t.name)).toEqual(["Read", "Grep", "Glob"]);
    expect(p.model).toBe("haiku");
    expect(p.effort).toBe("low");
  });

  test("a delete raises the effort and names the story", () => {
    const del = parseStories(
      "As an admin I want to delete a record in a table so that old data goes.\nThen it is gone\nOutcome: gone",
    ).stories;
    const p = analyseStories(del);
    expect(p.effort).toBe("high");
    expect(p.model).toBe("opus");
    expect(p.effortWhy).toContain("S1");
  });

  test("web research stories get the search tools and the docs server", () => {
    const s = parseStories(
      "As a developer I want to search library docs so that I use the API right.\nThen the answer cites the docs\nOutcome: cited",
    ).stories;
    const p = analyseStories(s);
    expect(p.mcp.map((m) => m.name)).toContain("context7");
    expect(p.tools.map((t) => t.name)).toContain("WebSearch");
  });

  test("the proposal is the same every time", () => {
    expect(JSON.stringify(analyseStories(stories))).toBe(
      JSON.stringify(analyseStories(stories)),
    );
  });

  test("the rendered template is a valid template that keeps the stories in its brief", () => {
    const p = analyseStories(stories);
    const toml = renderProposal(p);
    const t = parseToml(toml);
    expect(t.slug).toBe(p.slug);
    expect(p.slug).toBe("client-view-record-table");
    expect(toml).toContain("# skill pl-terminals:sql-terminal: S1, S2:");
    const lines = (t.brief as { lines: string[] }).lines.join("\n");
    expect(lines).toContain("As a client I want to view a record in a table");
    expect(lines).toContain("Expected outcome: a monthly report file exists");
  });
});

describe("fleetctl agent template from-stories", () => {
  test("prints a proposal and writes nothing without --save", () => {
    const r = run(["stories.txt"], { "stories.txt": STORIES });
    expect(r.code).toBe(0);
    expect(r.out).toContain("pl-terminals:sql-terminal  [S1, S2]");
    expect(r.out).toContain("not saved");
    expect(loadTemplates({ repoRoot: base }).map((t) => t.slug)).not.toContain(
      "client-view-record-table",
    );
  });

  test("--save writes a repo template that loads and checks", () => {
    const r = run(["stories.txt", "--save", "--slug", "orders-agent"], {
      "stories.txt": STORIES,
    });
    expect(r.code).toBe(0);
    const file = join(base, ".fleet", "agents", "orders-agent.toml");
    expect(readFileSync(file, "utf8")).toContain('slug = "orders-agent"');
    const t = loadTemplates({ repoRoot: base }).find(
      (x) => x.slug === "orders-agent",
    );
    expect(t?.source).toBe("repo");
    expect(toAgentTemplate(t as never).tools.allow).toContain("Edit");
  });

  test("a saved template is not replaced without --force", () => {
    const again = run(["stories.txt", "--save", "--slug", "orders-agent"], {
      "stories.txt": STORIES,
    });
    expect(again.code).toBe(1);
    expect(again.err).toContain("--force");
    const forced = run(
      ["stories.txt", "--save", "--force", "--slug", "orders-agent"],
      { "stories.txt": STORIES },
    );
    expect(forced.code).toBe(0);
  });

  test("refuses a file with a story that lacks an outcome, naming it", () => {
    const r = run(["bad.txt"], {
      "bad.txt": "As a user I want to view a file\nThen it shows\n",
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain("story S1: no Outcome line");
  });

  test("a missing file, a bad slug and a bad option are refused", () => {
    expect(run(["nope.txt"]).err).toContain("cannot read nope.txt");
    expect(
      run(["s.txt", "--slug", "Bad Slug"], { "s.txt": STORIES }).err,
    ).toContain("lower-case words");
    expect(run(["s.txt", "--wat"], { "s.txt": STORIES }).code).toBe(1);
    expect(run([]).err).toContain(
      "Usage: fleetctl agent template from-stories",
    );
  });

  test("--json gives the proposal and the template text", () => {
    const r = run(["s.txt", "--json"], { "s.txt": STORIES });
    const j = JSON.parse(r.out);
    expect(j.proposal.skills.length).toBeGreaterThan(0);
    expect(j.saved).toBeNull();
    expect(parseToml(j.toml).rank).toBe("commander");
  });
});
