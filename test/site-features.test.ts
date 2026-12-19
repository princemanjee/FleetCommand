// The feature catalogue (_data/features.yml, P24.SS2.SH1.T6): every entry has a job, an area and a team size,
// every group has its opening line, and every manual link resolves to a real page and heading.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const repo = join(import.meta.dir, "..");
type Group = { id: string; title: string; opening: string };
type Feature = {
  id: string;
  title: string;
  line: string;
  area: string;
  jobs: string[];
  sizes: string[];
  manual: string;
  proof: string[];
};
const data = Bun.YAML.parse(
  readFileSync(join(repo, "_data", "features.yml"), "utf8"),
) as {
  jobs: Group[];
  areas: Group[];
  sizes: Group[];
  features: Feature[];
};

/** The Jekyll (kramdown) heading id: lower case, punctuation dropped, spaces to hyphens. */
function slug(heading: string): string {
  return heading
    .replace(/`/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 _-]/g, "")
    .trim()
    .replace(/ /g, "-");
}

/** The repo file behind a site address: /docs/manuals/x/ is its README, /docs/y.html is docs/y.md. */
function fileOf(path: string): string {
  const m = path.match(/^\/docs\/manuals\/([a-z-]+)\/$/);
  if (m) return join(repo, "docs", "manuals", m[1] as string, "README.md");
  const p = path.match(/^\/docs\/([a-z-]+)\.html$/);
  if (p) return join(repo, "docs", `${p[1]}.md`);
  return "";
}

function headingsOf(file: string): Set<string> {
  const out = new Set<string>();
  let fenced = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("```")) fenced = !fenced;
    const h = !fenced && line.match(/^#{1,6} (.+)$/);
    if (h) out.add(slug(h[1] as string));
  }
  return out;
}

describe("the feature catalogue", () => {
  test("every group has an id, a title and an opening line", () => {
    for (const g of [...data.jobs, ...data.areas, ...data.sizes]) {
      expect(g.id).toBeTruthy();
      expect(g.title).toBeTruthy();
      expect(g.opening.trim().length).toBeGreaterThan(20);
    }
    expect(data.areas.map((a) => a.id)).toEqual([
      "coding",
      "devops",
      "bugs",
      "agents",
      "orchestration",
    ]);
    expect(data.sizes.map((s) => s.id)).toEqual([
      "solo",
      "small",
      "organisation",
    ]);
  });

  test("every entry has a job, an area and a team size, all known", () => {
    const jobs = new Set(data.jobs.map((j) => j.id));
    const areas = new Set(data.areas.map((a) => a.id));
    const sizes = new Set(data.sizes.map((s) => s.id));
    const ids = new Set<string>();
    for (const f of data.features) {
      expect(ids.has(f.id), `${f.id} is listed twice`).toBe(false);
      ids.add(f.id);
      expect(f.line?.trim(), `${f.id} has no line`).toBeTruthy();
      expect(f.jobs?.length, `${f.id} has no job`).toBeGreaterThan(0);
      expect(f.sizes?.length, `${f.id} has no team size`).toBeGreaterThan(0);
      expect(areas.has(f.area), `${f.id} has no known area`).toBe(true);
      for (const j of f.jobs)
        expect(jobs.has(j), `${f.id}: job ${j}`).toBe(true);
      for (const s of f.sizes)
        expect(sizes.has(s), `${f.id}: size ${s}`).toBe(true);
    }
  });

  test("each of the three views has entries under every group", () => {
    for (const j of data.jobs)
      expect(
        data.features.some((f) => f.jobs.includes(j.id)),
        j.id,
      ).toBe(true);
    for (const a of data.areas)
      expect(
        data.features.some((f) => f.area === a.id),
        a.id,
      ).toBe(true);
    for (const s of data.sizes)
      expect(
        data.features.some((f) => f.sizes.includes(s.id)),
        s.id,
      ).toBe(true);
  });

  test("every manual link resolves to a page and a heading", () => {
    for (const f of data.features) {
      const [path, anchor] = f.manual.split("#") as [string, string?];
      const file = fileOf(path);
      expect(file !== "" && existsSync(file), `${f.id}: ${f.manual}`).toBe(
        true,
      );
      if (anchor)
        expect(
          headingsOf(file).has(anchor),
          `${f.id}: no heading #${anchor} in ${path}`,
        ).toBe(true);
    }
  });

  test("every entry names proof files that exist", () => {
    for (const f of data.features) {
      expect(f.proof?.length, `${f.id} has no proof`).toBeGreaterThan(0);
      for (const p of f.proof)
        expect(existsSync(join(repo, p)), `${f.id}: ${p}`).toBe(true);
    }
  });
});
