// Step 5 of `fleetctl project deregister` (spec part 4.7): the team chat and the attached files go
// to `.fleet-archive/<date>/`, secrets replaced. Throwaway fleet home and repository.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachFiles, type ChatFile, fmtSize } from "../src/chat-files.ts";
import { chatLogPath, noteChat } from "../src/chat-log.ts";
import { ledgerPath, makeRecord } from "../src/ledger.ts";
import { archiveChats } from "../src/project-archive.ts";
import type { ProjectRun } from "../src/project-runs.ts";

// Made up, and built here so that no key-shaped text stands in the file.
const KEY = `sk-${"Zq7Lm2Xv9Rt4".repeat(3)}`;
const REMOVED = "[secret removed]";

// What the step says after the archive is committed in a private repository with no origin.
const PUBLISHED = "committed on main; there is no origin to push to";

let before: string | undefined;
let visibility: string | undefined;
let base: string;
let home: string;
let project: string;
let archive: string;

beforeEach(() => {
  before = process.env.FLEET_HOME;
  base = realpathSync(mkdtempSync(join(tmpdir(), "archive-")));
  home = join(base, "home");
  project = join(base, "demo");
  mkdirSync(join(project, ".fleet", "ledger"), { recursive: true });
  const git = (...args: string[]) =>
    expect(
      spawnSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
        { cwd: project },
      ).status,
    ).toBe(0);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("commit", "-q", "--allow-empty", "-m", "first");
  visibility = process.env.FLEETCTL_REPO_VISIBILITY;
  process.env.FLEETCTL_REPO_VISIBILITY = "private";
  process.env.FLEET_HOME = home;
  archive = join(project, ".fleet-archive", "2027-01-02");
});

afterEach(() => {
  if (before === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = before;
  if (visibility === undefined) delete process.env.FLEETCTL_REPO_VISIBILITY;
  else process.env.FLEETCTL_REPO_VISIBILITY = visibility;
  rmSync(base, { recursive: true, force: true });
});

const run = (): ProjectRun => ({
  id: "deregister-20270102030405-abcdef",
  workflow: "deregister",
  project: "demo",
  projectPath: project,
  askedBy: "owner",
  createdAt: "2027-01-02T03:04:05.000Z",
  input: {},
  steps: [],
});

const say = (text: string, from = "ty") =>
  makeRecord({ kind: "message.say", data: { from, text } });

/** The ledger as fleetctl writes it, and the chat file built from it. */
function writeLedger(records: object[]) {
  const file = ledgerPath(project);
  const lines = records.map((r) => JSON.stringify(r));
  writeFileSync(file, `${lines.join("\n")}\n`);
  noteChat(file, lines.at(-1) as string);
  return file;
}

const chat = () =>
  readFileSync(join(archive, "team-chat.jsonl"), "utf8")
    .trimEnd()
    .split("\n")
    .map((l) => JSON.parse(l));

const attached = () => readFileSync(join(archive, "attachments.md"), "utf8");

/** Every file under the archive, as one text. */
const everything = () =>
  (readdirSync(archive, { recursive: true }) as string[])
    .map((n) => {
      try {
        return `${n}\n${readFileSync(join(archive, n), "utf8")}`;
      } catch {
        return n;
      }
    })
    .join("\n");

/** Attaches the files as the window does, and returns the message line that names them. */
function attach(files: Record<string, string | Uint8Array>) {
  const from = join(base, "desktop");
  mkdirSync(from, { recursive: true });
  const paths = Object.entries(files).map(([name, body]) => {
    const p = join(from, name);
    writeFileSync(p, body);
    return p;
  });
  const got = attachFiles(paths, { fleetHome: home });
  const line = (f: ChatFile) =>
    `[attached] ${f.name} (${fmtSize(f.size)}): ${f.path}`;
  return { got, text: ["here they are", ...got.map(line)].join(" ") };
}

describe("archiving the chats", () => {
  test("3,000 chat lines are all archived, the made-up key replaced", async () => {
    const records = Array.from({ length: 3000 }, (_, i) =>
      say(i === 1234 ? `use ${KEY} for it` : `line ${i} ${"x".repeat(200)}`),
    );
    // A record that is no chat record stays out.
    records.push(makeRecord({ kind: "ship.dispatch", data: { id: "T1" } }));
    writeLedger(records);

    await archiveChats(run());

    const lines = chat();
    expect(lines).toHaveLength(3000);
    expect(lines[0].data.text).toStartWith("line 0 ");
    expect(lines[2999].data.text).toStartWith("line 2999 ");
    expect(lines[1234].data.text).toBe(`use ${REMOVED} for it`);
    expect(everything()).not.toContain(KEY);
    expect(readFileSync(join(archive, "README.md"), "utf8")).toBe(
      [
        "The team chat and attached files of a de-registered project.",
        "Project: demo",
        "Date: 2027-01-02",
        "These are private conversations. Do not make this repository public while this folder is in its history.",
        "",
      ].join("\n"),
    );
  });

  test("a secret is replaced in every field of a record, and a long message stays whole", async () => {
    const long = `${"word ".repeat(20000)}end`;
    writeLedger([
      makeRecord({
        kind: "approval.ask",
        data: { env: { token: "abcdefgh12345678" }, args: [KEY] },
      }),
      say(long),
    ]);

    await archiveChats(run());

    const [ask, message] = chat();
    expect(ask.data).toEqual({ env: { token: REMOVED }, args: [REMOVED] });
    expect(message.data.text).toBe(long);
  });

  test("a text attachment with a key is left out and named; a picture is named with its size and is not there", async () => {
    const { got, text } = attach({
      "notes.txt": `the key is ${KEY}\n`,
      "shot.png": new Uint8Array(2048),
      "data.bin": new Uint8Array([1, 0, 2]),
      "plan.md": "# the plan\n",
    });
    writeLedger([say(text)]);

    const result = await archiveChats(run());

    const [notes, shot, bin, plan] = got as [
      ChatFile,
      ChatFile,
      ChatFile,
      ChatFile,
    ];
    const list = attached();
    expect(list).toContain("notes.txt: left out, it holds a secret");
    expect(list).toContain(
      `shot.png: not copied (picture, 2 KB); it stays at ${shot.path}`,
    );
    expect(list).toContain(
      `data.bin: not copied (binary file, 3 B); it stays at ${bin.path}`,
    );
    expect(list).toContain(`plan.md: copied to files/${plan.id}/plan.md`);
    expect(list).toContain("here they are");
    expect(readdirSync(join(archive, "files", notes.id))).toEqual(["plan.md"]);
    expect(everything()).not.toContain(KEY);
    expect(result).toBe(
      `archived 1 chat record; attached files: 1 copied, 3 not copied; ${PUBLISHED}`,
    );
  });

  test("a password in quotes or behind a longer name is replaced, and its file left out", async () => {
    // Made up.
    const forms = [
      `{"password": "made-up-value-1"}`,
      "DB_PASSWORD=made-up-value-2",
      `{\\"client_secret\\":\\"made-up-value-3\\"}`,
      "AWS_SECRET_ACCESS_KEY='made-up-value-4'",
    ];
    const { text } = attach({
      "settings.json": forms[0] as string,
      "app.env": `${forms[1]}\n`,
    });
    writeLedger([
      ...forms.map((f) => say(f)),
      makeRecord({
        kind: "approval.ask",
        data: { env: { DB_PASSWORD: "made-up-value-5" } },
      }),
      say(text),
    ]);

    await archiveChats(run());

    expect(everything()).not.toContain("made-up-value");
    expect(chat()[4].data.env.DB_PASSWORD).toBe(REMOVED);
    for (const name of ["settings.json", "app.env"])
      expect(attached()).toContain(`${name}: left out, it holds a secret`);
    expect(existsSync(join(archive, "files"))).toBe(false);
  });

  test("a file kept on another machine is named as not found here", async () => {
    const there =
      "C:\\Users\\someone\\.fleet\\chat-files\\20270101-120000-0a1b2c3d\\far.txt";
    writeLedger([say(`look [attached] far.txt (12 B): ${there}`)]);

    await archiveChats(run());

    expect(attached()).toContain(
      `far.txt: not copied, not found here (${there})`,
    );
  });

  test("only files of the chat are read: another path, a link and a missing file are named, not copied", async () => {
    const outside = join(base, "outside.txt");
    writeFileSync(outside, "not for the archive\n");
    const { got, text } = attach({ "gone.txt": "a", "link.txt": "b" });
    const [gone, link] = got as [ChatFile, ChatFile];
    rmSync(gone.path);
    rmSync(link.path);
    // Windows lets no ordinary account link to a file; there link.txt is only a missing file.
    if (process.platform !== "win32") symlinkSync(outside, link.path);
    writeLedger([say(`${text} [attached] outside.txt (20 B): ${outside}`)]);

    await archiveChats(run());

    const list = attached();
    expect(list).toContain("gone.txt: not copied, not found here");
    expect(list).toContain("link.txt: not copied, not found here");
    expect(list).toContain("outside.txt: not copied, it is not a chat file");
    expect(existsSync(join(archive, "files"))).toBe(false);
    expect(everything()).not.toContain("not for the archive");
  });

  test("the ledger, the chat file and the attached file keep their bytes, and nothing shows in git", async () => {
    const { got, text } = attach({ "notes.txt": `key ${KEY}\n` });
    const ledger = writeLedger([say(text), say(`and ${KEY}`)]);
    const files = [ledger, chatLogPath(ledger), (got[0] as ChatFile).path];
    const was = files.map((f) => readFileSync(f));

    await archiveChats(run());
    // A step must be safe to run twice.
    await archiveChats(run());

    expect(files.map((f) => readFileSync(f))).toEqual(was);
    expect(chat()).toHaveLength(2);
    const status = spawnSync(
      "git",
      ["status", "--porcelain", "--", ".fleet-archive"],
      { cwd: project, encoding: "utf8" },
    );
    expect(status.stdout).toBe("");
  });

  test("a ledger that cannot be read stops the step; a torn line is counted", async () => {
    mkdirSync(ledgerPath(project));
    expect(() => archiveChats(run())).toThrow();
    rmSync(ledgerPath(project), { recursive: true });

    writeFileSync(ledgerPath(project), `${JSON.stringify(say("hi"))}\n{"v":1,`);

    expect(await archiveChats(run())).toBe(
      `archived 1 chat record; 1 line of the ledger could not be read; ${PUBLISHED}`,
    );
  });
});
