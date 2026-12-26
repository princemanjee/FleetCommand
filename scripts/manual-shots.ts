// Which FleetView page each picture shows (task P24.SS3.SH1.T6). scripts/manual-pictures.ts reads this list; the sizes
// are in scripts/manual-sizes.json. `go` holds FleetView's own scripted commands; `app:` runs one of Herdr's.
import { MAC, PC, type Side } from "./manual-fleet.ts";

export interface Shot {
  /** The picture, from the repository's root. */
  file: string;
  side: Side;
  layout: "fleet-view" | "fleet-view-lcars";
  theme: string;
  window: [number, number];
  zoom: number;
  go: string[];
  after?: string[];
  /** Taken in a window of its own, so nothing an earlier picture opened is in it. */
  fresh?: boolean;
  /** Extra seconds before the frame. */
  wait?: number;
  /** The part of the window the picture shows, in the window's own points: width, height, x, y. */
  crop?: [number, number, number, number];
}

/** ffmpeg's crop for a shot. A frame can have two pixels to a point, so the part is given as shares of the frame. */
export function cropFilter(s: Pick<Shot, "crop" | "window">): string {
  if (!s.crop) return "";
  const [w, h, x, y] = s.crop;
  const [W, H] = s.window;
  return `crop=iw*${w}/${W}:ih*${h}/${H}:iw*${x}/${W}:ih*${y}/${H},`;
}

const LIGHT = "hyper-view-light";
export const DARK = "hyper-view-dark";
type More = Partial<
  Pick<Shot, "after" | "fresh" | "wait" | "crop" | "window" | "theme">
>;
const shot =
  (
    side: Side,
    layout: Shot["layout"],
    theme: string,
    window: Shot["window"],
    zoom = 0.9,
  ) =>
  (file: string, go: string[], more: More = {}): Shot => ({
    file: file.startsWith("assets/") ? file : `docs/manuals/${file}`,
    side,
    layout,
    theme,
    window,
    zoom,
    go,
    // The Dashboard's token count holds both machines only after its second read (USAGE_EVERY in manual-pictures.ts).
    ...(go.includes("dashboard") || go.includes("go:machines")
      ? { wait: 20 }
      : {}),
    ...more,
  });
const mac = shot("mac", "fleet-view", LIGHT, [1515, 812]);
const home = shot("mac", "fleet-view", DARK, [1760, 986]);
// A PC has one pixel to a point: twice the size at twice the zoom gives the page's 4096 by 2112 pixels.
const pc = shot("pc", "fleet-view-lcars", DARK, [4096, 2112], 1.8);
const plain = shot("pc", "fleet-view", LIGHT, [1280, 820]);

const shop = "go:project:HarborShop";
// A Task only that project has: the plans page opens its project's plan, the branch open down to it.
const SHOP_TASK = "P1.SS2.SH1.T3";
const RECIPE_TASK = "P2.SS1.SH3.T3";
const agent = "go-agent:local:HarborShop|cmd-p1.ss2.sh1.t3";

export const SHOTS: Shot[] = [
  // The Mac's pictures.
  mac("development/img/mac-agents-in-berths.png", [`${shop}@overview`], {
    crop: [764, 149, 262, 529],
  }),
  mac("faq/img/machines.png", ["go:machines"]),
  mac("how-to/img/mac-plan-tree.png", ["artifacts", `plan-open:${SHOP_TASK}`]),
  mac("how-to/img/mac-spacedock-overview.png", [`${shop}@overview`]),
  mac("how-to/img/mac-spacedock-tasks.png", [`${shop}@tasks`]),
  mac("how-to/img/mac-spend.png", ["spend"]),
  mac("how-to/img/mac-tasks.png", ["tasks-page"]),
  mac("how-to/img/mac-topology.png", ["topology"]),
  mac("installation/img/mac-fleet-topology.png", ["topology"]),
  mac("installation/img/mac-fleetview-dashboard.png", ["dashboard"]),
  mac("installation/img/mac-machines-view.png", ["go:machines"]),
  mac("installation/img/mac-tasks-screen.png", ["tasks-page"]),
  mac("instructions/img/mac-dashboard.png", ["dashboard"]),
  mac("instructions/img/mac-decisions.png", ["decisions"]),
  mac("instructions/img/mac-shipslog.png", ["shipslog"]),
  mac("instructions/img/mac-topology.png", ["topology"]),
  mac("quick-start/img/mac-decisions.png", ["decisions"]),
  mac("quick-start/img/mac-tasks-page.png", ["tasks-page"]),
  mac("support/img/mailbox.png", ["mailbox"]),
  mac("support/img/tasks.png", [`${shop}@tasks`]),
  mac("support/img/topology.png", ["topology"]),
  mac("technical/img/mac-fleetview-overview.png", ["dashboard"]),
  mac("technical/img/mac-two-fleets-rail.png", [`${shop}@overview`], {
    crop: [198, 334, 43, 38],
  }),
  mac("user/img/mac-activity.png", [`${shop}@activity`]),
  mac("user/img/mac-agent-map.png", ["map"]),
  mac("user/img/mac-agents.png", [
    agent,
    // The page adds its agent to the chat's narrow header, where it runs over the column of agents.
    "wait:3",
    "chat-pick:all",
  ]),
  mac("user/img/mac-artifacts.png", ["plan-map:HarborShop"]),
  mac("user/img/mac-chat.png", [`${shop}@overview`, "focus-chat"], {
    crop: [372, 784, 1143, 4],
  }),
  mac("user/img/mac-clipboard.png", ["clipboard"]),
  mac("user/img/mac-dashboard.png", ["dashboard"]),
  mac("user/img/mac-decisions.png", ["decisions"]),
  mac("user/img/mac-epics.png", [`${shop}@epics`], { wait: 4 }),
  mac("user/img/mac-first-mate-button.png", [`${shop}@overview`], {
    crop: [490, 40, 666, 0],
  }),
  mac("user/img/mac-machines.png", [`go:vm:${MAC}`]),
  mac("user/img/mac-mailbox.png", ["mailbox"]),
  mac("user/img/mac-plan.png", [`${shop}@plan`]),
  mac("user/img/mac-ships-log.png", ["shipslog"]),
  mac("user/img/mac-spacedock-tasks.png", [`${shop}@tasks`]),
  mac("user/img/mac-spacedocks.png", [`${shop}@overview`, "focus-chat"]),
  mac("user/img/mac-spend.png", ["spend"]),
  mac("user/img/mac-tasks-page.png", ["tasks-page"]),
  mac("user/img/mac-tokens-access.png", ["tokens"]),
  mac("user/img/mac-topology.png", ["topology"]),
  mac("user/img/mac-settings.png", ["bridge-settings"]),
  mac("user/img/mac-editor.png", [`go:vm:${MAC}@editor`], { wait: 8 }),
  mac("user/img/mac-herdr-settings.png", ["dashboard", "settings"]),
  // The home page's product shots.
  home("assets/img/home/shot-dashboard.webp", ["dashboard"]),
  home("assets/img/home/shot-plans.webp", [`${shop}@board`]),
  home("assets/img/home/shot-decisions.webp", ["decisions"]),
  home("assets/img/home/shot-spend.webp", ["spend"]),
  home("assets/img/home/shot-map.webp", ["map"]),
  home("assets/img/home/shot-agents.webp", [
    // Not over the Map: it counts the terminal the peek opens as one more agent.
    "tasks-page",
    "peek:{cmd-p1.ss1.sh1.t3}",
  ]),
  // The PC's pictures.
  plain("user/img/pc-bugs-list.png", ["bugs"]),
  plain("user/img/pc-bugs-form.png", ["bugs", "report-bug"]),
  pc("development/img/pc-project-board.png", ["go:project:RecipeBox@board"]),
  pc("support/img/pc-machine-windows.png", [`go:vm:${PC}`]),
  pc("support/img/pc-topology.png", ["topology"]),
  pc("technical/img/pc-topology.png", ["topology"]),
  pc("user/img/pc-agent-map.png", ["map"]),
  pc("user/img/pc-map-borg.png", ["map"], { crop: [1033, 782, 1764, 1180] }),
  pc("user/img/pc-artifacts.png", ["artifacts", `plan-open:${RECIPE_TASK}`]),
  pc("user/img/pc-assimilations.png", ["assimilations"]),
  pc("user/img/pc-assimilation-species.png", [
    "assim:local:RecipeBox:offline-list-sync@species:reminders-mac",
  ]),
  pc("user/img/pc-assimilation-grilling.png", [
    `assim:${MAC}:TrailNotes:draft-autosave-like-notes@grilling`,
  ]),
  pc("user/img/pc-assimilation-tickets.png", [
    "assim:local:RecipeBox:offline-list-sync@tickets",
  ]),
  pc("user/img/pc-clipboard.png", ["clipboard"]),
  pc("user/img/pc-dashboard.png", ["dashboard"]),
  pc("user/img/pc-dollars-wasted.png", ["dashboard"], {
    crop: [3530, 1217, 517, 697],
  }),
  pc("user/img/pc-decisions.png", ["decisions"]),
  pc("user/img/pc-explorer-agents.png", ["explorer-agents", "first-mate"]),
  pc("user/img/pc-explorer-machines.png", ["explorer-machines", "go:machines"]),
  pc("user/img/pc-machine-windows.png", [`go:vm:${PC}`]),
  pc("user/img/pc-mailbox.png", ["mailbox"]),
  ...[
    "activity",
    "agents",
    "board",
    "epics",
    "machines",
    "overview",
    "plan",
    "prs",
    "settings",
    "tasks",
  ].map((t) =>
    pc(`user/img/pc-project-${t}.png`, [`go:project:RecipeBox@${t}`]),
  ),
  pc("user/img/pc-ships-log.png", ["shipslog"]),
  pc("user/img/pc-spend.png", ["spend"]),
  pc("user/img/pc-tasks.png", ["tasks-page"]),
  pc("user/img/pc-tokens.png", ["tokens"]),
  pc("user/img/pc-topology.png", ["topology"]),
  pc("user/img/pc-settings.png", ["dashboard", "settings"]),
  // Last: these open a space of their own, which the other pictures do not show.
  // The window shows the First Mate's terminal first, a moment after it is asked; the picture's own comes after that.
  ...(
    [
      ["faq/img/pc-upgrade.png", "upgrade"],
      ["installation/img/pc-upgrade.png", "upgrade"],
      ["installation/img/pc-install-ui.png", "install"],
    ] as const
  ).map(([file, name]) =>
    pc(
      file,
      [
        "toggle-terminals",
        "wait:4",
        `app:pane.focus --terminal {${name}}`,
        "wait:3",
        `app:pane.focus --terminal {${name}}`,
      ],
      {
        fresh: true,
      },
    ),
  ),
];
