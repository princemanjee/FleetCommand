// Task P30.SS2.SH1.T11, three finds taken over from P30.SS2.SH1.T14: Tokens & Access said "No secrets yet" with 4 secrets, Bugs
// "No bugs reported yet" with 2 bugs, and the Mailbox's "All open" was less than its "Needs you". The names and numbers are those
// of the window check's made-up fleet (dev/window-check.ts), on a machine joined to the live store as its window is.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { forgetLive } from "./fake-live-store.ts";
import {
  keepModState,
  type RecordedElement,
  type RecordedOp,
  resetSharedStore,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(new URL(`../mods/fleet-view/${f}`, import.meta.url).href);
const lib = await load("lib.js");
const secrets = await load("secrets.js");
const bugs = await load("bugsview.js");
const mailbox = await load("mailbox.js");

const SECRETS = [
  "livestore-window",
  "sample-courier-token",
  "sample-payments-key",
  "sample-staging-ssh",
];
const BUGS = [
  ["B1", "P2.SS1", "The cart total ignores the delivery cost"],
  ["B2", "P2.SS2", "The order page shows no date on a phone"],
] as const;

const kids = (e: unknown): unknown[] =>
  ((e as RecordedElement)?.__ops ?? [])
    .filter(([n]: RecordedOp) => n === "child" || n === "children")
    .flatMap(([, a]: RecordedOp) => a[0] as unknown[]);
/** Every text a drawn tree holds. */
function texts(e: unknown): string[] {
  if (typeof e === "string" || typeof e === "number") return [String(e)];
  if (Array.isArray(e)) return e.flatMap(texts);
  return kids(e).flatMap(texts);
}
const theme = new Proxy({}, { get: () => "#888888" });
const cx = { notify: () => {}, spawn: () => {} };
const navMark = (e: unknown) => e;

let restore = () => {};
beforeAll(() => {
  restore = keepModState();
  setRecordElements(true);
});
afterAll(() => {
  setRecordElements(false);
  forgetLive(lib, sharedStore);
  lib.forgetSecrets();
  mailbox.forgetMailbox(); // on Windows the next test file gets this same page
  lib.resetReads();
  resetSharedStore();
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
  restore();
});
beforeEach(() => {
  resetSharedStore();
  forgetLive(lib, sharedStore);
  lib.forgetSecrets();
  lib.resetReads();
  setExecHandler(async (_c, args = []) =>
    args.map(String).includes("secret")
      ? {
          code: 0,
          stdout: JSON.stringify(
            SECRETS.map((name) => ({
              name,
              kind: "token",
              owned_by: "check",
              shared_with: [],
              created_at: "2026-12-29T00:00:00Z",
            })),
          ),
          stderr: "",
        }
      : { code: 1, stdout: "", stderr: "no" },
  );
  lib.liveValues().set("fleet", "mac._.machine", { reachable: true });
  lib.setLiveWho({ here: "mac" });
  lib.setLiveState({ phase: "live" });
});

describe("Tokens & Access with 4 secrets", () => {
  const page = () =>
    texts(
      secrets.secretsView(
        { uses: [], projects: [], width: 1400, confirm: null, navMark },
        theme,
      ),
    ).join(" | ");
  it("says it reads, then lists the four; at no draw that there are none", async () => {
    expect(page()).toContain("Reading the list of secrets");
    expect(page()).not.toContain("No secrets yet");
    await lib.loadSecrets();
    for (const name of SECRETS) expect(page()).toContain(name);
    expect(page()).not.toContain("No secrets yet");
    expect(secrets.secretsHeader()).toBe("4 secrets");
  });
  it("nor when the page is opened before the store's values are in", async () => {
    lib.setLiveState({ phase: "loading" });
    await lib.loadSecrets();
    expect(page()).not.toContain("No secrets yet");
    lib.setLiveState({ phase: "live" });
    await lib.loadSecrets();
    expect(secrets.secretsHeader()).toBe("4 secrets");
  });
});

describe("Bugs with 2 bugs", () => {
  const page = () => texts(bugs.bugsView({}, theme, cx, () => {})).join(" | ");
  const send = () => {
    const v = lib.liveValues();
    for (const [id, station, title] of BUGS)
      v.set("bugs", `mac.sample-shop.${id}`, {
        id,
        project: "sample-shop",
        title,
        happens: "It is wrong.",
        should: "It should be right.",
        severity: "normal",
        station,
        task: `${station}.SH1.T1`,
        state: "open",
        task_status: "backlog",
        created: "2026-12-29T00:00:00.000Z",
      });
    v.set("bugs", "mac._.sent", { unread: [] });
  };
  it("lists both", async () => {
    send();
    await bugs.loadBugs();
    for (const [, , title] of BUGS) expect(page()).toContain(title);
    expect(page()).toMatch(/All projects \| 2/);
    expect(page()).not.toContain("No bugs reported yet");
    expect(bugs.bugsHeader().sub).toBe("2 open · 2 reported");
  });
  it("read before they are sent it does not say none, and lists them at its next read", async () => {
    await bugs.loadBugs();
    expect(page()).not.toContain("No bugs reported yet");
    expect(bugs.bugsHeader().sub).not.toMatch(/\d/);
    send();
    await bugs.loadBugs();
    expect(bugs.bugsHeader().sub).toBe("2 open · 2 reported");
  });
});

describe("the Mailbox", () => {
  const S = mailbox.stateForTest();
  const ask = (id: string) => ({
    id,
    kind: "ask",
    type: "message",
    slug: "local:sample-shop",
    from: "first-mate",
    text: "May I renew the staging certificate?",
    ts: "2026-12-29T10:00:00.000Z",
  });
  const report = (id: string) => ({
    ...ask(id),
    kind: "report",
    type: "report",
    text: "The cart summary is on the page.",
  });
  const draw = (filter: string, items: unknown[], decisions?: number) => {
    Object.assign(S, { items, filter, at: Date.now(), failed: false });
    if (decisions === undefined) sharedStore.delete("mp.decisions");
    else sharedStore.set("mp.decisions", { n: decisions });
    const said = texts(mailbox.mailboxView({ navMark }, theme, cx));
    const chip = (label: string) => said[said.indexOf(label) + 1];
    return {
      needs: chip("Needs you"),
      open: chip("All open"),
      said: said.join(" | "),
    };
  };
  beforeEach(() => Object.assign(S, { done: new Set(), snooze: {} }));

  it("'All open' is never less than 'Needs you', which is the badge's number", () => {
    for (const asks of [0, 1, 2])
      for (const reports of [0, 1])
        for (const waiting of [0, 3]) {
          const items = [
            ...Array.from({ length: asks }, (_, i) => ask(`a${i}`)),
            ...Array.from({ length: reports }, (_, i) => report(`r${i}`)),
          ];
          const d = draw("needs", items, waiting);
          expect([d.needs, d.open]).toEqual([
            String(asks + waiting),
            String(asks + reports + waiting),
          ]);
          expect(lib.needsYouNow()).toBe(asks + waiting);
        }
  });

  it("with nothing open here and the decisions not read, 'All open' does not say all is clear", () => {
    const d = draw("open", []);
    expect([d.needs, d.open]).toEqual(["–", "–"]);
    expect(d.said).not.toContain("All clear");
    expect(d.said).toContain("The decisions are not read yet");
  });

  it("says all is clear once both were read and nothing waits", () => {
    expect(draw("open", [], 0).said).toContain("All clear");
  });
});
