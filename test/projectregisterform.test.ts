// P36.SS12.SH1.T1: the Register a project form. Its rows are made from what `fleetctl project candidates` really prints
// (a throwaway fleet home, projects folder and stand-in for GitHub), its save from the calls it makes of fleetctl, and
// `project scan --estimate` takes a folder that is not registered yet.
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
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { runProjectCandidates } from "../src/project-candidates.ts";
import {
  resetSharedStore,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-register-form-")));
const projects = join(base, "projects");
const homeBefore = process.env.FLEET_HOME;
process.env.FLEET_HOME = join(base, "home");
let form: Any;

function repo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const git = (...a: string[]) => {
    const r = spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  };
  git("init", "-q");
  writeFileSync(join(dir, "README.md"), "x\n");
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

async function cli(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

beforeAll(async () => {
  resetSharedStore();
  mkdirSync(projects);
  const set = await cli("fleet", "root", projects);
  if (set.code !== 0) throw new Error(set.err);
  form = await import(
    new URL("../mods/fleet-view/projectregisterform.js", import.meta.url).href
  );
});
afterAll(() => {
  if (homeBefore === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = homeBefore;
  rmSync(base, { recursive: true, force: true });
});

const VIEW = {
  here: "mac",
  machineRows: [
    {
      key: "mac|/p/fresh",
      machine: "mac",
      folder: "/p/fresh",
      registered: false,
    },
    { key: "mac|/p/done", machine: "mac", folder: "/p/done", registered: true },
  ],
  githubRows: [
    {
      key: "github|o/away",
      address: "https://github.com/o/away",
      registered: false,
    },
  ],
};

describe("the two lists", () => {
  it("are made from what fleetctl prints: registered ones marked and last, public ones marked", async () => {
    const kept = repo(join(projects, "atlas"));
    commission(kept);
    repo(join(projects, "beacon"));
    const gh = join(base, "gh.js");
    writeFileSync(
      gh,
      `console.log(JSON.stringify([
        { nameWithOwner: "o/atlas", visibility: "PRIVATE", url: "https://github.com/o/atlas" },
        { nameWithOwner: "o/comet", visibility: "PUBLIC", url: "https://github.com/o/comet" }]));\n`,
    );
    const out: string[] = [];
    await runProjectCandidates(
      ["--github", "--json"],
      { out: (l) => out.push(l), err: () => {} },
      { gh: [process.execPath, gh], self: [process.execPath, "-e", ""] },
    );
    const json = JSON.parse(out.join(""));
    const view = form.listRows(json, json.github);
    expect(
      view.machineRows.map((r: Any) => [r.title, r.registered, r.public]),
    ).toEqual([
      ["beacon", false, false],
      ["atlas", true, false],
    ]);
    expect(view.githubRows.map((r: Any) => [r.title, r.public])).toEqual([
      ["o/atlas", false],
      ["o/comet", true],
    ]);
    const comet = view.githubRows[1];
    expect(comet.address).toBe("https://github.com/o/comet");
    expect(comet.sub).toContain("no clone");
  });

  it("greys a GitHub repository whose clone is registered outside the projects folder", () => {
    const view = form.listRows(
      { machines: [{ machine: "mac", state: "read" }], repositories: [] },
      {
        repositories: [
          {
            name: "o/x",
            url: "u",
            visibility: "public",
            clones: [{ machine: "mac", folder: "/elsewhere/x" }],
          },
        ],
      },
      [{ path: "/elsewhere/x", fleet: "local" }],
    );
    expect(view.githubRows[0].registered).toBe(true);
  });
});

describe("what Register is given", () => {
  const args = (values: Any, to = "", depth = "quick") =>
    form.registerArgs(form.chosen(values, VIEW, to), depth, VIEW.here);

  it("a picked folder, a repository to clone, and the box, which wins", () => {
    expect(args({ picked: "mac|/p/fresh" })).toEqual([
      "project",
      "register",
      "/p/fresh",
      "--scan",
      "quick",
    ]);
    expect(args({ picked: "github|o/away" }, "pc", "deep")).toEqual([
      "project",
      "register",
      "https://github.com/o/away",
      "--scan",
      "deep",
      "--machine",
      "pc",
    ]);
    expect(
      args({ picked: "mac|/p/fresh", address: " git@github.com:o/z.git " })[2],
    ).toBe("git@github.com:o/z.git");
  });

  it("nothing for a registered row or an empty form", () => {
    expect(form.chosen({ picked: "mac|/p/done" }, VIEW, "")).toBeNull();
    expect(form.chosen({}, VIEW, "")).toBeNull();
  });

  it("an address has no folder to estimate until it is cloned", () => {
    const address = { address: "https://github.com/o/z" };
    expect(form.chosen(address, VIEW, "").folder).toBeUndefined();
    expect(form.chosen({ address: "/p/typed" }, VIEW, "").folder).toBe(
      "/p/typed",
    );
  });

  it("shows the estimate's line of the chosen depth, and the list's age", () => {
    const out = "Quick (default): 1 files\nDeep: 2 files";
    expect(form.estimateText(out, "quick")).toBe("Quick (default): 1 files");
    expect(form.estimateText(out, "deep")).toBe("Deep: 2 files");
    expect(
      form.ageText("2027-01-01T10:00:00Z", Date.parse("2027-01-01T10:05:10Z")),
    ).toBe("read 5 min ago");
  });
});

describe("pressing Register", () => {
  const dialog = (values: Any) => {
    const f: Any = { values, data: { projects: [] } };
    form.stateOf(f).local = {
      repositories: [{ machine: "mac", folder: "/p/fresh", registered: false }],
      machines: [{ machine: "mac", state: "read" }],
    };
    return f;
  };

  it("runs project register, and keeps a refusal in the dialog in fleetctl's words", async () => {
    const calls: string[][] = [];
    let code = 1;
    setExecHandler(async (_c, a = []) => {
      calls.push([...a]);
      return {
        code,
        stdout: "",
        stderr: code ? "fleetctl project register: /p/fresh has no commit" : "",
      };
    });
    const f = dialog({ picked: "mac|/p/fresh", depth: "deep" });
    expect(await form.save(f)).toBe("/p/fresh has no commit");
    expect(calls.at(-1)?.join(" ")).toContain(
      "project register /p/fresh --scan deep",
    );
    code = 0;
    expect(await form.save(f)).toBeNull();
  });

  it("asks for a choice first", async () => {
    expect(await form.save(dialog({}))).toContain("Pick a repository");
  });
});

describe("the dialog, drawn by the real Form", () => {
  const ops = (el: Any): [string, Any[]][] => el?.__ops ?? [];
  const arg = (el: Any, name: string) =>
    ops(el).find(([n]) => n === name)?.[1]?.[0];
  const kids = (el: Any): Any[] =>
    ops(el).flatMap(([n, a]) =>
      n === "child" ? [a[0]] : n === "children" ? a[0] : [],
    );
  const all = (el: Any): Any[] => [el, ...kids(el).flatMap(all)];
  const row = (el: Any, id: string) => all(el).find((e) => arg(e, "id") === id);
  const cx: Any = { notify: () => {}, spawn: () => {} };

  it("greys a registered repository, which a click cannot pick; Register is grey until one is picked", async () => {
    setRecordElements(true);
    try {
      const { Form } = await import(
        new URL("../mods/fleet-view/form.js", import.meta.url).href
      );
      const f = new Form();
      f.p = { kind: "project-register" };
      f.data = { projects: [], machines: [], secrets: [] };
      f.values = { address: "", depth: "quick" };
      f.inputs = { address: { set_value: () => {} } };
      f.spec = form.declaration.spec();
      form.stateOf(f).local = {
        repositories: [
          { machine: "mac", folder: "/p/done", registered: true },
          { machine: "mac", folder: "/p/fresh", registered: false },
        ],
        machines: [{ machine: "mac", state: "read" }],
      };
      // The address box is drawn by the Form itself; only the rows and the button are looked at here.
      f.spec = {
        ...f.spec,
        fields: f.spec.fields.filter((x: Any) => x.type === "custom"),
      };

      let drawn = f.render();
      expect(arg(row(drawn, "mp-f-ok"), "cursor_not_allowed")).toBeUndefined();
      expect(ops(row(drawn, "mp-f-ok")).map(([n]) => n)).toContain(
        "cursor_not_allowed",
      );
      const fresh = row(drawn, "mp-reg-machines-0");
      const done = row(drawn, "mp-reg-machines-1");
      expect(ops(done).map(([n]) => n)).toContain("cursor_not_allowed");
      expect(arg(done, "on_click")).toBeUndefined();

      arg(fresh, "on_click")({}, cx);
      expect(f.values.picked).toBe("mac|/p/fresh");
      drawn = f.render();
      expect(ops(row(drawn, "mp-f-ok")).map(([n]) => n)).not.toContain(
        "cursor_not_allowed",
      );
    } finally {
      setRecordElements(false);
    }
  });
});

describe("project scan --estimate", () => {
  it("takes a git folder that is not registered, writing nothing; a scan still refuses it", async () => {
    const dir = repo(join(base, "unlisted"));
    const r = await cli("project", "scan", dir, "--estimate");
    expect(r.err).toBe("");
    expect(r.out).toContain("Quick (default): ");
    expect(r.out).toContain("Deep: ");
    const status = spawnSync(
      "git",
      ["-C", dir, "status", "--porcelain", "--ignored"],
      { encoding: "utf8" },
    );
    expect(status.stdout).toBe("");
    const scan = await cli("project", "scan", dir);
    expect(scan.code).toBe(1);
    expect(scan.err).toContain("no spacedock named");
  });
});
