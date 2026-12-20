// `fleetctl agent template set` (task P27.SS3.SH1.T2, ADR 0013 / D4): the project scope writes the
// repo's copy silently (overwrite, no --force), the fleet scope writes no file and opens a reviewed
// FleetCommand Task holding the whole new template plus the reason, and validation runs before any
// write so a failing set changes nothing.
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runTemplateCommand,
  savedTemplatePath,
} from "../src/agent-templates.ts";
import { parseToml } from "../src/toml.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-template-set-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A home with the skills the built-in templates need: plain-skill plus plugin caches. */
function fakeHome(name: string): string {
  const home = join(base, name);
  const skill = (dir: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "---\nname: x\n---\nbody\n");
  };
  // The embedded builder needs mattpocock-skills:tdd (the plugin name is the folder before it).
  skill(
    join(
      home,
      ".claude",
      "plugins",
      "cache",
      "market",
      "mattpocock-skills",
      "1.0.0",
      "skills",
      "tdd",
    ),
  );
  skill(join(home, ".claude", "skills", "plain-skill"));
  return home;
}

/** A project repo with its own copy of the built-in template, ready to be changed. */
function projectWith(name: string): string {
  const root = join(base, name);
  mkdirSync(join(root, ".fleet", "agents"), { recursive: true });
  return root;
}

function run(args: string[], home: string, root?: string) {
  const out: string[] = [];
  const err: string[] = [];
  return runTemplateCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home,
    platform: process.platform as "win32",
    ...(root === undefined ? {} : { cwd: root }),
  }).then((code) => ({ code, out: out.join("\n"), err: err.join("\n") }));
}

describe("fleetctl agent template set: project scope", () => {
  const home = fakeHome("set-home");

  test("set builder --effort high writes the project copy and show says so", async () => {
    const root = projectWith("set-effort");
    const r = await run(
      [
        "set",
        "builder",
        "--effort",
        "high",
        "--scope",
        "project",
        "--root",
        root,
      ],
      home,
      root,
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain("updated");

    const file = savedTemplatePath(root, "builder", {
      platform: process.platform as "win32",
      home,
    });
    expect(existsSync(file)).toBe(true);
    const table = parseToml(readFileSync(file, "utf8"));
    expect(table.effort).toBe("high");
    // Everything else survives the rewrite.
    expect(table.model).toBe("sonnet");
    expect(table.class).toBe("claude-code");
    expect(table.skills as string[]).toContain("mattpocock-skills:tdd");

    const show = await run(["show", "builder", "--root", root], home, root);
    expect(show.code).toBe(0);
    expect(show.out).toContain("repo copy (overrides the built-in one)");
    expect(show.out).toContain('effort = "high"');
  });

  test("set --model opus writes the project copy and dispatch in the project uses opus", async () => {
    const root = projectWith("set-model");
    const r = await run(
      [
        "set",
        "builder",
        "--model",
        "opus",
        "--scope",
        "project",
        "--root",
        root,
      ],
      home,
      root,
    );
    expect(r.code).toBe(0);
    const file = savedTemplatePath(root, "builder", {
      platform: process.platform as "win32",
      home,
    });
    expect(parseToml(readFileSync(file, "utf8")).model).toBe("opus");
    const show = await run(["show", "builder", "--root", root], home, root);
    expect(show.out).toContain('model = "opus"');
  });

  test("a set with a bad model for the class is refused and writes nothing", async () => {
    const root = projectWith("set-bad-model");
    const r = await run(
      [
        "set",
        "builder",
        "--model",
        "gpt-9",
        "--scope",
        "project",
        "--root",
        root,
      ],
      home,
      root,
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("gpt-9");
    expect(
      existsSync(
        savedTemplatePath(root, "builder", {
          platform: process.platform as "win32",
          home,
        }),
      ),
    ).toBe(false);
  });

  test("a set naming a missing skill is refused and writes nothing", async () => {
    const root = projectWith("set-bad-skill");
    const r = await run(
      [
        "set",
        "builder",
        "--skills",
        "does-not-exist",
        "--scope",
        "project",
        "--root",
        root,
      ],
      home,
      root,
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("does-not-exist");
    expect(
      existsSync(
        savedTemplatePath(root, "builder", {
          platform: process.platform as "win32",
          home,
        }),
      ),
    ).toBe(false);
  });

  test("the default scope is project", async () => {
    const root = projectWith("set-default");
    const r = await run(
      ["set", "builder", "--effort", "high", "--root", root],
      home,
      root,
    );
    expect(r.code).toBe(0);
    expect(
      existsSync(
        savedTemplatePath(root, "builder", {
          platform: process.platform as "win32",
          home,
        }),
      ),
    ).toBe(true);
  });
});

describe("fleetctl agent template set: fleet scope", () => {
  const home = fakeHome("fleet-set-home");

  test("--dry-run prints the Task it would add and writes nothing", async () => {
    const root = projectWith("fleet-dry");
    const r = await run(
      [
        "set",
        "builder",
        "--effort",
        "high",
        "--scope",
        "fleet",
        "--why",
        "test",
        "--dry-run",
        "--root",
        root,
      ],
      home,
      root,
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain("Task");
    expect(r.out).toContain("test");
    // No template file: fleet scope never writes one.
    expect(
      existsSync(
        savedTemplatePath(root, "builder", {
          platform: process.platform as "win32",
          home,
        }),
      ),
    ).toBe(false);
    // And nothing changed in the repo: the built-in builder still stands.
    const show = await run(["show", "builder", "--root", root], home, root);
    expect(show.out).toContain("built-in");
    expect(show.out).toContain('effort = "medium"');
  });
});
