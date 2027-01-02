// Plan task 138: source form arguments, commissioning selection and renaming in the fleet-view forms.
// Drives the real Form class against the real fleetctl CLI in a temporary fleet home.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  resetSharedStore,
  setExecHandler,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const root = joinPath(p, import.meta.dir, "..");
const cliPath = joinPath(p, root, "src", "cli.ts");
const modDir = joinPath(p, root, "mods", "fleet-view");

function makeRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const git = (...a: string[]) => {
    const r = spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  };
  git("init", "-q");
  writeFileSync(joinPath(p, dir, "README.md"), "x\n");
  git("add", "README.md");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "-q",
    "-m",
    "init",
  );
  return dir;
}

describe("fleet-view forms (plan task 138)", () => {
  let base: string;
  let home: string;
  let lib: any;
  let form: any;
  const calls: string[][] = [];

  const fleetctl = (args: string[]): ExecResult => {
    const r = spawnSync(process.execPath, [cliPath, ...args], {
      encoding: "utf8",
      env: { ...process.env, FLEET_HOME: home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      code: r.status ?? 1,
      stdout: r.stdout ?? "",
      stderr: r.stderr ?? "",
    };
  };

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t138-")));
    home = joinPath(p, base, "home");
    resetSharedStore();
    // The real fleetctl answers FleetView's `screen fleet` and `screen snapshot` itself (plan task 157).
    setExecHandler(
      async (_c, args = []) => {
        calls.push([...args]);
        return fleetctl(args);
      },
      { raw: true },
    );
    lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
    form = await import(pathToFileURL(joinPath(p, modDir, "form.js")).href);
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  function newForm(
    kind: string,
    extra: object,
    values: object,
    data: object = {},
  ) {
    const f = new form.Form();
    f.p = { kind, ...extra };
    f.values = values;
    f.data = { projects: [], machines: [], secrets: [], ...data };
    return f;
  }

  it("V15: source add omits an empty --vm and never sends --deployed", async () => {
    const repo = makeRepo(joinPath(p, base, "src-repo"));
    commission(repo, { fleetHome: home });
    const sd = {
      name: "src-repo",
      slug: "local:src-repo",
      fleet: "local",
      local: true,
    };
    const base_ = {
      spacedock: "local:src-repo",
      kind: "github",
      url: "https://github.com/o/r",
      branch: "main",
      secret: "",
      local: "",
    };
    calls.length = 0;
    const f1 = newForm(
      "source-add",
      { project: "local:src-repo" },
      { ...base_, name: "s1", vms: "" },
      { project: sd },
    );
    expect(await f1.save()).toBeNull();
    expect(calls.at(-1)).not.toContain("--vm");

    const f2 = newForm(
      "source-add",
      { project: "local:src-repo" },
      { ...base_, name: "s2", vms: "web1:/srv/app deployed nginx" },
      { project: sd },
    );
    expect(await f2.save()).toBeNull();
    const last = calls.at(-1) as string[];
    expect(last).not.toContain("--deployed");
    expect(last[last.indexOf("--vm") + 1]).toBe("web1:/srv/app");

    const f3 = newForm(
      "source-edit",
      { project: "local:src-repo", source: { name: "s1" } },
      { ...base_, vms: "" },
      { project: sd },
    );
    expect(await f3.save()).toBeNull();
    expect(calls.at(-1)).not.toContain("--vm");
  });

  it("samePath ignores separators, trailing slash, dot segments and drive-letter case", () => {
    expect(lib.samePath("C:/Users/a/repo", "C:\\Users\\a\\repo")).toBe(true);
    expect(lib.samePath("c:/users/a/repo/", "C:\\Users\\a\\repo")).toBe(true);
    expect(lib.samePath("/a/b/../c/", "/a/c")).toBe(true);
    expect(lib.samePath("/a/b", "/a/c")).toBe(false);
    expect(lib.samePath("", "")).toBe(false);
  });

  it("V16: commissioning selects the new spacedock whatever way the path was typed", async () => {
    const early = makeRepo(joinPath(p, base, "aaa-first"));
    commission(early, { fleetHome: home });
    const target = makeRepo(joinPath(p, base, "zzz-new"));
    const typed = `${target}${process.platform === "win32" ? "\\" : "/"}`; // trailing separator
    const f = newForm("project-new", {}, { fleet: "local", path: typed });
    lib.clearSpacedockCache();
    // The New project form takes this kind's place (projectnewform.js); set aside, the old two-field save is run.
    const forms = (globalThis as { __fvForms?: Map<string, unknown> })
      .__fvForms;
    const declared = forms?.get("project-new");
    forms?.delete("project-new");
    try {
      expect(await f.save()).toBeNull();
    } finally {
      if (declared) forms?.set("project-new", declared);
    }
    expect(lib.currentSlug()).toBe("local:zzz-new");
  });

  it("V17: renaming a spacedock moves the open selection to the new slug", async () => {
    const list = await lib.listProjects();
    const sd = list.find((x: any) => x.slug === "local:zzz-new");
    expect(sd).toBeTruthy();
    lib.selectProject("local:zzz-new", "tasks");
    const sh = await import(["her", "dr"].join(""));
    (sh as any).setShared("mp.taskPanel", {
      slug: "local:zzz-new",
      id: "1",
      tab: "x",
      at: 1,
    });
    const f = newForm(
      "project-edit",
      { project: "local:zzz-new" },
      { name: "zzz-renamed", desc: "d", spacedock: "local:zzz-new" },
      { project: sd },
    );
    expect(await f.save()).toBeNull();
    expect(lib.currentSlug()).toBe("local:zzz-renamed");
    expect(lib.view().slug).toBe("local:zzz-renamed");
    expect((sh as any).shared("mp.taskPanel").slug).toBe("local:zzz-renamed");
    expect(await lib.loadProject("local:zzz-renamed")).not.toBeNull();
  });
});
