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
  /** Only on the two machines of a store with a backup (task P27.SS1.SH2.T2): the user that copies and leads it. */
  keeperHash?: string;
}

export const STANDBY_FILE = "standby.conf";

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

/** A keeper writes everything in the store of its own machine, and only reads the other one's. */
export function keeperPublish(own: boolean): string[] {
  return own
    ? ["$JS.API.>", "$KV.>", "log.>"]
    : [...READ_API, "$JS.API.STREAM.LIST"];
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

/**
 * The users file the server config includes: one feed and one window user for each granted machine, and the keepers of a
 * store with a backup. `own` is the machine this store runs on. `standby`: the keepers only.
 */
export function renderUsersConf(
  grants: Grant[],
  own?: string,
  standby = false,
): string {
  const sorted = [...grants].sort((a, b) => a.machine.localeCompare(b.machine));
  const users: string[] = [];
  for (const g of sorted) {
    if (!MACHINE_NAME.test(g.machine))
      throw new Error(`bad machine name ${g.machine}`);
    if (!isBcrypt(g.feedHash) || !isBcrypt(g.windowHash))
      throw new Error(`${g.machine}: a password hash is not a bcrypt hash`);
    if (!standby) {
      users.push(user(`${g.machine}-feed`, g.feedHash, feedPublish(g.machine)));
      users.push(user(`${g.machine}-window`, g.windowHash, windowPublish()));
    }
    if (g.keeperHash === undefined) continue;
    if (!isBcrypt(g.keeperHash))
      throw new Error(`${g.machine}: a password hash is not a bcrypt hash`);
    users.push(
      user(
        `${g.machine}-keeper`,
        g.keeperHash,
        keeperPublish(g.machine === own),
      ),
    );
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

/** The machine this store runs on, as a store with a backup keeps it beside the grants. */
export function storeOwner(fleetHome: string): string | undefined {
  try {
    const v = JSON.parse(
      readFileSync(join(storeDir(fleetHome), GRANTS_FILE), "utf8"),
    ) as { own?: unknown };
    return typeof v.own === "string" ? v.own : undefined;
  } catch {
    return undefined;
  }
}

/** Write the users file (the folder the container mounts) from the grants kept beside it. */
export function writeUsers(
  fleetHome: string,
  grants: Grant[],
  own: string | undefined = storeOwner(fleetHome),
): void {
  mkdirSync(usersDir(fleetHome), { recursive: true });
  writeWhole(
    join(storeDir(fleetHome), GRANTS_FILE),
    `${JSON.stringify({ ...(own ? { own } : {}), grants }, null, 2)}\n`,
  );
  // The standby file first: whoever may only copy must never be missing from it.
  if (grants.some((g) => g.keeperHash !== undefined))
    writeWhole(
      join(usersDir(fleetHome), STANDBY_FILE),
      renderUsersConf(grants, own, true),
    );
  writeWhole(
    join(usersDir(fleetHome), USERS_FILE),
    renderUsersConf(grants, own),
  );
}

/** Add or replace one machine's grant and rewrite the users file. */
export function grantMachine(fleetHome: string, g: Grant): Grant[] {
  const had = readGrants(fleetHome);
  const grants = had.filter((x) => x.machine !== g.machine);
  // A machine that joins again keeps its keeper.
  const keeperHash =
    g.keeperHash ?? had.find((x) => x.machine === g.machine)?.keeperHash;
  grants.push({ ...g, ...(keeperHash ? { keeperHash } : {}) });
  writeUsers(fleetHome, grants);
  return grants;
}

/** Make sure the users file exists (empty when nobody joined), so the container can start. */
export function ensureUsersFile(fleetHome: string): void {
  if (!existsSync(join(usersDir(fleetHome), USERS_FILE)))
    writeUsers(fleetHome, readGrants(fleetHome));
}
