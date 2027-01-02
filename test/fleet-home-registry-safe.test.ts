// A damaged or half-written project list never makes the other projects disappear
// (task P32.SS1.SH2.T62).
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeMissingSpacedock } from "../src/decommission.ts";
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

const kept = (home: string): string[] =>
  readdirSync(home).filter((f) => f.startsWith("spacedocks.json."));

/** What the command said on standard error while `act` ran. */
function saidBy(act: () => void): string[] {
  const spy = spyOn(console, "error").mockImplementation(() => {});
  try {
    act();
    return spy.mock.calls.map((c) => c.join(" "));
  } finally {
    spy.mockRestore();
  }
}

/** The bad file is kept as it was, and one sentence names it. */
function expectKept(home: string, said: string[]): void {
  const [name, ...more] = kept(home);
  expect(more).toEqual([]);
  expect(readFileSync(join(home, name as string), "utf8")).toBe(HALF);
  expect(said).toEqual([
    `The list of projects could not be read, so it was kept as ${join(home, name as string)} and a new list was started.`,
  ]);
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
    expect(() => writeSpacedockRegistry(f.home, [])).toThrow(/cannot be read/);
    expect(() => writeSpacedockRegistry(f.home, [], { marks: false })).toThrow(
      /cannot be read/,
    );
    expect(readFileSync(f.file, "utf8")).toBe(HALF);
  });

  test("registering a project keeps the bad file under another name and says so", () => {
    const f = fleet(HALF);
    const project = join(base, `p${n++}`);
    mkdirSync(project);
    const said = saidBy(() => {
      const r = registerSpacedock({
        fleetHome: f.home,
        spacedock: { name: "beta", path: project },
      });
      expect(r.registered).toBe(true);
    });
    expectKept(f.home, said);
    expect(readSpacedockRegistry(f.home).map((e) => e.name)).toEqual(["beta"]);
  });

  test("removing a project keeps the bad file under another name and says so", () => {
    const f = fleet(HALF);
    const said = saidBy(() => {
      expect(removeMissingSpacedock("alpha", { fleetHome: f.home })).toBeNull();
    });
    expectKept(f.home, said);
    expect(readSpacedockRegistry(f.home)).toEqual([]);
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
