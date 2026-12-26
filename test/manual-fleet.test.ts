// The made-up fleet of the manuals' pictures (task P24.SS3.SH1.T6): its plans are plans fleetctl takes, and the list
// of pictures is the one the pages use. No window and no core is started here.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildProject, FINDINGS, PROJECTS } from "../scripts/manual-fleet.ts";
import { cropFilter, SHOTS } from "../scripts/manual-shots.ts";
import { validatePlan } from "../src/plan-store.ts";

const root = resolve(import.meta.dir, "..");
const sizes = JSON.parse(
  readFileSync(join(root, "scripts", "manual-sizes.json"), "utf8"),
) as Record<string, [number, number]>;

describe("the made-up fleet", () => {
  test("every project's plan is one fleetctl takes", () => {
    expect(PROJECTS.length).toBeGreaterThan(2);
    for (const p of PROJECTS)
      expect(validatePlan(buildProject(p, p.side).plan)).toEqual([]);
  });

  test("it agrees with itself: a bug and a decision have one number, and a running task its agent", () => {
    const built = PROJECTS.map((p) => buildProject(p, p.side));
    const once = (l: string[]) => expect(new Set(l).size).toBe(l.length);
    once(built.flatMap((b) => b.bugs.map((x) => x.id)));
    const held = built.flatMap((b) =>
      b.plan.items.filter((i) => i.hold).map((i) => ({ b, id: i.id })),
    );
    expect(held.length).toBe(3);
    // The Decisions page names one by its last two parts.
    once(held.map((h) => h.id.split(".").slice(-2).join(".")));
    // Some pages count a decision as a task, so the projects whose plans are shown have none.
    for (const h of held)
      expect(["HarborShop", "RecipeBox"]).not.toContain(h.b.spec.name);
    for (const b of built)
      for (const r of b.running)
        expect(b.plan.items.find((i) => i.id === r.task)?.assignee).toBe(
          r.name,
        );
    for (const a of built.flatMap((b) => b.assimilations))
      for (const s of a.species) expect(FINDINGS[s.name]?.length).toBe(3);
  });

  test("the made-up fleetctl refuses to run outside the made-up fleet", () => {
    const env = { ...process.env };
    for (const k of Object.keys(env))
      if (k.startsWith("FC_MANUAL_")) delete env[k];
    const r = spawnSync(
      process.execPath,
      [join(root, "scripts", "manual-fleet-cli.ts"), "spacedock", "ls"],
      { env, encoding: "utf8" },
    );
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("made-up fleet");
  });
});

describe("the pictures it makes", () => {
  test("each is on a page already, has a size and is named once", () => {
    const files = SHOTS.map((s) => s.file);
    expect(new Set(files).size).toBe(files.length);
    for (const f of files) {
      expect(existsSync(join(root, f))).toBe(true);
      expect(sizes[f]).toBeDefined();
    }
  });

  test("every FleetView picture of the manuals and the home page is one of them", () => {
    const tracked = spawnSync(
      "git",
      ["ls-files", "docs/manuals", "assets/img/home/shot-*"],
      { cwd: root, encoding: "utf8" },
    )
      .stdout.split("\n")
      .filter(
        (f) =>
          /\/(shot-[^/]+\.webp|img\/[^/]+\.png)$/.test(f) &&
          !f.includes("chain-of-command"),
      );
    const made = new Set(SHOTS.map((s) => s.file));
    expect(tracked.filter((f) => !made.has(f))).toEqual([]);
  });

  test("a cut part lies inside its window and keeps the picture's shape", () => {
    for (const s of SHOTS.filter((x) => x.crop)) {
      const [w, h, x, y] = s.crop as [number, number, number, number];
      expect(x + w).toBeLessThanOrEqual(s.window[0]);
      expect(y + h).toBeLessThanOrEqual(s.window[1]);
      const [sw, sh] = sizes[s.file] as [number, number];
      expect(Math.abs(w / h / (sw / sh) - 1)).toBeLessThan(0.02);
    }
    expect(cropFilter({ window: [100, 50] })).toBe("");
    expect(cropFilter({ window: [100, 50], crop: [10, 5, 1, 2] })).toBe(
      "crop=iw*10/100:ih*5/50:iw*1/100:ih*2/50,",
    );
  });
});
