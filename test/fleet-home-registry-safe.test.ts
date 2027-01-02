// A damaged or half-written project list never makes the other projects disappear
// (task P32.SS1.SH2.T62).
import { afterAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import {
  listSpacedocks,
  readSpacedockRegistry,
  registerSpacedock,
  writeSpacedockRegistry,
} from "../src/fleet-home.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-regsafe-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const HALF =
  '[\n  {\n    "name": "alpha",\n    "path": "/made/up/alpha"\n  },\n  {\n    "na';

let n = 0;
/** A fleet home inside a made-up FleetCommand checkout, as on a real machine. */
function fleet(list?: string): { repo: string; home: string; file: string } {
  const repo = join(base, `w${n++}`, "FleetCommand");
  const home = join(repo, ".fleet", "home");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(home, { recursive: true });
  const file = join(home, "spacedocks.json");
  if (list !== undefined) writeFileSync(file, list);
  return { repo, home, file };
}

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** A repository with one commit. */
function project(): string {
  const dir = join(base, `p${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

/** Every file and folder under `dir`, with what each file holds. */
function snapshot(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory()
        ? name
        : `${name}: ${readFileSync(path).toString("base64")}`;
    });
}

/** The one sentence a refused command says. */
const refusal = (file: string): string =>
  `the list of projects ${file} cannot be read, so nothing was changed; repair it or move it away, then try again`;

/** Runs `fleetctl` with this fleet home; its exit code and what it said on standard error. */
async function fleetctl(
  home: string,
  ...args: string[]
): Promise<{ code: number; said: string }> {
  const before = process.env.FLEET_HOME;
  process.env.FLEET_HOME = home;
  const said: string[] = [];
  try {
    const code = await main(
      args,
      () => {},
      (line) => said.push(line),
    );
    return { code, said: said.join("\n") };
  } finally {
    if (before === undefined) delete process.env.FLEET_HOME;
    else process.env.FLEET_HOME = before;
  }
}

describe("a project list that cannot be read", () => {
  test("listing gives FleetCommand alone and leaves the file byte for byte", () => {
    const f = fleet(HALF);
    const list = listSpacedocks({ fleetHome: f.home });
    expect(list.map((s) => s.name)).toEqual(["FleetCommand"]);
    expect(readFileSync(f.file, "utf8")).toBe(HALF);
    expect(readdirSync(f.home)).toEqual(["spacedocks.json"]);
  });

  test("is told from a missing one, which still starts with FleetCommand", () => {
    const missing = fleet();
    const damaged = fleet(HALF);
    for (const f of [missing, damaged]) listSpacedocks({ fleetHome: f.home });
    expect(readSpacedockRegistry(missing.home).map((e) => e.name)).toEqual([
      "FleetCommand",
    ]);
    expect(readFileSync(damaged.file, "utf8")).toBe(HALF);
  });

  test("valid JSON that is not a list is left alone too", () => {
    const f = fleet('{"name":"alpha"}\n');
    listSpacedocks({ fleetHome: f.home });
    expect(readFileSync(f.file, "utf8")).toBe('{"name":"alpha"}\n');
  });

  test("no caller writes a list over it", () => {
    const f = fleet(HALF);
    expect(() => writeSpacedockRegistry(f.home, [])).toThrow(refusal(f.file));
    expect(() => writeSpacedockRegistry(f.home, [], { marks: false })).toThrow(
      refusal(f.file),
    );
    expect(readFileSync(f.file, "utf8")).toBe(HALF);
  });

  test("registering a project is refused, naming the file, and starts no new list", () => {
    const f = fleet(HALF);
    const path = project();
    const before = snapshot(f.home);
    expect(() =>
      registerSpacedock({
        fleetHome: f.home,
        spacedock: { name: "beta", path },
      }),
    ).toThrow(refusal(f.file));
    expect(snapshot(f.home)).toEqual(before);
  });

  test("commission, project register and project new change nothing", async () => {
    const f = fleet(HALF);
    const path = project();
    const before = [snapshot(f.home), snapshot(path)];
    for (const args of [
      ["commission", path],
      ["project", "register", path],
      [
        ...["project", "new", "--name", "gamma", "--desc", "d"],
        ...["--feature", "f", "--no-github"],
      ],
    ]) {
      const r = await fleetctl(f.home, ...args);
      expect(r.code).toBe(1);
      expect(r.said).toContain(refusal(f.file));
    }
    expect([snapshot(f.home), snapshot(path)]).toEqual(before);
  });

  test("decommission and spacedock rm change nothing: berth, charter and list stay", async () => {
    const f = fleet();
    const path = project();
    expect((await fleetctl(f.home, "commission", path)).code).toBe(0);
    const berth = getBerth(path, "t1").berth;
    writeFileSync(f.file, HALF);
    const before = [snapshot(f.home), snapshot(path)];
    for (const args of [
      ["decommission", path, "--force", "--remove-plan"],
      ["spacedock", "rm", "alpha"],
    ]) {
      const r = await fleetctl(f.home, ...args);
      expect(r.code).toBe(1);
      expect(r.said).toContain(refusal(f.file));
    }
    expect(existsSync(berth.path)).toBe(true);
    expect([snapshot(f.home), snapshot(path)]).toEqual(before);
  });

  test("project deregister changes nothing and records no run", async () => {
    const f = fleet(HALF);
    const before = snapshot(f.home);
    const r = await fleetctl(
      f.home,
      ...["project", "deregister", "alpha", "--confirm", "alpha"],
    );
    expect(r.code).toBe(1);
    expect(r.said).toContain(refusal(f.file));
    expect(snapshot(f.home)).toEqual(before);
  });
});

describe("reads during writes", () => {
  test("many reads during many writes never see a short list", async () => {
    const f = fleet();
    // The writer keeps writing for two seconds while this process keeps reading.
    const entries = Array.from({ length: 200 }, (_, i) => ({
      name: `project-${i}`,
      path: `/made/up/project-${i}`,
    }));
    writeSpacedockRegistry(f.home, entries, { marks: false });
    const done = join(f.home, "done");
    const writer = join(base, "writer.ts");
    writeFileSync(
      writer,
      `import { readFileSync, writeFileSync } from "node:fs";
import { writeSpacedockRegistry } from ${JSON.stringify(join(import.meta.dir, "..", "src", "fleet-home.ts"))};
const [home, done] = process.argv.slice(2);
const entries = JSON.parse(readFileSync(home + "/spacedocks.json", "utf8"));
const longer = [...entries, { name: "one-more", path: "/made/up/one-more" }];
const end = Date.now() + 2000;
for (let i = 0; Date.now() < end; i++)
  writeSpacedockRegistry(home, i % 2 ? entries : longer, { marks: false });
writeFileSync(done, "");
`,
    );
    const child = spawn(process.execPath, [writer, f.home, done], {
      stdio: "inherit",
    });
    const exited = new Promise<number | null>((res) => child.on("exit", res));
    const seen = new Set<number>();
    let reads = 0;
    while (!existsSync(done) && child.exitCode === null) {
      for (let i = 0; i < 20; i++, reads++)
        seen.add(readSpacedockRegistry(f.home).length);
      await new Promise((res) => setImmediate(res));
    }
    expect(await exited).toBe(0);
    expect(reads).toBeGreaterThan(100);
    const whole = [entries.length, entries.length + 1];
    expect([...seen].filter((length) => !whole.includes(length))).toEqual([]);
    expect(readdirSync(f.home).sort()).toEqual(["done", "spacedocks.json"]);
  }, 60_000);
});
