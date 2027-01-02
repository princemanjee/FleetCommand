// The Director starts nothing in a project that is paused, new, registering or de-registering (task P36.SS11.SH1.T1).
import { afterAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { directorSettings } from "../src/director.ts";
import {
  type ProjectState,
  writeSpacedockRegistry,
} from "../src/fleet-home.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "director-state-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

test("only an active project is started in and reviewed", () => {
  const home = join(base, "fleet-home");
  mkdirSync(home);
  const states: (ProjectState | undefined)[] = [
    undefined,
    "active",
    "paused",
    "new",
    "registering",
    "de-registering",
  ];
  writeSpacedockRegistry(
    home,
    states.map((status, i) => {
      const name = `p${i}`;
      const path = join(base, name);
      mkdirSync(join(path, ".fleet"), { recursive: true });
      writeFileSync(
        join(path, ".fleet", "ops.toml"),
        `schema_version = 1\nname = "${name}"\n\n[director]\nstart = true\n\n[director.caps]\nclaude-code = 1\n\n[[director.machines]]\nname = "mac"\nmax_cloud = 1\nmax_local = 1\n`,
      );
      return { name, path, ...(status ? { status } : {}) };
    }),
  );
  const got = directorSettings(home);
  expect(got.review.map((p) => p.name)).toEqual(["p0", "p1"]);
  expect(got.docks.map((p) => p.name)).toEqual(["p0", "p1"]);
});
