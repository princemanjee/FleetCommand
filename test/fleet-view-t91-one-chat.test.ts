// Task P10.SS1.SH1.T91: the team chat (First Mate chat) and the Mailbox show the same conversation on every machine.
// Before, each machine's FleetView read its own copy's ledger: the PC showed the PC's messages, the Mac the Mac's,
// and a line sent from the Mac went into the Mac's ledger, which the PC's First Mate (the plan home's) never reads.
// Now every real machine's copy of a project is one conversation: the records of all copies, cut to one window and
// merged by id, and a new line goes to the plan home's copy. These tests build the PC's and the Mac's view of the
// same two ledgers, as each machine reads them (its own whole, the other's through its snapshot), and check both
// list the same lines in the same order, with the same Mailbox ids, and send to the same place.
import { describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const REMOTE = "github.com/princemanjee/fleetcommand";
const MAC = "macstudios-mac-studio";
const PC = "prince-desktop";
const sd = (fleet: string, slug: string, path: string, extra = {}) => ({
  name: "FleetCommand",
  slug,
  path,
  fleet,
  remote: REMOTE,
  ...extra,
});
// The fleets as each machine's selector lists them.
const PC_CHOICES = [
  { value: "local", local: true, via: "", hosted: false, host: PC },
  { value: MAC, local: false, via: "", hosted: false, host: MAC },
  {
    value: "fc-ubuntu",
    local: false,
    via: MAC,
    hosted: true,
    host: "fc-ubuntu",
  },
  {
    value: "rog",
    local: false,
    via: "",
    hosted: false,
    host: "laptop-tp0nnl4l",
  },
];
const MAC_CHOICES = [
  { value: "local", local: true, via: "", hosted: false, host: MAC },
  { value: PC, local: false, via: "", hosted: false, host: PC },
  {
    value: "fc-ubuntu",
    local: false,
    via: "",
    hosted: true,
    host: "fc-ubuntu",
  },
];
// The copies of FleetCommand as each machine lists them: the same folders, under the names that machine uses.
const PC_SDS = [
  sd("local", "fleetcommand", "W:\\Code\\Github\\FleetCommand"),
  sd(MAC, `${MAC}:fleetcommand`, "~/Documents/GitHub/FleetCommand"),
  sd("fc-ubuntu", "fc-ubuntu:fleetcommand", "~/Documents/GitHub/FleetCommand"),
  {
    ...sd("local", "wipeout", "W:\\Code\\Github\\wipEout"),
    name: "wipEout",
    remote: "github.com/princemanjee/wipeout",
  },
];
const MAC_SDS = [
  sd("local", "fleetcommand", "~/Documents/GitHub/FleetCommand"),
  sd(PC, `${PC}:fleetcommand`, "W:\\Code\\Github\\FleetCommand"),
  sd("fc-ubuntu", "fc-ubuntu:fleetcommand", "~/Documents/GitHub/FleetCommand"),
];

// Two ledgers, as lib.mapLedgerEvent shows their records. The PC's: 400 task reports (more than one window) with
// an old message from the First Mate and the owner's line; the Mac's: an agent's question and an approval request.
const at = (min: number) =>
  new Date(Date.UTC(2026, 11, 16, 12, 0) + min * 60000).toISOString();
const msg = (
  id: string,
  min: number,
  from: string,
  to: string,
  text: string,
  extra = {},
) => ({
  id,
  ts: at(min),
  kind: "message.say",
  type: "message",
  from,
  to,
  text,
  thread: id,
  task: null,
  ...extra,
});
const report = (id: string, min: number) => ({
  id,
  ts: at(min),
  kind: "ship.report",
  type: "task",
  from: "cmd-T1",
  to: "all",
  text: `step ${id}`,
  task: "T1",
});
const PC_LEDGER = [
  msg(
    "pc-old",
    0,
    "first-mate",
    "ty",
    "Morning: three tasks are ready for review.",
  ),
  ...Array.from({ length: 400 }, (_, i) => report(`pc-r${i}`, 1 + i * 0.1)),
  msg("pc-own", 60, "ty", "all", "Start the Mac landing after lunch"),
];
const MAC_LEDGER = [
  msg("mac-q", 50, "cmd-T91", "ty", "Should the chat merge both ledgers?"),
  {
    id: "mac-ap",
    ts: at(55),
    kind: "approval.ask",
    type: "approval",
    approvalId: "mac-ap",
    from: "cmd-T91",
    to: "ty",
    text: "Run the Mac proof in an isolated window",
    thread: "mac-ap",
    task: "T91",
  },
  ...Array.from({ length: 10 }, (_, i) => report(`mac-r${i}`, 56 + i * 0.1)),
];
// What another machine's snapshot carries (src/screen-helpers.ts eventsForScreen): every older message whole and
// the last 300 records; older other records come as brief records, which the screens drop.
const snapshotOf = (ledger: typeof PC_LEDGER) => {
  const tail = ledger.slice(-300);
  const older = ledger
    .slice(0, Math.max(0, ledger.length - 300))
    .filter(
      (e) =>
        e.kind === "message.say" ||
        e.kind === "approval.ask" ||
        e.kind === "approval.decide",
    );
  return [...older, ...tail];
};

describe("one conversation on every machine (task P10.SS1.SH1.T91)", () => {
  test("each machine finds the same real copies; the plan home's copy takes new lines", async () => {
    const { conversationCopies } = await load("onechat.js");
    // The PC is the plan home (`fleetctl plan home windows`): to itself `here`.
    const pc = conversationCopies(PC_SDS, "fleetcommand", {
      choices: PC_CHOICES,
      home: { home: "windows", here: true },
    });
    expect(pc.copies.map((x: { slug: string }) => x.slug)).toEqual([
      "fleetcommand",
      `${MAC}:fleetcommand`,
    ]);
    expect(pc.send.slug).toBe("fleetcommand");
    expect(pc.many).toBe(true);
    // The Mac with the plan home set to the PC (`fleetctl plan home prince-desktop`).
    const mac = conversationCopies(MAC_SDS, "fleetcommand", {
      choices: MAC_CHOICES,
      home: { home: PC, here: false },
    });
    expect(mac.copies.map((x: { slug: string }) => x.slug)).toEqual([
      "fleetcommand",
      `${PC}:fleetcommand`,
    ]);
    expect(mac.send.slug).toBe(`${PC}:fleetcommand`);
    expect(mac.key).toBe(pc.key);
    // Opening the Mac's copy on the PC is the same conversation, still sent to the plan home.
    const pcOpensMac = conversationCopies(PC_SDS, `${MAC}:fleetcommand`, {
      choices: PC_CHOICES,
      home: { home: "windows", here: true },
    });
    expect(pcOpensMac.send.slug).toBe("fleetcommand");
    // No plan home known: the open copy takes new lines, as before.
    const noHome = conversationCopies(MAC_SDS, "fleetcommand", {
      choices: MAC_CHOICES,
      home: null,
    });
    expect(noHome.send.slug).toBe("fleetcommand");
    expect(noHome.copies).toHaveLength(2);
  });

  test("a test container's copy, another project and an unknown slug keep their own log", async () => {
    const { conversationCopies } = await load("onechat.js");
    const box = conversationCopies(PC_SDS, "fc-ubuntu:fleetcommand", {
      choices: PC_CHOICES,
    });
    expect(box.copies.map((x: { slug: string }) => x.slug)).toEqual([
      "fc-ubuntu:fleetcommand",
    ]);
    expect(box.many).toBe(false);
    const wip = conversationCopies(PC_SDS, "wipeout", { choices: PC_CHOICES });
    expect(wip.copies).toHaveLength(1);
    expect(
      conversationCopies(PC_SDS, "herdr-loose-claude", { choices: PC_CHOICES }),
    ).toBeNull();
    // A copy listed with no remote (an older fleetctl) joins the project of its name.
    const older = [PC_SDS[0], { ...PC_SDS[1], remote: "" }];
    expect(
      conversationCopies(older, "fleetcommand", { choices: PC_CHOICES }).copies,
    ).toHaveLength(2);
  });

  test("the PC and the Mac list the same lines in the same order", async () => {
    const { mergeConversation } = await load("onechat.js");
    // The PC reads its own ledger whole and the Mac's snapshot; the Mac the other way round. The plan home's copy
    // is given first on both (conversation.js sorts the send copy first).
    const onPC = mergeConversation([
      { slug: "fleetcommand", events: PC_LEDGER },
      { slug: `${MAC}:fleetcommand`, events: snapshotOf(MAC_LEDGER) },
    ]);
    const onMac = mergeConversation([
      { slug: `${PC}:fleetcommand`, events: snapshotOf(PC_LEDGER) },
      { slug: "fleetcommand", events: MAC_LEDGER },
    ]);
    const ids = (l: { id: string }[]) => l.map((e) => e.id);
    expect(ids(onPC)).toEqual(ids(onMac));
    // Both hold the owner's line, the Mac agent's question and approval, and the First Mate's old message.
    for (const id of ["pc-own", "mac-q", "mac-ap", "pc-old"])
      expect(ids(onPC)).toContain(id);
    // The window: every message whole, the other records from each copy's last 300 (402 records: the PC's first 101
    // reports drop on the PC too, so the two lists agree).
    expect(ids(onPC)).not.toContain("pc-r100");
    expect(ids(onPC)).toContain("pc-r101");
    // Time order across the two ledgers: the Mac's question (12:50) before the owner's line (13:00).
    expect(ids(onPC).indexOf("mac-q")).toBeLessThan(
      ids(onPC).indexOf("pc-own"),
    );
    // Each line says which copy holds it, in that machine's own names.
    expect(onPC.find((e: { id: string }) => e.id === "mac-q").src).toBe(
      `${MAC}:fleetcommand`,
    );
    expect(onMac.find((e: { id: string }) => e.id === "mac-q").src).toBe(
      "fleetcommand",
    );
  });

  test("a record both copies hold (a pulled ledger) is listed once", async () => {
    const { mergeConversation } = await load("onechat.js");
    const shared = msg(
      "both",
      5,
      "first-mate",
      "ty",
      "Same record on both machines",
    );
    const out = mergeConversation([
      { slug: "a", events: [shared] },
      { slug: "b", events: [shared, msg("b1", 6, "x", "ty", "only b")] },
    ]);
    expect(out.map((e: { id: string }) => e.id)).toEqual(["both", "b1"]);
    expect(out[0].src).toBe("a");
  });

  test("a line goes where it is read: the plan home, or the copy holding what it answers", async () => {
    const { mergeConversation, routeSlug } = await load("onechat.js");
    const onMac = mergeConversation([
      { slug: `${PC}:fleetcommand`, events: snapshotOf(PC_LEDGER) },
      { slug: "fleetcommand", events: MAC_LEDGER },
    ]);
    const home = `${PC}:fleetcommand`;
    // A team line and a line to the First Mate go to the plan home, where the First Mate and its watcher read.
    expect(routeSlug(onMac, "all", home)).toBe(home);
    expect(routeSlug(onMac, "first-mate", home)).toBe(home);
    // An answer to the Mac agent's question goes to the Mac's ledger, which that agent reads.
    expect(routeSlug(onMac, "cmd-T91", home, "mac-q")).toBe("fleetcommand");
    // A line to that agent with no thread: where it last spoke.
    expect(routeSlug(onMac, "cmd-T91", home)).toBe("fleetcommand");
    // An agent never heard from: the plan home.
    expect(routeSlug(onMac, "cmd-T999", home)).toBe(home);
  });

  test("the Mailbox lists the same items under the same ids on both machines", async () => {
    const { mergeConversation } = await load("onechat.js");
    const { conversationItems, mailboxProjectLabel } = await load("mailbox.js");
    const key = `remote:${REMOTE}`;
    const onPC = mergeConversation([
      { slug: "fleetcommand", events: PC_LEDGER },
      { slug: `${MAC}:fleetcommand`, events: snapshotOf(MAC_LEDGER) },
    ]);
    const onMac = mergeConversation([
      { slug: `${PC}:fleetcommand`, events: snapshotOf(PC_LEDGER) },
      { slug: "fleetcommand", events: MAC_LEDGER },
    ]);
    const projOf = (list: { slug: string }[]) =>
      new Map(list.map((x) => [x.slug, x]));
    const pcItems = conversationItems(onPC, {
      key,
      many: true,
      fallback: PC_SDS[0],
      projOf: projOf(PC_SDS),
    });
    const macItems = conversationItems(onMac, {
      key,
      many: true,
      fallback: MAC_SDS[0],
      projOf: projOf(MAC_SDS),
    });
    const view = (l: { id: string; kind: string; text: string }[]) =>
      l.map((it) => [it.id, it.kind, it.text]);
    expect(view(pcItems)).toEqual(view(macItems));
    expect(pcItems.map((it: { id: string }) => it.id)).toEqual([
      `${key}:pc-old`,
      `${key}:mac-q`,
      `${key}:mac-ap`,
    ]);
    // Approving or answering the Mac agent's request is written in the Mac's copy, named as each machine names it.
    const apPC = pcItems.find((it: { kind: string }) => it.kind === "approval");
    const apMac = macItems.find(
      (it: { kind: string }) => it.kind === "approval",
    );
    expect(apPC.slug).toBe(`${MAC}:fleetcommand`);
    expect(apMac.slug).toBe("fleetcommand");
    // The id the item had before (by this machine's slug) is kept, so a done mark made then still holds.
    expect(apPC.legacy).toBe(`${MAC}:fleetcommand:mac-ap`);
    // Named once, the same on both: no machine suffix for a project several machines hold.
    expect(mailboxProjectLabel(apPC.proj, apPC.slug)).toBe("FleetCommand");
    expect(mailboxProjectLabel(apMac.proj, apMac.slug)).toBe("FleetCommand");
  });

  test("the chat and the Mailbox read the merged conversation and send through the route", async () => {
    const { readFileSync } = await import("node:fs");
    const chat = readFileSync(joinPath(p, modDir, "chat.js"), "utf8");
    expect(chat).toContain("await loadConversation(slug,");
    expect(chat).toContain("const r = await say(dest, to, text, task,");
    expect(chat).toContain("const at = e.src ?? this.project?.slug;");
    expect(chat).toContain('{ p: at, as: "ty" }');
    const mailbox = readFileSync(joinPath(p, modDir, "mailbox.js"), "utf8");
    expect(mailbox).toContain("await loadConversation(proj0.slug)");
    // The done and snoozed marks: the plan home's file, read and written over `--fleet <home>`.
    expect(mailbox).toContain(
      'fleetctlFor(home, ["mailbox", "marks"], { json: true }',
    );
    expect(mailbox).toContain(
      'fleetctlFor(home, ["mailbox", "mark", ...ids.map(String), flag',
    );
    const lib = readFileSync(joinPath(p, modDir, "lib.js"), "utf8");
    expect(lib).toContain('["mailbox", "marks"], // the Mailbox');
  });
});
