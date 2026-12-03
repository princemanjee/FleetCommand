// Task P2.SS1.SH1.T42 (mirror of PC task P10.SS1.SH1.T37): GitHub Pages served from main with GitHub's own
// Jekyll build while `bun run pages:publish` wrote gh-pages, so a publish never reached the site.
// `fleetctl doctor` warns when the Pages source is not gh-pages. GitHub is never asked: the answer is a stand-in.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { runDoctorCommand } from "../src/doctor.ts";
import {
  checkPagesSource,
  type PagesProbe,
  pagesSourceLine,
} from "../src/pages-source.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-pages-source-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const answer =
  (v: unknown): PagesProbe =>
  () => ({
    ok: true,
    json: JSON.stringify(v),
  });
const MAIN_LEGACY = {
  build_type: "legacy",
  source: { branch: "main", path: "/" },
};
const GH_PAGES = {
  build_type: "legacy",
  source: { branch: "gh-pages", path: "/" },
};

let n = 0;
function repo(publishes: boolean): string {
  const dir = join(base, `r${n++}`);
  mkdirSync(dir);
  const git = (...a: string[]) =>
    spawnSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      scripts: publishes ? { "pages:publish": "bun x.ts" } : {},
    }),
  );
  git("add", ".");
  git("commit", "-q", "-m", "init");
  commission(dir);
  return dir;
}

describe("the Pages source", () => {
  test("main / legacy is a warning that names gh-pages and how to set it", () => {
    const r = pagesSourceLine(answer(MAIN_LEGACY)(""));
    expect(r.ok).toBe(false);
    expect(r.line).toStartWith("warning: Pages source is main /");
    expect(r.line).toContain("pages:publish writes gh-pages");
    expect(r.line).toContain("source[branch]=gh-pages");
  });

  test("GitHub Actions as the source is a warning too", () => {
    const r = pagesSourceLine(answer({ build_type: "workflow" })(""));
    expect(r.ok).toBe(false);
    expect(r.line).toContain("GitHub Actions");
  });

  test("gh-pages is ok", () => {
    expect(pagesSourceLine(answer(GH_PAGES)(""))).toEqual({
      ok: true,
      line: "Pages source: gh-pages / (ok)",
    });
  });

  test("a GitHub that cannot be asked is said, never a warning", () => {
    const r = pagesSourceLine({ ok: false, why: "gh: not logged in" });
    expect(r).toEqual({
      ok: true,
      line: "Pages source: not checked (gh api: gh: not logged in)",
    });
    expect(
      pagesSourceLine({ ok: false, why: "gh: Not Found (HTTP 404)" }).line,
    ).toContain("gh auth status");
  });

  test("only a repository with a pages:publish script is looked at", () => {
    let asked = 0;
    const probe: PagesProbe = () => {
      asked++;
      return { ok: true, json: JSON.stringify(MAIN_LEGACY) };
    };
    expect(checkPagesSource(repo(false), probe)).toBeUndefined();
    expect(asked).toBe(0);
    expect(checkPagesSource(repo(true), probe)?.ok).toBe(false);
    expect(asked).toBe(1);
  });
});

describe("fleetctl doctor", () => {
  async function doctor(args: string[], pages: PagesProbe) {
    const out: string[] = [];
    const code = await runDoctorCommand(args, {
      out: (l) => out.push(l),
      err: (l) => out.push(`ERR ${l}`),
      rea: () => null,
      pages,
    });
    return { code, out };
  }

  test("warns when the Pages source is not gh-pages, and the warning alone does not fail it", async () => {
    const dir = repo(true);
    const ok = await doctor([dir], answer(GH_PAGES));
    const bad = await doctor([dir], answer(MAIN_LEGACY));
    expect(ok.out).toContain("Pages source: gh-pages / (ok)");
    expect(
      bad.out.some((l) => l.startsWith("warning: Pages source is main")),
    ).toBe(true);
    expect(bad.code).toBe(ok.code);
    const json = await doctor([dir, "--json"], answer(MAIN_LEGACY));
    const v = JSON.parse(json.out.join("\n"));
    expect(v.pages.ok).toBe(false);
    expect(v.pages.line).toContain("gh-pages");
  });
});
