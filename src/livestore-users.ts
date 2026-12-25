// The live store's users and what each may do (P26.SS1.SH1.T3). Two users per machine:
// - `<machine>-feed` may write only keys whose first token is its own machine's name (`$KV.<bucket>.<machine>.>`)
//   and read any key;
// - `<machine>-window` may read and watch, never write.
// The server's own config includes the file this module renders. It holds bcrypt hashes of the passwords and
// nothing else: the passwords themselves live in `fleetctl secret` on their own machine.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { refuseRealWrite } from "./test-guard.ts";

export const MACHINE_NAME = /^[A-Za-z0-9_-]{1,64}$/;

export interface Grant {
  machine: string;
  feedHash: string;
  windowHash: string;
}

/** What a user may send to JetStream to read keys: look a key up, and follow a bucket with an ephemeral watch. */
// (NATS wildcards stand for a whole word, so `KV_*` is not allowed: the stream name is one `*`.)
const READ_API = [
  "$JS.API.INFO",
  "$JS.API.STREAM.INFO.*",
  "$JS.API.STREAM.MSG.GET.*",
  "$JS.API.DIRECT.GET.*",
  "$JS.API.DIRECT.GET.*.>",
  "$JS.API.CONSUMER.CREATE.*",
  "$JS.API.CONSUMER.CREATE.*.>",
  "$JS.API.CONSUMER.INFO.*.*",
];

/** What the feed may also send: make a bucket, and write keys under its own name only. */
export function feedPublish(machine: string): string[] {
  return [
    ...READ_API,
    "$JS.API.STREAM.CREATE.*",
    `$KV.*.${machine}.>`,
    `log.${machine}.>`,
  ];
}

export function windowPublish(): string[] {
  return [...READ_API];
}

/** Every subject either user may listen on: its own answers and the key buckets' change feeds. */
export const SUBSCRIBE = ["_INBOX.>", "$KV.>", "log.>"];

export function isBcrypt(h: string): boolean {
  return /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(h);
}

function list(items: string[]): string {
  return `[${items.map((s) => JSON.stringify(s)).join(", ")}]`;
}

function user(name: string, hash: string, publish: string[]): string {
  return [
    `  {`,
    `    user: ${JSON.stringify(name)}`,
    `    password: ${JSON.stringify(hash)}`,
    `    permissions: {`,
    `      publish: { allow: ${list(publish)} }`,
    `      subscribe: { allow: ${list(SUBSCRIBE)} }`,
    `    }`,
    `  }`,
  ].join("\n");
}

/** The users file the server config includes: one feed and one window user for each granted machine. */
export function renderUsersConf(grants: Grant[]): string {
  const sorted = [...grants].sort((a, b) => a.machine.localeCompare(b.machine));
  const users: string[] = [];
  for (const g of sorted) {
    if (!MACHINE_NAME.test(g.machine))
      throw new Error(`bad machine name ${g.machine}`);
    if (!isBcrypt(g.feedHash) || !isBcrypt(g.windowHash))
      throw new Error(`${g.machine}: a password hash is not a bcrypt hash`);
    users.push(user(`${g.machine}-feed`, g.feedHash, feedPublish(g.machine)));
    users.push(user(`${g.machine}-window`, g.windowHash, windowPublish()));
  }
  return [
    "# Written by fleetctl livestore join. Bcrypt hashes only; no password is kept here.",
    "users: [",
    users.join("\n"),
    "]",
    "",
  ].join("\n");
}

export const GRANTS_FILE = "grants.json";
export const USERS_DIR = "users";
export const USERS_FILE = "users.conf";

/** The folder under the Mac's fleet home that holds the grants and the users file. */
export function storeDir(fleetHome: string): string {
  return join(fleetHome, "live-store");
}

export function usersDir(fleetHome: string): string {
  return join(storeDir(fleetHome), USERS_DIR);
}

export function readGrants(fleetHome: string): Grant[] {
  const p = join(storeDir(fleetHome), GRANTS_FILE);
  if (!existsSync(p)) return [];
  try {
    const j = JSON.parse(readFileSync(p, "utf8")) as { grants?: Grant[] };
    return Array.isArray(j.grants) ? j.grants : [];
  } catch {
    return [];
  }
}

function writeWhole(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** Write the users file (the folder the container mounts) from the grants kept beside it. */
export function writeUsers(fleetHome: string, grants: Grant[]): void {
  mkdirSync(usersDir(fleetHome), { recursive: true });
  writeWhole(
    join(storeDir(fleetHome), GRANTS_FILE),
    `${JSON.stringify({ grants }, null, 2)}\n`,
  );
  writeWhole(join(usersDir(fleetHome), USERS_FILE), renderUsersConf(grants));
}

/** Add or replace one machine's grant and rewrite the users file. */
export function grantMachine(fleetHome: string, g: Grant): Grant[] {
  const grants = readGrants(fleetHome).filter((x) => x.machine !== g.machine);
  grants.push(g);
  writeUsers(fleetHome, grants);
  return grants;
}

/** Make sure the users file exists (empty when nobody joined), so the container can start. */
export function ensureUsersFile(fleetHome: string): void {
  if (!existsSync(join(usersDir(fleetHome), USERS_FILE)))
    writeUsers(fleetHome, readGrants(fleetHome));
}
