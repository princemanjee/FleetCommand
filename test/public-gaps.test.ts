// The gaps a review found in the public check (P24.SS3.SH1.T7). Each value is put together here, so that no file
// holds it as written.
import { afterAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { privateInCommit, privateInSite } from "../scripts/private-files.ts";
import {
  findInMessage,
  findPrivateText,
  findPublished,
  isPublic,
  type PrivateName,
} from "../scripts/public-names.ts";
import { scratchDir } from "../src/scratch.ts";
import { findSh } from "./find-sh.ts";

const root = resolve(import.meta.dir, "..");
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const j = (...parts: string[]) => parts.join("");
const FIRST = j("Pri", "nce");
const LAST = j("Man", "jee");
const ROG = j("R", "OG");
const STUDIO = j("Stu", "dio");
const NAMES: PrivateName[] = [{ kind: "project name", name: "HarbourShop" }];

const found = (l: string, file = "docs/a.md") =>
  findPublished(file, l).length > 0;

test("a publish refuses a home folder on any drive, however written, and an e-mail address", () => {
  const user = j("jd", "oe");
  for (const l of [
    `C:\\Users\\${user}\\notes`,
    `C:\\\\Users\\\\${user}\\\\notes`,
    `D:\\Users\\${user}`,
    `E:/Work/${j("Har", "bour")}/x`,
    `write to ${user}@${j("mail", "host")}.com`,
  ])
    expect([l, found(l)]).toEqual([l, true]);
  expect(found("C:\\Users\\<name>\\notes and me@example.com")).toBe(false);
});

test("a built page's example folders pass: the build writes their marks as codes and runs words on", () => {
  for (const l of [
    "<p><code>C:\\Users\\&lt;name&gt;</code>. Then</p>",
    "<code>~/Documents/GitHub/FleetCommand</code>",
    '"text":"C:\\\\Users\\\\\\u003cname> and C:\\\\Code\\\\FleetCommand Set-Location"',
  ])
    expect([l, findPublished("docs/a.html", l)]).toEqual([l, []]);
  const real = `<code>D:\\${j("Har", "bour")}\\x</code>`;
  expect(found(real, "docs/a.html")).toBe(true);
});

test("the surname alone, an underscore, a space that does not break: all are the same name", () => {
  for (const l of [
    `ask ${LAST}`,
    `${FIRST.toLowerCase()}_desktop`,
    `the_${ROG.toLowerCase()}_laptop`,
    `mac_${STUDIO.toLowerCase()}`,
    `Mac\u00a0${STUDIO}`,
    `Mac&nbsp;${STUDIO}`,
  ])
    expect([l, found(l)]).toEqual([l, true]);
  expect(found(`${FIRST.toLowerCase()}${LAST.toLowerCase()} on GitHub`)).toBe(
    false,
  );
  expect(found(`a copy of The Little ${FIRST}`)).toBe(false);
});

test("a private IPv6 address, a tailnet name, a Mac's own name and a mounted disk are refused", () => {
  for (const l of [
    `ssh ${j("fd7a:", "115c:a1e0::1a2b")}`,
    `ssh ${j("fe80::", "1c2d:3e4f")}%en0`,
    `open http://box.${j("tail1a2b.", "ts.net")}/`,
    `ssh ${j("Jane-", "MacBook-Pro", ".local")}`,
    `ls /Volumes/${j("Backup", "Disk")}/x`,
  ])
    expect([l, findPrivateText("docs/a.md", l).length > 0, found(l)]).toEqual([
      l,
      true,
      true,
    ]);
  for (const l of [
    "fd7a:115c:a1e0::/48 and fe80::/10",
    "names under `*.ts.net`",
    "My-MacBook-Pro.local and /Volumes/<disk>",
  ])
    expect([l, found(l)]).toEqual([l, false]);
});

test("a registered project's name is refused by a publish, in the commit and in the built site", () => {
  const d = scratchDir("public-gaps-");
  dirs.push(d);
  writeFileSync(join(d, "README.md"), "about HarbourShop\n");
  const git = (...a: string[]) =>
    Bun.spawnSync(["git", ...a], { cwd: d })
      .stdout.toString()
      .trim();
  git("init", "--quiet");
  git("add", "--all");
  git("-c", "user.name=t", "-c", "user.email=t@x", "commit", "-qm", "x");
  const at = git("rev-parse", "HEAD");
  expect(privateInCommit(d, at, NAMES)).toEqual([
    "README.md:1: real project name",
  ]);
  expect(privateInSite(d, at, d, NAMES)).toContain(
    "README.md:1: real project name",
  );
});

test("CHANGELOG.md is checked although the site leaves it out: it gives a release its notes", () => {
  expect(isPublic("CHANGELOG.md", ["CHANGELOG.md"])).toBe(true);
});

test("a commit message is read by the same rules", () => {
  expect(findInMessage(`Try it on the ${ROG}`, [])).toHaveLength(1);
  expect(findInMessage("Ship HarbourShop", NAMES)).toHaveLength(1);
  expect(findInMessage(`Fix the laptop\n# on the ${ROG}`, NAMES)).toEqual([]);
});

test("the commit-msg hook refuses a message with private text", () => {
  const d = scratchDir("public-hook-");
  dirs.push(d);
  // The hook runs the checkout's own script: a stand-in here hands it on to the real one.
  const script = join(d, "scripts/public-names.ts");
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(
    script,
    `const r = Bun.spawnSync([process.execPath, ${JSON.stringify(join(root, "scripts/public-names.ts"))}, ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"] });\nprocess.exit(r.exitCode);\n`,
  );
  copyFileSync(join(root, ".githooks/commit-msg"), join(d, "commit-msg"));
  const run = (message: string) => {
    writeFileSync(join(d, "msg"), message);
    return Bun.spawnSync([findSh(), "commit-msg", "msg"], { cwd: d }).exitCode;
  };
  expect(run("Fix the laptop\n")).toBe(0);
  expect(run(`Fix the ${ROG} laptop\n`)).toBe(1);
});
