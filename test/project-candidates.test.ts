// `fleetctl project candidates` (spec part 4.3, list 1): throwaway fleet home and repositories;
// the other machines are a stand-in program, so no test asks a real machine.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { runFleetRoot } from "../src/fleets.ts";
import {
  type CandidatesOptions,
  DEREGISTRATION_RECORD,
  runProjectCandidates,
} from "../src/project-candidates.ts";

let base: string;
let projects: string;
let fleetHomeBefore: string | undefined;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "candidates-")));
  projects = join(base, "projects");
  mkdirSync(projects);
  fleetHomeBefore = process.env.FLEET_HOME;
  process.env.FLEET_HOME = join(base, "home");
  expect(runFleetRoot([projects], { out: () => {}, err: () => {} })).toBe(0);
});

afterEach(() => {
  if (fleetHomeBefore === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = fleetHomeBefore;
  rmSync(base, { recursive: true, force: true });
});

function repo(name: string): string {
  const dir = join(projects, name);
  mkdirSync(dir);
  expect(spawnSync("git", ["init", "-q"], { cwd: dir }).status).toBe(0);
  return dir;
}

/**
 * A stand-in for this program when it asks about other machines: `fleet ls` answers
 * `listing`; `--fleet <name> ...` does what `machines[name]` says.
 */
function standIn(
  listing: { fleets?: string[]; unreachable?: string[] },
  machines: Record<string, string> = {},
): CandidatesOptions {
  const file = join(base, "stand-in.ts");
  const json = JSON.stringify({
    fleets: [
      { name: "local", local: true, compatible: true },
      ...(listing.fleets ?? []).map((name) => ({ name, compatible: true })),
    ],
    unreachable: (listing.unreachable ?? []).map((name) => ({
      name,
      reason: "sector is disconnected",
    })),
  });
  writeFileSync(
    file,
    `const a = process.argv.slice(2);
if (a[0] === "fleet") console.log(${JSON.stringify(json)});
else if (a[0] === "--fleet") {
${Object.entries(machines)
  .map(([name, body]) => `  if (a[1] === ${JSON.stringify(name)}) { ${body} }`)
  .join("\n")}
}
`,
  );
  return { self: [process.execPath, file] };
}

async function candidates(args: string[], o: CandidatesOptions) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runProjectCandidates(
    args,
    { out: (l) => out.push(l), err: (l) => err.push(l) },
    o,
  );
  return { code, out, err, text: out.join("\n") };
}

const lineOf = (out: string[], folder: string): string =>
  out.find((l) => l.includes(`${folder} `)) ?? "";

describe("fleetctl project candidates", () => {
  test("lists all three repositories and marks the registered one", async () => {
    const [a, b, c] = [repo("alpha"), repo("beta"), repo("gamma")];
    commission(b);
    const r = await candidates([], standIn({}));
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.out).toHaveLength(3);
    expect(lineOf(r.out, a)).toEndWith("  not registered");
    expect(lineOf(r.out, b)).toEndWith("  registered");
    expect(lineOf(r.out, c)).toEndWith("  not registered");
  });

  test("does not list a folder that is not a git repository", async () => {
    repo("alpha");
    mkdirSync(join(projects, "notes"));
    writeFileSync(join(projects, "file.txt"), "x\n");
    const r = await candidates([], standIn({}));
    expect(r.code).toBe(0);
    expect(r.text).toContain("alpha");
    expect(r.text).not.toContain("notes");
    expect(r.text).not.toContain("file.txt");
  });

  test('a machine that does not answer is "off" and the command ends in time', async () => {
    const a = repo("alpha");
    const started = Date.now();
    const r = await candidates([], {
      ...standIn(
        { fleets: ["silent"] },
        { silent: "setInterval(() => {}, 1000);" },
      ),
      timeoutMs: 1500,
    });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(r.code).toBe(0);
    expect(lineOf(r.out, a)).not.toBe("");
    expect(r.out.find((l) => l.startsWith("silent "))).toContain("  off: ");
  }, 20_000);

  test("a machine that is off is named and asked nothing", async () => {
    const asked = join(base, "asked");
    const r = await candidates(
      [],
      standIn(
        { unreachable: ["dark"] },
        {
          dark: `require("node:fs").writeFileSync(${JSON.stringify(asked)}, "");`,
        },
      ),
    );
    expect(r.out.find((l) => l.startsWith("dark "))).toContain("  off: ");
    expect(existsSync(asked)).toBe(false);
  });

  test("another machine's repositories carry the name this fleet knows it by", async () => {
    const there = {
      repositories: [
        {
          machine: "its-own-name",
          folder: "/srv/code/delta",
          registered: true,
          wasRegistered: false,
        },
      ],
      machines: [{ machine: "its-own-name", state: "read" }],
    };
    const r = await candidates(
      ["--json"],
      standIn(
        { fleets: ["rog"] },
        { rog: `console.log(${JSON.stringify(JSON.stringify(there))});` },
      ),
    );
    expect(JSON.parse(r.text).repositories).toEqual([
      {
        machine: "rog",
        folder: "/srv/code/delta",
        registered: true,
        wasRegistered: false,
      },
    ]);
  });

  test('marks "was registered" when a de-registration left its record', async () => {
    const a = repo("alpha");
    mkdirSync(join(a, ".fleet"));
    writeFileSync(join(a, DEREGISTRATION_RECORD), "{}\n");
    const r = await candidates([], standIn({}));
    expect(lineOf(r.out, a)).toEndWith("  not registered, was registered");
  });

  test("still lists this machine when the other machines cannot be read", async () => {
    const a = repo("alpha");
    const file = join(base, "broken.ts");
    writeFileSync(
      file,
      'console.error("fleetctl fleet ls: core_not_running"); process.exit(1);\n',
    );
    const r = await candidates([], { self: [process.execPath, file] });
    expect(r.code).toBe(0);
    expect(lineOf(r.out, a)).not.toBe("");
    expect(r.err.join("\n")).toContain("core_not_running");
  });

  test("through fleetctl itself: lists the repository and asks GitHub nothing", async () => {
    const a = repo("alpha");
    // A made-up `gh` first on the PATH, which leaves a mark if anything calls it.
    const bin = join(base, "bin");
    const asked = join(base, "gh-asked");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), `#!/bin/sh\n: > '${asked}'\nexit 1\n`, {
      mode: 0o755,
    });
    writeFileSync(
      join(bin, "gh.cmd"),
      `@type nul > "${asked}"\r\n@exit /b 1\r\n`,
    );
    // Read one name at a time: Windows spells it `Path`, which a copy of the environment
    // would not give back as `PATH`.
    const before = Object.fromEntries(
      ["PATH", "HC_SESSION", "HC_SOCKET", "HC_TERMINAL_SOCKET"].map((k) => [
        k,
        process.env[k],
      ]),
    );
    // A herdr-core session nobody runs, so no real machine is asked either.
    process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
    process.env.HC_SESSION = "candidates-test-none";
    delete process.env.HC_SOCKET;
    delete process.env.HC_TERMINAL_SOCKET;
    try {
      const out: string[] = [];
      const code = await main(
        ["project", "candidates"],
        (l) => out.push(l),
        () => {},
      );
      expect(code).toBe(0);
      expect(lineOf(out, a)).toEndWith("  not registered");
      expect(existsSync(asked)).toBe(false);
    } finally {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }, 30_000);

  test('a machine whose answer has no list is "not read", and the others are listed', async () => {
    const a = repo("alpha");
    const there = {
      repositories: [
        {
          machine: "x",
          folder: "/srv/code/delta",
          registered: false,
          wasRegistered: false,
        },
      ],
      machines: [{ machine: "x", state: "read" }],
    };
    const r = await candidates(
      [],
      standIn(
        { fleets: ["odd", "rog"] },
        {
          odd: `console.log(${JSON.stringify(JSON.stringify({ machines: there.machines }))});`,
          rog: `console.log(${JSON.stringify(JSON.stringify(there))});`,
        },
      ),
    );
    expect(r.code).toBe(0);
    expect(lineOf(r.out, a)).not.toBe("");
    expect(r.text).toContain("rog  /srv/code/delta  not registered");
    expect(r.out.find((l) => l.startsWith("odd "))).toContain("  not read: ");
  });

  test("--here lists this machine only and asks no other", async () => {
    repo("alpha");
    const r = await candidates(
      ["--here", "--json"],
      standIn({ unreachable: ["dark"] }),
    );
    const got = JSON.parse(r.text);
    expect(got.repositories).toHaveLength(1);
    expect(got.machines).toHaveLength(1);
    expect(r.text).not.toContain("dark");
  });
});
