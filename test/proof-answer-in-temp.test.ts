// Task P31.SS1.SH1.T43: a copy of the repository may lie in the temporary folder (the landing's check of plain main
// does), and test/proof-answer.test.ts must pass there too. Twice on 30 Dec 2026 it did not, and gave a false red.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

const checkout = join(import.meta.dir, "..");
const copy = realpathSync(mkdtempSync(join(tmpdir(), "fc-copy-in-temp-")));
afterAll(() => rmSync(copy, { recursive: true, force: true }));

test("test/proof-answer.test.ts passes in a copy of the repository in the temporary folder", () => {
  // Every file a commit of this checkout would hold, as a clone has them.
  const listed = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: checkout, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  expect(listed.status).toBe(0);
  for (const name of listed.stdout.split("\0"))
    if (name !== "" && existsSync(join(checkout, name)))
      cpSync(join(checkout, name), join(copy, name), { recursive: true });
  // The packages this checkout uses, which may be its own or those of a folder above it.
  const found = Bun.resolveSync("smol-toml", checkout);
  const modules = found.slice(0, found.lastIndexOf(`${sep}node_modules${sep}`));
  symlinkSync(
    join(modules, "node_modules"),
    join(copy, "node_modules"),
    "junction",
  );
  const r = spawnSync(
    process.execPath,
    ["test", "./test/proof-answer.test.ts"],
    { cwd: copy, env: { ...process.env }, encoding: "utf8" },
  );
  expect({ code: r.status, output: r.status === 0 ? "" : r.stderr }).toEqual({
    code: 0,
    output: "",
  });
}, 120_000);
