// The made-up fleet of the manuals (task P24.SS3.SH1.T6): four projects on two machines, with their plans, agents,
// decisions, messages, bugs, Assimilations, failures and session logs. Every name, figure and address here is invented;
// scripts/manual-pictures.ts writes it into a throwaway fleet home and takes the manuals' pictures from it.
// Times are counted back from the moment of the run, so "today" and "this week" always have something in them.

import type { AssimilationRecord } from "../src/assimilation.ts";
import type { BugRecord } from "../src/bugs.ts";
import type { Plan, PlanItem, Priority, Status } from "../src/plan-store.ts";

export const MAC = "my-mac";
export const PC = "pc-desk";
export type Side = "mac" | "pc";

export interface SampleAgent {
  class: string;
  model: string;
  /** What its terminal reports: working, or waiting on the owner. */
  state: "working" | "blocked";
  /** The lines its terminal shows. */
  screen: string[];
  /** A Fighter it started. */
  fighter?: { name: string; model: string };
}
interface TaskSpec {
  title: string;
  status: Status;
  desc?: string;
  priority?: Priority;
  /** Hours ago it was finished (done) or started. */
  ago?: number;
  after?: string[];
  targets?: [string, Status][];
  agent?: SampleAgent;
  ask?: { q: string; why: string; options: [string, string][] };
  report?: string;
  pr?: number;
  kind?: "rea";
  extra?: Partial<PlanItem>;
}
interface ShipSpec {
  title: string;
  tasks: TaskSpec[];
}
interface StationSpec {
  title: string;
  desc: string;
  ships: ShipSpec[];
}
interface PlanetSpec {
  title: string;
  desc: string;
  stations: StationSpec[];
}
export interface ProjectSpec {
  name: string;
  about: string;
  side: Side;
  planets: PlanetSpec[];
  files: Record<string, string>;
}

const done = (title: string, ago: number, report?: string): TaskSpec => ({
  title,
  status: "done",
  ago,
  ...(report ? { report } : {}),
});
const later = (title: string, priority: Priority = "normal"): TaskSpec => ({
  title,
  status: "backlog",
  priority,
});

const screen = (task: string, lines: string[]): string[] => [
  `> ${task}`,
  "",
  ...lines,
];

export const PROJECTS: ProjectSpec[] = [
  {
    name: "HarborShop",
    about: "An online shop for a small harbour store.",
    side: "mac",
    files: {
      "README.md":
        "# HarborShop\n\nAn online shop for a small harbour store.\n\n## Run it\n\n    bun install\n    bun run dev\n\n## Check it\n\n    bun run check\n",
      "src/cart.ts":
        "// The cart: what the customer has chosen, and what it costs.\nexport interface Line {\n  sku: string;\n  name: string;\n  price: number;\n  count: number;\n}\n\nexport function total(lines: Line[]): number {\n  return lines.reduce((sum, l) => sum + l.price * l.count, 0);\n}\n\nexport function add(lines: Line[], line: Line): Line[] {\n  const have = lines.find((l) => l.sku === line.sku);\n  if (!have) return [...lines, line];\n  return lines.map((l) =>\n    l.sku === line.sku ? { ...l, count: l.count + line.count } : l,\n  );\n}\n",
      "src/order.ts":
        "import { type Line, total } from './cart.ts';\n\nexport interface Order {\n  id: string;\n  email: string;\n  lines: Line[];\n  total: number;\n}\n\nexport function place(id: string, email: string, lines: Line[]): Order {\n  if (!email.trim()) throw new Error('an order needs an email');\n  return { id, email, lines, total: total(lines) };\n}\n",
      "test/cart.test.ts":
        "import { expect, test } from 'bun:test';\nimport { add, total } from '../src/cart.ts';\n\ntest('the same item twice is one line', () => {\n  const mug = { sku: 'mug', name: 'Mug', price: 9, count: 1 };\n  expect(total(add([mug], mug))).toBe(18);\n});\n",
    },
    planets: [
      {
        title: "Customers can order online",
        desc: "A customer finds an item, pays for it and follows the parcel, without a phone call.",
        stations: [
          {
            title: "Checkout",
            desc: "The cart, the payment page and the receipt.",
            ships: [
              {
                title: "Pay in one page",
                tasks: [
                  done(
                    "Show the cart total on the payment page",
                    52,
                    "The total updates as items change; 6 tests, the check passes.",
                  ),
                  done(
                    "Refuse an order without an email",
                    29,
                    "The form asks for the email and the server refuses without it.",
                  ),
                  {
                    title: "Send a receipt after payment",
                    status: "doing",
                    priority: "high",
                    ago: 1.4,
                    desc: "After a payment, the customer gets one email with the items, the total and the order number.",
                    targets: [
                      ["Write the receipt template", "done"],
                      ["Send it once per order", "doing"],
                      ["Test a failed send", "todo"],
                    ],
                    report: "The template is ready; sending is next.",
                    agent: {
                      class: "claude-code",
                      model: "opus",
                      state: "working",
                      screen: screen("Send a receipt after payment", [
                        "* Reading src/order.ts and test/order.test.ts",
                        "* The order is saved before the email goes out, so a failed send",
                        "  cannot lose the order.",
                        "",
                        "  Update(src/receipt.ts)",
                        "    + export async function sendReceipt(order: Order) {",
                        "    +   if (await sent(order.id)) return;",
                        "    +   await mail.send(render(order));",
                        "    + }",
                        "",
                        "  Bash(bun test test/receipt.test.ts)",
                        "     4 pass",
                        "     0 fail",
                        "",
                        "* One receipt per order holds. Now the failed send.",
                      ]),
                      fighter: { name: "ftr-test-runner", model: "haiku" },
                    },
                  },
                  {
                    title: "Accept gift cards",
                    status: "doing",
                    priority: "normal",
                    ago: 0.7,
                    desc: "A gift card code takes its amount off the total.",
                    targets: [
                      ["Check a code", "doing"],
                      ["Take the amount off the total", "todo"],
                    ],
                    report: "Checking codes against the card table.",
                    agent: {
                      class: "codex",
                      model: "gpt-5",
                      state: "working",
                      screen: screen("Accept gift cards", [
                        "Explored src/cart.ts, src/order.ts",
                        "",
                        "Edited src/giftcard.ts (+34 -0)",
                        "  a card is spent in the same step that places the order",
                        "",
                        "Ran bun test test/giftcard.test.ts",
                        "  5 pass, 0 fail",
                        "",
                        "Next: show the card's amount under the total.",
                      ]),
                    },
                  },
                ],
              },
              {
                title: "Follow the parcel",
                tasks: [
                  {
                    title: "Show the delivery date on the order page",
                    status: "review",
                    priority: "high",
                    ago: 3,
                    pr: 14,
                    report:
                      "The courier's date shows on the order page, with a plain line when there is none.",
                  },
                  later("Email the customer when the parcel leaves"),
                ],
              },
            ],
          },
          {
            title: "Catalogue",
            desc: "The items, their photos and the search.",
            ships: [
              {
                title: "Find an item",
                tasks: [
                  done(
                    "Search by name and colour",
                    76,
                    "Search finds items by name and colour; 9 tests.",
                  ),
                  done(
                    "Load photos only when they are seen",
                    7,
                    "The list page loads in half the time.",
                  ),
                  {
                    title: "Filter by price",
                    status: "doing",
                    ago: 0.4,
                    desc: "Two fields, from and to, narrow the list as the customer types.",
                    report: "The filter works; the empty list needs a line.",
                    targets: [
                      ["Add the two fields", "done"],
                      ["Say so when nothing matches", "doing"],
                    ],
                    agent: {
                      class: "claude-code",
                      model: "sonnet",
                      state: "working",
                      screen: screen("Filter by price", [
                        "* The list already filters by colour, so price joins the same filter.",
                        "",
                        "  Update(src/filter.ts)",
                        "    + const inRange = (i: Item) => i.price >= from && i.price <= to;",
                        "",
                        "  Bash(bun test test/filter.test.ts)",
                        "     7 pass",
                        "     0 fail",
                        "",
                        "* Writing the line for an empty list.",
                      ]),
                    },
                  },
                  later("Suggest items bought together", "low"),
                ],
              },
            ],
          },
        ],
      },
      {
        title: "The shop runs itself at night",
        desc: "Stock, backups and the daily summary need nobody at the desk.",
        stations: [
          {
            title: "Night jobs",
            desc: "What runs while the store is closed.",
            ships: [
              {
                title: "Stock and backups",
                tasks: [
                  done(
                    "Back up the orders every night",
                    100,
                    "A copy is made at two in the morning and read back.",
                  ),
                  later("Warn when an item is nearly sold out", "high"),
                  later("Send a summary of the day's orders"),
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    name: "TrailNotes",
    about: "A notes app for walkers, with drafts that save themselves.",
    side: "mac",
    files: {
      "README.md":
        "# TrailNotes\n\nNotes for walkers: write on the way, read at home.\n",
      "src/draft.ts": "export const SAVE_AFTER_MS = 2000;\n",
    },
    planets: [
      {
        title: "Notes that never get lost",
        desc: "What a walker writes is there after a crash, a flat battery or a day without signal.",
        stations: [
          {
            title: "Editor",
            desc: "Writing and saving a note.",
            ships: [
              {
                title: "Write on the way",
                tasks: [
                  done(
                    "Keep a note open when the phone locks",
                    33,
                    "The note comes back where it was.",
                  ),
                  {
                    title: "Undo after closing a note",
                    status: "doing",
                    ago: 2.1,
                    priority: "normal",
                    report: "Undo steps are kept with the note.",
                    targets: [["Keep the last fifty steps", "doing"]],
                    agent: {
                      class: "claude-code",
                      model: "sonnet",
                      state: "working",
                      screen: screen("Undo after closing a note", [
                        "* Undo lives in memory today, so closing the note drops it.",
                        "",
                        "  Update(src/history.ts)",
                        "    + save(note.id, steps.slice(-50));",
                        "",
                        "  Bash(bun test)",
                        "     31 pass",
                        "     0 fail",
                      ]),
                    },
                  },
                  {
                    title: "Pin a note to a place on the map",
                    status: "review",
                    ago: 5,
                    pr: 8,
                    report:
                      "A note can be pinned to a place and found from the map.",
                  },
                  {
                    title: "Share a note as a link",
                    status: "backlog",
                    ask: {
                      q: "Who may open a shared note: anyone with the link, or only people the walker names?",
                      why: "A note can say where somebody is, so a named list is the safer start.",
                      options: [
                        [
                          "Only people the walker names",
                          "Nobody else can read where the walker is.",
                        ],
                        [
                          "Anyone with the link",
                          "Quicker to share, but a link can be passed on.",
                        ],
                      ],
                    },
                  },
                  later("Read a note aloud", "low"),
                  {
                    title: "Add photos to a note",
                    status: "backlog",
                    ask: {
                      q: "Should photos be kept at full size, or made smaller to save space?",
                      why: "A smaller photo still fills the screen and uses a tenth of the space.",
                      options: [
                        [
                          "Make them smaller",
                          "A note with ten photos still syncs on a slow connection.",
                        ],
                        [
                          "Keep full size",
                          "Best for printing, but the phone fills up sooner.",
                        ],
                      ],
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    name: "RecipeBox",
    about: "Family recipes with a shopping list.",
    side: "pc",
    files: {
      "README.md": "# RecipeBox\n\nFamily recipes with a shopping list.\n",
      "src/scale.ts":
        "export const scale = (grams: number, people: number) => (grams / 4) * people;\n",
    },
    planets: [
      {
        title: "Cook from one list",
        desc: "Pick the week's recipes and get one shopping list.",
        stations: [
          {
            title: "Shopping list",
            desc: "Amounts from several recipes, added up.",
            ships: [
              {
                title: "Add up the amounts",
                tasks: [
                  done(
                    "Add the same item from two recipes",
                    26,
                    "Flour from two recipes is one line.",
                  ),
                  {
                    title: "Scale a recipe for more people",
                    status: "doing",
                    ago: 1.1,
                    priority: "high",
                    report:
                      "Whole eggs stay whole; writing the rounding tests.",
                    targets: [
                      ["Round to amounts a kitchen can measure", "doing"],
                      ["Keep eggs whole", "done"],
                    ],
                    agent: {
                      class: "claude-code",
                      model: "opus",
                      state: "working",
                      screen: screen("Scale a recipe for more people", [
                        "* Four people is the recipe's own size, so the rest is a ratio.",
                        "",
                        "  Update(src/scale.ts)",
                        "    + if (item.whole) return Math.ceil(amount);",
                        "",
                        "  Bash(bun test test/scale.test.ts)",
                        "     8 pass",
                        "     0 fail",
                      ]),
                    },
                  },
                  later("Convert cups to grams"),
                  later("Sort the list by shop aisle"),
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    name: "ParkMap",
    about: "A map of the town's parks and what is open today.",
    side: "pc",
    files: {
      "README.md":
        "# ParkMap\n\nA map of the town's parks and what is open today.\n",
      "src/open.ts":
        "export const openNow = (from: number, to: number, hour: number) => hour >= from && hour < to;\n",
    },
    planets: [
      {
        title: "Know what is open before you leave",
        desc: "The map shows which parks, pools and courts are open now.",
        stations: [
          {
            title: "Opening hours",
            desc: "Hours from the town's own list.",
            ships: [
              {
                title: "Today on the map",
                tasks: [
                  done(
                    "Read the town's opening hours",
                    45,
                    "Hours are read each morning.",
                  ),
                  done(
                    "Colour the parks that are open now",
                    20,
                    "Open parks are green on the map.",
                  ),
                  {
                    title: "Work without a connection",
                    status: "doing",
                    ago: 0.9,
                    report: "The last map and hours are kept on the phone.",
                    targets: [["Keep the last map", "doing"]],
                    agent: {
                      class: "claude-code",
                      model: "sonnet",
                      state: "working",
                      screen: screen("Work without a connection", [
                        "* The hours change once a day, so yesterday's copy is good enough",
                        "  to start with.",
                        "",
                        "  Bash(bun test test/offline.test.ts)",
                        "     6 pass",
                        "     0 fail",
                      ]),
                    },
                  },
                  later("Show how busy a park is"),
                  {
                    title: "Warn before a park closes",
                    status: "backlog",
                    ask: {
                      q: "How long before closing should the map warn a visitor?",
                      why: "Half an hour is enough to walk out of the largest park.",
                      options: [
                        [
                          "Half an hour",
                          "Enough time to walk out of the largest park.",
                        ],
                        [
                          "A quarter of an hour",
                          "Fewer warnings, but too late in the large parks.",
                        ],
                      ],
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
];

const HOUR = 3_600_000;
const iso = (now: number, hoursAgo: number) =>
  new Date(now - hoursAgo * HOUR).toISOString();

export interface Running {
  project: string;
  side: Side;
  task: string;
  name: string;
  agent: SampleAgent;
}
export interface BuiltProject {
  spec: ProjectSpec;
  plan: Plan;
  ledger: Record<string, unknown>[];
  running: Running[];
  bugs: BugRecord[];
  assimilations: AssimilationRecord[];
}

const statusOf = (kids: Status[]): Status =>
  kids.every((s) => s === "done")
    ? "done"
    : kids.some((s) => s !== "backlog" && s !== "todo")
      ? "doing"
      : "backlog";

/** The bugs of a project, as `fleetctl bug add` would have made them. */
const BUGS: Record<
  string,
  [string, string, string, BugRecord["severity"], Status, number][]
> = {
  HarborShop: [
    [
      "The Pay button does nothing on the second press",
      "Pressing Pay twice leaves the page as it was.",
      "The second press is ignored and the page says the payment is under way.",
      "critical",
      "doing",
      6,
    ],
    [
      "Prices show three decimals",
      "A price of 9.5 shows as 9.500.",
      "It shows 9.50.",
      "normal",
      "backlog",
      28,
    ],
    [
      "The logo is blurred on large screens",
      "The logo looks soft on a wide screen.",
      "It is sharp at every size.",
      "low",
      "done",
      70,
    ],
  ],
  TrailNotes: [
    [
      "A long title hides the Save button",
      "With a title over two lines, Save is off the screen.",
      "The title is cut to two lines.",
      "high",
      "backlog",
      12,
    ],
  ],
};

const species = (
  name: string,
  path: string,
  sector: string,
  task: string,
  now: number,
): AssimilationRecord["species"][number] => ({
  name,
  path,
  sector,
  task,
  state: "live",
  since: iso(now, 30),
  models: ["sonnet"],
});

/** The Assimilations: one in its grilling, one waiting for the owner's Build. `at` is the Planet's number. */
function assimilationOf(
  project: string,
  at: string,
  now: number,
  here: Side,
): { record: AssimilationRecord; planet: PlanetSpec } | null {
  const mac = here === "mac" ? "macos" : MAC;
  const pc = here === "pc" ? "windows" : PC;
  const st = `${at}.SS1`;
  const base = {
    planet: at,
    station: st,
    released: null,
    stopped: null,
    created: iso(now, 31),
    updated: iso(now, 1),
  };
  if (project === "TrailNotes")
    return {
      record: {
        ...base,
        id: "draft-autosave-like-notes",
        title: "Draft autosave like Notes",
        project,
        understand:
          "How each program saves a draft while the owner types, and how it recovers one after a crash.",
        outcome:
          "TrailNotes saves every draft as you type and brings it back after a crash, with no Save button.",
        ships: { scan: `${st}.SH1`, grill: `${st}.SH2`, build: `${st}.SH3` },
        grillTask: `${st}.SH2.T1`,
        species: [
          species(
            "notes-mac",
            "/Applications/Notes.app",
            mac,
            `${st}.SH1.T1`,
            now,
          ),
          species(
            "notepad-pc",
            "C:\\Windows\\System32\\notepad.exe",
            pc,
            `${st}.SH1.T2`,
            now,
          ),
        ],
        grilling: {
          finished: false,
          rounds: [
            {
              n: 1,
              hold: null,
              state: "answered",
              questions: [
                {
                  q: "Save on every key, or after a pause in typing?",
                  options: ["After a 2 s pause", "Every key", "Every 30 s"],
                  recommended: "After a 2 s pause",
                  answer: "After a 2 s pause",
                },
                {
                  q: "Where do drafts live?",
                  options: ["Beside the note", "In one drafts file"],
                  recommended: "Beside the note",
                  answer: "Beside the note",
                },
              ],
            },
            {
              n: 2,
              hold: null,
              state: "open",
              questions: [
                {
                  q: "After a crash, open the draft at once or ask first?",
                  options: ["Open it at once", "Ask first"],
                  recommended: "Open it at once",
                  answer: null,
                },
                {
                  q: "How long is an old draft kept?",
                  options: ["30 days", "7 days", "Until deleted"],
                  recommended: "30 days",
                  answer: null,
                },
              ],
            },
          ],
        },
        tickets: null,
      },
      planet: {
        title: "Assimilation: Draft autosave like Notes",
        desc: "TrailNotes saves every draft as you type and brings it back after a crash.",
        stations: [
          {
            title: "Draft autosave like Notes",
            desc: "",
            ships: [
              {
                title: "Scans",
                tasks: [
                  {
                    ...done(
                      "Scan notes-mac",
                      27,
                      "Notes saves two seconds after the last key.",
                    ),
                    kind: "rea",
                    extra: {
                      program: "/Applications/Notes.app",
                      feature: "draft autosave",
                    },
                  },
                  {
                    ...done(
                      "Scan notepad-pc",
                      25,
                      "Notepad keeps unsaved text in its own folder.",
                    ),
                    kind: "rea",
                    extra: {
                      program: "C:\\Windows\\System32\\notepad.exe",
                      feature: "draft autosave",
                    },
                  },
                ],
              },
              {
                title: "Grilling, spec and tickets",
                tasks: [
                  {
                    title: "Grill, write the spec and the tickets",
                    status: "doing",
                    ago: 20,
                  },
                ],
              },
              { title: "Build", tasks: [] },
            ],
          },
        ],
      },
    };
  if (project === "RecipeBox")
    return {
      record: {
        ...base,
        id: "offline-list-sync",
        title: "Shopping list that syncs offline",
        project,
        understand:
          "How Reminders keeps a list the same on two devices when one was offline.",
        outcome:
          "Two phones can tick items off the same list without a connection.",
        ships: { scan: `${st}.SH1`, grill: `${st}.SH2`, build: `${st}.SH3` },
        grillTask: `${st}.SH2.T1`,
        species: [
          species(
            "reminders-mac",
            "/System/Applications/Reminders.app",
            mac,
            `${st}.SH1.T1`,
            now,
          ),
        ],
        grilling: {
          finished: true,
          rounds: [
            {
              n: 1,
              hold: null,
              state: "answered",
              questions: [
                {
                  q: "Two people tick and rename the same item: which wins?",
                  options: ["The newest change", "Keep both"],
                  recommended: "The newest change",
                  answer: "The newest change",
                },
              ],
            },
          ],
        },
        tickets: [
          { task: `${st}.SH3.T1`, sector: pc },
          { task: `${st}.SH3.T2`, sector: pc },
          { task: `${st}.SH3.T3`, sector: mac },
        ],
      },
      planet: {
        title: "Assimilation: Shopping list that syncs offline",
        desc: "Two phones can tick items off the same list without a connection.",
        stations: [
          {
            title: "Shopping list that syncs offline",
            desc: "",
            ships: [
              {
                title: "Scans",
                tasks: [
                  {
                    ...done(
                      "Scan reminders-mac",
                      40,
                      "Changes wait in a queue and are sent in order.",
                    ),
                    kind: "rea",
                    extra: {
                      program: "/System/Applications/Reminders.app",
                      feature: "offline sync",
                    },
                  },
                ],
              },
              {
                title: "Grilling, spec and tickets",
                tasks: [
                  done(
                    "Grill, write the spec and the tickets",
                    30,
                    "The spec and three tickets are ready.",
                  ),
                ],
              },
              {
                title: "Build",
                tasks: [
                  later("Keep changes in a queue while offline", "high"),
                  later("Send the queue when the connection is back"),
                  later("Let the newest change win"),
                ],
              },
            ],
          },
        ],
      },
    };
  return null;
}

/** One project's plan, ledger and records, for a run on `here`. */
export function buildProject(
  spec: ProjectSpec,
  here: Side,
  now = Date.now(),
): BuiltProject {
  const machineOf = (s: Side) => (s === "mac" ? MAC : PC);
  const items: PlanItem[] = [];
  const ledger: Record<string, unknown>[] = [];
  const running: Running[] = [];
  let ref = 0;
  let rec = 0;
  const say = (
    hoursAgo: number,
    kind: string,
    actor: string,
    data: Record<string, unknown>,
  ) =>
    ledger.push({
      v: 1,
      id: `${spec.name.toLowerCase()}-${String(++rec).padStart(4, "0")}`,
      ts: iso(now, hoursAgo),
      kind,
      actor,
      data,
    });
  const planets = [...spec.planets];
  const assim = assimilationOf(spec.name, `P${planets.length + 1}`, now, here);
  if (assim) planets.push(assim.planet);
  const bugs: BugRecord[] = [];
  const bugSpecs = BUGS[spec.name] ?? [];
  // Numbered through the whole fleet, so no two bugs on the Bugs page share a number.
  const firstBug =
    1 +
    Object.entries(BUGS)
      .slice(0, Object.keys(BUGS).indexOf(spec.name))
      .reduce((n, [, list]) => n + list.length, 0);
  if (bugSpecs.length)
    planets.push({
      title: "Bugs",
      desc: "Every bug reported in this project.",
      stations: [
        {
          title: "Bugs",
          desc: "",
          ships: [
            {
              title: "Bugs",
              tasks: bugSpecs.map(
                ([title, happens, should, severity, status, ago], i) => ({
                  title,
                  status,
                  ago,
                  desc: `What happens: ${happens}\nWhat should happen: ${should}`,
                  priority: (
                    {
                      critical: "urgent",
                      high: "high",
                      normal: "normal",
                      low: "low",
                    } as const
                  )[severity],
                  extra: { notes: undefined, ref: undefined },
                  report: status === "done" ? "Fixed, with a test." : undefined,
                  bug: i,
                }),
              ) as TaskSpec[],
            },
          ],
        },
      ],
    });
  const push = (
    level: PlanItem["level"],
    id: string,
    parent: string | null,
    title: string,
    desc: string,
    status: Status,
  ) => {
    const it = { id, level, parent, title, status, desc } as PlanItem;
    items.push(it);
    return it;
  };
  planets.forEach((p, pi) => {
    const pid = `P${pi + 1}`;
    const planet = push("epic", pid, null, p.title, p.desc, "backlog");
    planet.created = iso(now, 240);
    const stationStates: Status[] = [];
    p.stations.forEach((s, si) => {
      const sid = `${pid}.SS${si + 1}`;
      const station = push("feature", sid, pid, s.title, s.desc, "backlog");
      const shipStates: Status[] = [];
      s.ships.forEach((h, hi) => {
        const hid = `${sid}.SH${hi + 1}`;
        const ship = push("sprint", hid, sid, h.title, "", "backlog");
        h.tasks.forEach((t, ti) => {
          const id = `${hid}.T${ti + 1}`;
          const it = push("task", id, hid, t.title, t.desc ?? "", t.status);
          it.ref = ++ref;
          it.after = t.after ?? [];
          it.priority = t.priority ?? "normal";
          it.created = iso(now, (t.ago ?? 20) + 40);
          it.machine = machineOf(spec.side);
          const ago = t.ago ?? 1;
          if (t.kind) it.kind = t.kind;
          for (const [k, v] of Object.entries(t.extra ?? {}))
            if (v !== undefined)
              (it as unknown as Record<string, unknown>)[k] = v;
          if (t.pr) it.pr = `https://example.com/${spec.name}/pull/${t.pr}`;
          const name = `cmd-${id.toLowerCase()}`;
          // The window finds a running agent by its terminal's name.
          const actor = t.agent ? name : `cmd-${id}`;
          if (
            t.status === "doing" ||
            t.status === "review" ||
            t.status === "done"
          ) {
            const model = t.agent?.model ?? "sonnet";
            const start = t.status === "done" ? ago + 1.5 : ago;
            it.started = iso(now, start);
            // An agent's page finds its task by the name the task is given to.
            if (t.agent) it.assignee = name;
            it.detail = {
              agent: name,
              models: [model],
              branch: `fleet/cmd/${id}`,
            };
            it.detail_sources = {
              agent: "recorded",
              models: "recorded",
              branch: "recorded",
            };
            if (t.agent || t.status !== "doing")
              say(start, "ship.dispatch", "first-mate", {
                task: id,
                ship: hid,
                spacedock: spec.name,
                class: t.agent?.class ?? "claude-code",
                kind: "build",
                name,
                berth: `.fleet/spacedock/cmd-${id}`,
                branch: `fleet/cmd/${id}`,
                model,
                machine: machineOf(spec.side),
              });
            if (t.report)
              say(
                t.status === "done" ? ago + 0.2 : t.agent ? 0.02 : ago * 0.4,
                "ship.report",
                actor,
                {
                  task: id,
                  state: t.status === "doing" ? "working" : "done",
                  line: t.report,
                },
              );
          }
          if (t.status === "done") {
            it.completed = iso(now, ago);
            it.accepted = {
              by: "fleet-admiral",
              words: "Accepted.",
              at: iso(now, ago),
            } as unknown as PlanItem["accepted"];
            say(ago, "ship.merge", "fleetctl", {
              ship: hid,
              task: id,
              branch: "main",
              from: "4e1a9c2",
              to: "b73d05f",
              policy: "merge-commit",
              accepted_by: "fleet-admiral",
            });
          }
          if (t.agent) {
            running.push({
              project: spec.name,
              side: spec.side,
              task: id,
              name,
              agent: t.agent,
            });
            if (t.agent.fighter)
              say(ago * 0.5, "fighter.launch", actor, {
                target: `${id}.TG1`,
                task: id,
                ship: hid,
                class: t.agent.class,
                rank: "Lieutenant",
                parent: name,
                name: t.agent.fighter.name,
                template: "test-runner",
                model: t.agent.fighter.model,
                berth: `.fleet/spacedock/cmd-${id}`,
              });
          }
          (t.targets ?? []).forEach(([title, st], gi) => {
            push("item", `${id}.TG${gi + 1}`, id, title, "", st);
          });
          const bug = (t as { bug?: number }).bug;
          if (bug !== undefined) {
            const b = bugSpecs[bug];
            if (b)
              bugs.push({
                id: `B${firstBug + bug}`,
                project: spec.name,
                title: b[0],
                happens: b[1],
                should: b[2],
                steps: "",
                severity: b[3],
                screenshot: "",
                task: id,
                ship: hid,
                created: iso(now, b[5]),
                order: now - b[5] * HOUR,
              });
          }
          if (t.ask) {
            const did = `${id}.D1`;
            const d = push(
              "task",
              did,
              hid,
              `Decision: ${t.ask.q}`,
              "",
              "blocked",
            );
            d.ref = ++ref;
            d.after = [];
            d.priority = "high";
            d.created = iso(now, 2 + ref / 10);
            d.hold = {
              origin: id,
              prompt: t.ask.q,
              options: t.ask.options.map(([text, reason], i) => ({
                text,
                recommended: i === 0,
                reason,
              })),
              reasons: t.ask.why,
              state: "open",
            };
            it.after = [did];
          }
        });
        ship.status = h.tasks.length
          ? statusOf(h.tasks.map((t) => t.status))
          : "backlog";
        shipStates.push(ship.status);
      });
      station.status = statusOf(shipStates);
      stationStates.push(station.status);
    });
    planet.status = statusOf(stationStates);
  });

  if (spec.name === "HarborShop") {
    const talk: [number, string, string, string][] = [
      [3.2, "admiral", "first-mate", "What is left before customers can pay?"],
      [
        3.1,
        "first-mate",
        "admiral",
        "Two tasks: the receipt and gift cards. Both have an agent on them now. The delivery date is ready for your review.",
      ],
      [1.5, "admiral", "first-mate", "Good. Put the receipt first."],
      [
        1.4,
        "first-mate",
        "admiral",
        "Done. The receipt is marked high and its agent has started.",
      ],
      [
        0.6,
        "first-mate",
        "admiral",
        "Three questions wait for you on the Decisions page: two about shared notes and photos in TrailNotes, and one about closing time in ParkMap.",
      ],
      [
        0.2,
        "first-mate",
        "admiral",
        "The receipt template is ready. Sending it once per order is being tested now.",
      ],
    ];
    for (const [ago, from, to, text] of talk)
      say(ago, "message.say", from, { from, to, text, thread: "first-mate" });
    // A question, not an approval: an approval would be one more decision in this plan.
    say(0.5, "message.say", "cmd-p1.ss1.sh1.t3", {
      from: "cmd-p1.ss1.sh1.t3",
      to: "admiral",
      text: "May I send one test receipt to the shop's own mailbox?",
      task: "P1.SS1.SH1.T3",
    });
    // To the First Mate: the Ship's Log says "waiting on you" of every line to the owner that has no answer yet.
    say(0.3, "message.say", "cmd-p1.ss1.sh1.t4", {
      from: "cmd-p1.ss1.sh1.t4",
      to: "first-mate",
      text: "Gift cards can be used in part. The rest stays on the card for the next order.",
      task: "P1.SS1.SH1.T4",
    });
  }
  ledger.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  return {
    spec,
    plan: {
      title: `${spec.name} plan`,
      project: spec.name,
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items,
    } as unknown as Plan,
    ledger,
    running,
    bugs,
    assimilations: assim ? [assim.record] : [],
  };
}

export const FIRST_MATE_SCREEN = [
  "> Good morning. Where are we?",
  "",
  "* Six agents are working on four projects.",
  "",
  "  HarborShop   the receipt, gift cards and the price filter",
  "  TrailNotes   undo after closing a note",
  "  RecipeBox    scaling a recipe",
  "  ParkMap      working without a connection",
  "",
  "* Two tasks are ready for your review: the delivery date in",
  "  HarborShop and pinned notes in TrailNotes.",
  "",
  "* Three questions wait on the Decisions page. None of them",
  "  stops an agent today.",
  "",
];

/** What each Scan found, by the program it read. */
export const FINDINGS: Record<string, string[]> = {
  "notes-mac": [
    "The text is saved two seconds after the last key.",
    "The draft lies beside the note, under the same name.",
    "After a crash the program opens the draft and says so in one line.",
  ],
  "notepad-pc": [
    "Unsaved text is kept in a folder of the program's own.",
    "It is written when the window loses the focus and when it closes.",
    "After a restart every tab comes back, with no question asked.",
  ],
  "reminders-mac": [
    "Changes made offline wait in a queue, in the order they were made.",
    "The queue is sent when the connection is back, oldest change first.",
    "When two devices change the same item, the newest change wins.",
  ],
};

/** Two terminals of a first setup on the made-up PC, as fleetctl prints them there. */
const PS = "\x1b[90mPS C:\\fleet-demo>\x1b[0m ";
const typed = (line: string) => `${PS}\x1b[33m${line}\x1b[0m`;
const THEMES = [
  "fleet-view-nightdrive",
  "hyper-view-dark",
  "hyper-view-light",
  "lcars-colours",
];
const PROGRAM = "C:\\fleet-demo\\bin\\fleetctl.exe";
export const SETUP_SCREENS: Record<string, string[]> = {
  install: [
    typed("fleetctl install ui"),
    "layout fleet-view-lcars: installed",
    "layout fleet-view: installed",
    "mod fleet-view: installed",
    ...THEMES.map((t) => `theme ${t}: installed`),
    "keys: added 34 binding(s)",
    `fleetctl: the screens run ${PROGRAM}`,
    "check passed: C:\\fleet-demo\\.config\\herdr-app\\mods\\fleet-view",
    "REA: 6.5.0 is installed, as pinned",
    "REA program Ghidra: not installed (winget has no Ghidra package; get it from https://ghidra-sre.org and put ghidraRun on PATH)",
    "omlx provider: omlx answers on my-mac",
    typed("herdr-app check $env:HERDR_APP_HOME\\mods\\fleet-view"),
    "check passed: C:\\fleet-demo\\.config\\herdr-app\\mods\\fleet-view",
    PS,
  ],
  upgrade: [
    typed(".\\new-build\\fleetctl.exe upgrade"),
    `fleetctl: ${PROGRAM} is already this build`,
    "fleetctl: added C:\\fleet-demo\\bin to your Windows user path; new PowerShell windows will find fleetctl",
    "layout fleet-view-lcars: up to date",
    "layout fleet-view: up to date",
    "mod fleet-view: up to date",
    ...THEMES.map((t) => `theme ${t}: up to date`),
    "keys: no changes",
    `fleetctl: the screens run ${PROGRAM}`,
    "REA: 6.5.0 is installed, as pinned",
    "omlx provider: an omlx provider is already set up",
    PS,
  ],
};

export const CLIPS = (now = Date.now()) => ({
  items: [
    {
      id: "c1",
      kind: "prompt",
      title: "Ask for a plain summary",
      text: "Say what changed, what you checked and what is left, in five lines.",
      pinned: true,
      updated: iso(now, 5),
    },
    {
      id: "c2",
      kind: "command",
      title: "Run the check",
      text: "bun run check",
      pinned: false,
      updated: iso(now, 28),
    },
    {
      id: "c3",
      kind: "note",
      title: "Shop opening hours",
      text: "Monday to Saturday, nine to five. Closed on Sunday.",
      pinned: false,
      updated: iso(now, 50),
    },
    {
      id: "c4",
      kind: "link",
      title: "Style guide",
      text: "https://example.com/style",
      pinned: false,
      updated: iso(now, 75),
    },
  ],
});

/** The secrets of the machine that holds these projects, by name only: no value exists anywhere. */
export const SECRETS = (here: string[], now = Date.now()) =>
  (
    [
      ["SHOP_MAIL_KEY", "api-key", ["HarborShop"]],
      ["COURIER_TOKEN", "token", ["HarborShop"]],
      ["MAP_TILES_KEY", "api-key", ["ParkMap", "TrailNotes"]],
      ["OPENING_HOURS_KEY", "api-key", ["ParkMap"]],
      ["LIST_SYNC_TOKEN", "token", ["RecipeBox"]],
    ] as [string, string, string[]][]
  )
    .map(([name, kind, docks]): [string, string, string[]] => [
      name,
      kind,
      docks.filter((d) => here.includes(d)),
    ])
    .filter(([, , docks]) => docks.length)
    .map(([name, kind, docks], i) => ({
      name,
      kind,
      owned_by: "fleet",
      shared_with: [],
      shared_spacedocks: docks,
      created_at: iso(now, 200 + i * 30),
    }));

export const FAILURES = (now = Date.now()): string => {
  const day = (h: number) => iso(now, h).slice(0, 10);
  return `# Failure log

Estimated dollars wasted: $14.95

# Part 1. Failures by project

## ${day(20)} HarborShop: a receipt was sent twice

- What happened: a retry sent the same receipt again.
- Est. cost: $4.20 (one agent run redone)

## ${day(70)} TrailNotes: the wrong branch was tested

- What happened: the tests ran on main, not on the task's branch.
- Est. cost: $2.75 (one agent run redone)

## ${day(130)} ParkMap: the opening hours were a day old

- What happened: the morning read had stopped and nobody was told.
- Est. cost: $6.10 (two hours of agent work)

## ${day(200)} RecipeBox: amounts were rounded twice

- What happened: a scaled recipe was rounded, then rounded again in the list.
- Est. cost: $1.90 (one agent run redone)
`;
};

/** One session log per agent and day of the last month: Claude Code's own format, sample figures. */
export function sessionLogs(
  folder: (project: string) => string,
  now = Date.now(),
): { project: string; file: string; text: string }[] {
  const model: Record<string, string> = {
    opus: "claude-opus-4-1",
    sonnet: "claude-sonnet-4-5",
    haiku: "claude-haiku-4-5",
  };
  const who: [string, string, number][] = [
    ["HarborShop", "opus", 2.4],
    ["HarborShop", "sonnet", 1.8],
    ["HarborShop", "haiku", 0.9],
    ["TrailNotes", "sonnet", 1.6],
    ["RecipeBox", "opus", 1.1],
    ["ParkMap", "sonnet", 1.2],
  ];
  let id = 0;
  return who.map(([project, m, millions], w) => {
    const lines: string[] = [];
    for (let day = 29; day >= 0; day--) {
      const share = Math.round(
        millions * 1e6 * (0.55 + 0.45 * Math.sin(day * 1.7 + w)),
      );
      if (share < 200_000) continue;
      for (const part of [0.4, 0.6])
        lines.push(
          JSON.stringify({
            type: "assistant",
            cwd: folder(project),
            timestamp: iso(now, day * 24 + part * 2),
            message: {
              id: `sample-msg-${++id}`,
              model: model[m],
              usage: {
                input_tokens: Math.round(share * part * 0.01),
                output_tokens: Math.round(share * part * 0.012),
                cache_read_input_tokens: Math.round(share * part * 0.95),
                cache_creation_input_tokens: Math.round(share * part * 0.02),
              },
            },
          }),
        );
    }
    return {
      project,
      file: `sample-${m}.jsonl`,
      text: `${lines.join("\n")}\n`,
    };
  });
}
