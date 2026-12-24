// The FleetView data model (task P30.SS1.SH1.T11, rebuild stage 1) stays whole: every page the window can
// draw has a section, every value row names a field the model defines, and every entity says its change events.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (p: string) =>
  readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");
const doc = read("docs/design/fleetview-data-model.md");

/** `### Heading` sections of the document, by heading text. */
function sections(prefix: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of doc.split(/^(?=#{2,3} )/m)) {
    const head = part.split("\n", 1)[0] ?? "";
    if (head.startsWith(`### ${prefix}`))
      out.set(head.slice(`### ${prefix}`.length).trim(), part);
  }
  return out;
}

/** The rows of the first table of a section, without its two header lines. */
function rows(section: string): string[][] {
  const lines = section.split("\n").filter((l) => l.startsWith("|"));
  return lines.slice(2).map((l) =>
    l
      .slice(1, -1)
      .split("|")
      .map((c) => c.trim()),
  );
}

const entities = sections("Entity: ");
const fields = new Map<string, Set<string>>(
  [...entities].map(([name, body]) => [
    name,
    new Set(rows(body).map((r) => (r[0] ?? "").replaceAll("`", ""))),
  ]),
);
const pages = sections("Page: ");
const pageIds = new Set(
  [...pages.keys()].map((h) => /\(`([^`]+)`\)/.exec(h)?.[1] ?? h),
);

const refs = (text: string) =>
  [...text.matchAll(/`([A-Z][A-Za-z]+)\.([A-Za-z_][A-Za-z0-9_]*)`/g)].map(
    (m) => [m[1] as string, m[2] as string] as const,
  );
const unknown = (text: string) =>
  refs(text)
    .filter(([e, f]) => !fields.get(e)?.has(f))
    .map(([e, f]) => `${e}.${f}`);

function viewKinds(): string[] {
  const workspace = read("mods/fleet-view/workspace.js");
  // "vm" is covered by its tabs, one section each.
  return [...workspace.matchAll(/v\.kind === "([a-z-]+)"\) body =/g)]
    .map((m) => m[1] as string)
    .filter((k) => k !== "vm");
}

function tabs(name: "PROJECT_TABS" | "VM_TABS"): string[] {
  const line = new RegExp(`${name} = \\[(.*)\\];`).exec(
    read("mods/fleet-view/toolbar.js"),
  )?.[1];
  return [...(line ?? "").matchAll(/\["([a-z]+)",/g)].map(
    (m) => m[1] as string,
  );
}

function roles(): string[] {
  const block = /const ROLES = \{([\s\S]*?)\n\};/.exec(
    read("mods/fleet-view/views.js"),
  )?.[1];
  return [...(block ?? "").matchAll(/"?([a-z][a-z-]*)"?: [A-Z]/g)].map(
    (m) => m[1] as string,
  );
}

describe("FleetView data model document", () => {
  test("has a section for every page of the center view", () => {
    const want = [
      ...viewKinds(),
      ...tabs("PROJECT_TABS").map((t) => `project:${t}`),
      "project:agent",
      "project:settings",
      ...tabs("VM_TABS").map((t) => `vm:${t}`),
    ];
    expect(want.length).toBeGreaterThan(30);
    expect(want.filter((id) => !pageIds.has(id))).toEqual([]);
  });

  test("has a section for every other part of the window", () => {
    expect(roles().length).toBeGreaterThan(15);
    expect(roles().filter((r) => !pageIds.has(`role:${r}`))).toEqual([]);
  });

  test("maps every value a page shows to a field the model defines", () => {
    const problems: string[] = [];
    for (const [page, body] of pages) {
      const table = rows(body);
      if (table.length === 0) problems.push(`${page}: no value table`);
      for (const [value, field] of table) {
        if (refs(field ?? "").length === 0)
          problems.push(`${page}: "${value}" names no Entity.field`);
      }
      problems.push(
        ...unknown(body).map((r) => `${page}: ${r} is not defined`),
      );
    }
    expect(problems).toEqual([]);
  });

  test("gives every entity fields, a key, relations and change events", () => {
    const problems: string[] = [];
    for (const [name, body] of entities) {
      if (rows(body).length === 0) problems.push(`${name}: no fields`);
      for (const line of ["Key:", "Relations:", "Change events:", "Source:"])
        if (!body.includes(`\n${line}`))
          problems.push(`${name}: no ${line} line`);
      problems.push(
        ...unknown(body).map((r) => `${name}: ${r} is not defined`),
      );
    }
    expect(entities.size).toBeGreaterThan(30);
    expect(problems).toEqual([]);
  });
});
