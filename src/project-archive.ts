// Step 5, archiving the chats, of `fleetctl project deregister` (spec parts 4.6 and 4.7). Wired in by
// src/project-deregister.ts. Writes `<repo>/.fleet-archive/<date of the run>/`: a README, the whole team
// chat rebuilt from the ledger (`team-chat.jsonl`), and the files attached to it (`attachments.md` names
// every one; the clean text files are under `files/`). Every secret-shaped run is replaced before a byte
// is written. The ledger, the chat file and the attached files are only read. Whether the folder goes into
// git is decided last, by src/archive-publish.ts.
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { publishArchive } from "./archive-publish.ts";
import { archiveSessions } from "./archive-sessions.ts";
import {
  chatFilesDir,
  fmtSize,
  isChatFileId,
  isImageName,
  safeName,
} from "./chat-files.ts";
import { CHAT_KINDS } from "./chat-log.ts";
import { getFleetHome } from "./fleet-home.ts";
import { type LedgerRecord, ledgerPath, parseLedgerLine } from "./ledger.ts";
import type { StepDefinition } from "./project-runs.ts";
import { ARCHIVE_DIR } from "./repo-visibility.ts";
import { holdsSecret, redactSecrets } from "./secrets-check.ts";
import { refuseRealWrite } from "./test-guard.ts";

export { ARCHIVE_DIR };

const WARNING =
  "These are private conversations. Do not make this repository public while this folder is in its history.";

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function write(file: string, body: string | Uint8Array): void {
  refuseRealWrite(file, "a real project's chat archive");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}

/** The ledger's chat records. A ledger that is there and cannot be read throws, so the run stops. */
function chatRecords(root: string) {
  let text = "";
  try {
    text = readFileSync(ledgerPath(root), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const records: LedgerRecord[] = [];
  let unreadable = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const parsed = parseLedgerLine(line);
    if (!parsed.ok) unreadable++;
    else if (CHAT_KINDS.has(parsed.record.kind)) records.push(parsed.record);
  }
  return { records, unreadable };
}

/** `value` with every secret replaced, also one that only its field's name shows to be one. */
function cleaned(value: unknown, field = ""): unknown {
  if (typeof value === "string") {
    const out = redactSecrets(value);
    return out === value && holdsSecret(`${field}: ${value}`)
      ? "[secret removed]"
      : out;
  }
  if (Array.isArray(value)) return value.map((v) => cleaned(v, field));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, cleaned(v, k)]),
  );
}

// The line the composer adds to a message for each file (mods/fleet-view/attachments.js).
const ATTACHED =
  /\[attached\] (.+?) \(\d+(?:\.\d+)? (?:B|KB|MB|GB)\): (.+?)(?= \[attached\] |$)/g;

/** Every file a record's words name, with the words around it. */
function attachmentsOf(record: LedgerRecord) {
  return Object.values(record.data ?? {}).flatMap((words) => {
    if (typeof words !== "string") return [];
    const message = words.split("[attached]")[0]?.trim() ?? "";
    return [...words.matchAll(ATTACHED)].map((m) => ({
      name: m[1] as string,
      path: (m[2] as string).trim(),
      message,
    }));
  });
}

/**
 * Where a named file stands in this machine's chat folder. Only `chat-files/<id>/<name>` is ever read:
 * a message is free text, and may name any path.
 */
function chatFile(path: string) {
  const [folder, id = "", name = ""] = path.split(/[\\/]/).slice(-3);
  if (folder !== "chat-files" || !isChatFileId(id) || safeName(name) !== name)
    return null;
  return { id, name, path: join(chatFilesDir(getFleetHome()), id, name) };
}

const BINARY_NAME = /\.(pdf|zip|gz|7z|docx?|xlsx?|pptx?)$/i;

/** The file's words, or null when it is not a text file. */
function asText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Copies the file into the archive when it is clean text; else says why not. */
function keep(path: string, archive: string) {
  const no = (why: string) => ({ copied: false, said: why });
  const file = chatFile(path);
  if (!file) return no(`not copied, it is not a chat file (${path})`);
  let size: number;
  let bytes: Buffer;
  try {
    const stat = lstatSync(file.path);
    if (!stat.isFile()) throw new Error("not a file");
    size = stat.size;
    bytes = readFileSync(file.path);
  } catch {
    // Also a file that another machine keeps: only this one's are read.
    return no(`not copied, not found here (${path})`);
  }
  const stays = `it stays at ${file.path}`;
  if (isImageName(file.name))
    return no(`not copied (picture, ${fmtSize(size)}); ${stays}`);
  const text = BINARY_NAME.test(file.name) ? null : asText(bytes);
  if (text === null)
    return no(`not copied (binary file, ${fmtSize(size)}); ${stays}`);
  if (holdsSecret(text) || holdsSecret(file.name))
    return no(`left out, it holds a secret; ${stays}`);
  write(join(archive, "files", file.id, file.name), bytes);
  return { copied: true, said: `copied to files/${file.id}/${file.name}` };
}

export const archiveChats: StepDefinition["run"] = (run) => {
  const root = run.projectPath;
  if (root === null) throw new Error(`${run.project} has no folder`);
  const date = run.createdAt.slice(0, 10);
  const { records, unreadable } = chatRecords(root);
  const archive = join(root, ARCHIVE_DIR, date);

  // First, so that git never sees a byte of it unless publishArchive adds it.
  write(join(root, ARCHIVE_DIR, ".gitignore"), "*\n");
  write(
    join(archive, "README.md"),
    [
      "The team chat and attached files of a de-registered project.",
      `Project: ${run.project}`,
      `Date: ${date}`,
      WARNING,
      "",
    ].join("\n"),
  );
  write(
    join(archive, "team-chat.jsonl"),
    records.map((r) => `${JSON.stringify(cleaned(r))}\n`).join(""),
  );

  const kept = new Map<string, ReturnType<typeof keep>>();
  const list: string[] = [];
  for (const record of records)
    for (const { name, path, message } of attachmentsOf(record)) {
      const got = kept.get(path) ?? keep(path, archive);
      kept.set(path, got);
      list.push(
        redactSecrets(
          `- ${name}: ${got.said}\n  with the message of ${record.ts} from ${record.data?.from ?? record.actor ?? "not known"}: ${message}`,
        ),
      );
    }
  if (list.length > 0)
    write(join(archive, "attachments.md"), `${list.join("\n")}\n`);

  const copied = [...kept.values()].filter((k) => k.copied).length;
  const parts = [
    `archived ${count(records.length, "chat record")}`,
    ...(kept.size > 0
      ? [`attached files: ${copied} copied, ${kept.size - copied} not copied`]
      : []),
    ...(unreadable > 0
      ? [`${count(unreadable, "line")} of the ledger could not be read`]
      : []),
  ];

  return archiveSessions(run, archive).then(async (sessions) => {
    const prev = Array.isArray(run.input.retrySteps)
      ? run.input.retrySteps.map(String)
      : [];
    const needsMore =
      sessions.off.length > 0 || sessions.coreError !== undefined;
    const next = needsMore
      ? [...new Set([...prev, "Archiving the chats"])]
      : prev.filter((s) => s !== "Archiving the chats");
    if (next.length > 0) run.input.retrySteps = next;
    else delete run.input.retrySteps;

    const sessParts: string[] = [];
    if (sessions.archived > 0)
      sessParts.push(
        `agent conversations: ${count(sessions.archived, "conversation")} archived`,
      );
    for (const machine of sessions.off)
      sessParts.push(`${machine}: not read: off`);
    const published = await publishArchive(run);
    return [...parts, ...sessParts, published].join("; ");
  });
};
