// Child program of test/p30-t11-card-blocks.test.ts (task P30.SS2.SH1.T11): the board of a project's Plan tab, whose cards stand in
// blocks of four, each a view of its own, in the stand-in window of p30-t11-blocks-host.ts. Prints as JSON what came of it.
import { hostShared, idOf, opsOf, walk } from "../src/screen-check-host.ts";
import {
  frame,
  items,
  look,
  now,
  page,
  press,
  redraw,
  run,
  shown,
  slug,
  v,
  ws,
} from "./p30-t11-blocks-host.ts";

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
type Mod = any;
const CARD = "mp-plan-card-";
const isCard = (e: Mod) => idOf(e).startsWith(CARD);
const cards = (): [Mod, Mod][] => shown().filter(([e]) => isCard(e));
const idsOn = () => cards().map(([e]) => idOf(e).slice(CARD.length));
const said = (els: Mod[]) =>
  new Map(els.map((e) => [idOf(e), JSON.stringify(look(e))]));
// The same page where a view can hold no other: the cards are drawn in the page.
const { new: _none, ...flat } = page.cx;
const fresh = () => said((walk(ws.render(flat)) as Mod[]).filter(isCard));
/** The cards on show that are not as the page draws them afresh. */
const oddOnes = () => {
  const blocks = said(cards().map(([e]) => e));
  return [...fresh()].filter(([i, x]) => blocks.get(i) !== x).map(([i]) => i);
};
const put = (x: Mod) => v.set("tasks", `mac.sample-shop.${x.id}`, { ...x });
const byId = (id: string) => items.find((x) => x.id === id) as Mod;
/** A change comes in: the page is drawn until `there()`, then to its end. */
const come = async (there: () => boolean) => {
  now.drawn = [];
  const before = now.drawn;
  for (let n = 0; n < 40 && !there(); n++) {
    if (n % 10 === 0) ws.reload(page.cx);
    frame();
    await new Promise((r) => setTimeout(r, 25));
  }
  const all = [...before, ...(await run())];
  return [...new Set(all.filter((x) => x.startsWith("cards")))];
};
const says = (word: string) => () =>
  cards().some(([e]) => JSON.stringify(look(e)).includes(word));

hostShared.set("mp.project", slug);
hostShared.set("mp.view", { kind: "project", slug, tab: "plan" });
now.top = 900;
const first = (await run()).filter((x) => x.startsWith("cards"));
const start = { cards: cards().length, odd: oddOnes() };
await redraw();
const still = await redraw();

// One card's title changes: its block alone is drawn.
const some = idsOn();
const one = byId(some[1] as string);
one.title = "A new title";
put(one);
const changed = await come(says("A new title"));

// A card is handed over: the form opens in it, and stays in its picture while the card beside it changes.
const pictureOf = (id: string) =>
  cards().find(([e]) => idOf(e) === CARD + id)?.[1];
const at = shown()
  .map(([e]) => idOf(e))
  .find((x) => x.startsWith("mp-plan-delegate-")) as string;
const task = at.replace("mp-plan-delegate-", "");
const formOf = () =>
  shown().filter(([e]) => idOf(e).startsWith(`mp-plan-dc-${task}-`)).length;
/** The ids of the cards in the same block as \`task\`. */
const beside = (id: string) => {
  const p = pictureOf(id);
  return cards()
    .filter(([, o]) => o === p)
    .map(([e]) => idOf(e).slice(CARD.length))
    .filter((x) => x !== id);
};
press(at);
await run();
const form = formOf();
let was = pictureOf(task);
const next = byId(beside(task)[0] as string);
next.title = "Beside the form";
put(next);
await come(says("Beside the form"));
const formKept = { form: formOf(), same: pictureOf(task) === was };
const pick = shown()
  .map(([e]) => idOf(e))
  .find((x) => x.startsWith(`mp-plan-dc-${task}-`)) as string;
const before = JSON.stringify(
  look(cards().find(([e]) => idOf(e) === CARD + task)?.[0]),
);
press(pick);
await run();
const picked =
  JSON.stringify(look(cards().find(([e]) => idOf(e) === CARD + task)?.[0])) !==
  before;
press(`mp-plan-dno-${task}`);
await run();
const formGone = formOf();

// The pointer on a block: its picture is not changed for the other one.
const place = shown().find(
  ([e]) => idOf(e) === `fv-part-${pictureOf(task)?.view.c.p.name}`,
)?.[0];
const hover = (on: boolean) =>
  (opsOf(place).find(([n]) => n === "on_hover") as Mod)[1][0](on);
hover(true);
was = pictureOf(task);
next.title = "Under the pointer";
put(next);
await come(says("Under the pointer"));
const hoverKept = pictureOf(task) === was;
hover(false);
was = pictureOf(task);
next.title = "Pointer gone";
put(next);
await come(says("Pointer gone"));
const swapped = pictureOf(task) !== was;

// Rounds of changes to what the cards show: words, state (the card goes to another column), priority, agent, what it waits for.
let dice = 11;
const roll = (n: number) => {
  dice = (dice * 48271) % 2147483647;
  return dice % n;
};
const STATUS = ["todo", "doing", "review", "blocked", "done", "backlog"];
const odd: string[] = [];
let moved = 0;
let last = "";
for (let round = 0; round < 6; round++) {
  const seen = idsOn();
  for (let k = 0; k < 6; k++) {
    const x = byId(seen[roll(seen.length)] as string);
    const kinds = [
      { status: STATUS[roll(6)] },
      { title: `Said in round ${round}, ${k}` },
      { priority: ["low", "normal", "high", "urgent"][roll(4)] },
      { assignee: `Agent ${round}${k}` },
      { after: [seen[roll(seen.length)]] },
      { comments: roll(9) },
    ];
    Object.assign(x, kinds[(round + k) % 6]);
    put(x);
  }
  ws.reload(page.cx);
  for (let n = 0; n < 12; n++) {
    page.dirty = true;
    frame();
    await new Promise((r) => setTimeout(r, 25));
  }
  await run();
  odd.push(...oddOnes().map((i) => `${round} ${i}`));
  const all = JSON.stringify([...fresh()]);
  if (all !== last) moved++;
  last = all;
  await redraw();
}

// Every card says how high it is once it is laid out: the page is drawn for that once, and each place has the room of its cards.
const sized = async (h: number) => {
  for (const [e, o] of cards())
    (opsOf(e).find(([n]) => n === "on_size_change") as Mod)[1][0](
      { height: h },
      o.cx,
    );
  return (await run()).length;
};
const zoomless = await sized(150);
const again = await sized(150);
const rooms = [
  ...new Set(
    cards().map(([, o]) =>
      [o.view.c.p.room, cards().filter(([, q]) => q === o).length].join(
        " for ",
      ),
    ),
  ),
];

// The keyboard: its card alone is shaded, and the page has told it of every card, in the order of a page without blocks.
const cardKeys = () => now.keys.filter((k) => k.includes(":card:"));
const known = cardKeys();
fresh();
const knownPage = cardKeys();
const to = idsOn()[2] as string;
ws.navSelSet(`plan:card:${to}`);
await redraw();
const shaded = cards()
  .filter(([e]) => opsOf(e).filter(([n]) => n === "bg").length > 1)
  .map(([e]) => idOf(e) === CARD + to);

// A press on a card opens its panel; Comments opens it there.
press(CARD + to);
await run();
const opened = {
  panel: Boolean(ws.side),
  odd: oddOnes().length,
};

await new Promise<void>((done) =>
  process.stdout.write(
    JSON.stringify({
      first,
      start,
      still,
      changed,
      form,
      formKept,
      picked,
      formGone,
      hoverKept,
      swapped,
      odd,
      moved,
      zoomless,
      again,
      rooms,
      known,
      knownPage,
      shaded,
      opened,
    }),
    () => done(),
  ),
);
process.exit(0);
