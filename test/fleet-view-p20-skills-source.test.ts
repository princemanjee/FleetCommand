// Task P20.SS4.SH1.T2: a Task's skills show in FleetView with where each came from (built-in or the owner's
// library), read on the spacedock's own machine. The owner's copy of a skill wins over a built-in of the same name.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { skillSources } from "../src/skills.ts";

const base = mkdtempSync(join(tmpdir(), "fc-skillsrc-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const mk = (root: string, name: string) => {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, "SKILL.md"), `---\nname: ${name}\n---\n`);
};
const builtin = join(base, "builtin");
const library = join(base, "library");
mk(builtin, "decisions");
mk(builtin, "shared");
mk(library, "shared");
mk(library, "mine");

describe("skillSources", () => {
  const got = skillSources(["decisions", "shared", "mine", "nope"], {
    builtinDir: builtin,
    skillsDir: library,
  });
  test("a skill only the built-in folder holds is built-in", () => {
    expect(got[0]?.source).toBe("built-in");
  });
  test("the owner's library wins over a built-in of the same name", () => {
    expect(got[1]?.source).toBe("library");
    expect(got[2]?.source).toBe("library");
  });
  test("a skill nobody holds is missing", () => {
    expect(got[3]).toEqual({ name: "nope", source: "missing" });
  });
});

test("fleetctl skills where names the built-ins that ship with fleetctl", async () => {
  const out: string[] = [];
  const code = await main(
    ["skills", "where", "--json", "decisions"],
    (l) => out.push(l),
    () => {},
  );
  expect(code).toBe(0);
  expect(JSON.parse(out.join("\n"))[0].source).toBe("built-in");
});

describe("FleetView rows", () => {
  const load = () =>
    import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "planmodel.js"),
      ).href
    );
  const sources = [
    { name: "decisions", source: "built-in" },
    { name: "mine", source: "library" },
  ];
  test("the text says each skill's source", async () => {
    const m = await load();
    expect(m.skillsText({ skills: ["decisions", "mine"] }, sources)).toBe(
      "decisions (built-in), mine (owner's library)",
    );
  });
  test("a skill whose source is not known yet shows its name alone", async () => {
    const m = await load();
    expect(m.skillsText({ skills: ["decisions"] }, [])).toBe("decisions");
  });
  test("the plan detail has a Skills row for a task that names skills, and none otherwise", async () => {
    const m = await load();
    const task = {
      id: "T1",
      level: "task",
      title: "t",
      desc: "",
      skills: ["decisions"],
    };
    const rows = m.detailRows(m.buildPlanModel([task], null), task, sources);
    expect(rows.find((r: { key: string }) => r.key === "skills")?.value).toBe(
      "decisions (built-in)",
    );
    const bare = { ...task, skills: undefined };
    expect(
      m
        .detailRows(m.buildPlanModel([bare], null), bare, sources)
        .some((r: { key: string }) => r.key === "skills"),
    ).toBe(false);
  });
});
