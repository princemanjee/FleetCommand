// Plan task 156: faults found by clicking every FleetView control in the real app (PC, scratch spacedock).
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { joinPath, type Platform } from "../src/paths.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");

describe("task panel controls (t156)", () => {
  it("the Task actions button is left out when fleetctl offers no task action", () => {
    const tp = src("taskpanel.js");
    expect(tp).toContain("moreItems.length === 0 ? null : dropdown(");
    // the header only adds the button when there is one
    expect(tp).toMatch(
      /\.when\(Boolean\(extra\), \(el\) => el\.child\(extra\)\)/,
    );
  });

  it("a fleetctl spacedock's task is told fleetctl commands, not hp ones", () => {
    const tp = src("taskpanel.js");
    // every user-facing hp hint is behind isEngineProject(p) with a fleetctl text first
    const hints = tp
      .split("\n")
      .filter((l) => /\.child\(.*\bhp (task|ssh)\b/.test(l));
    expect(hints.length).toBeGreaterThan(0);
    for (const l of hints) expect(l).toMatch(/isEngineProject\(p\) \? /);
    expect(tp).toContain(`fleetctl dispatch ${"$"}{x.id}`);
    expect(tp).not.toMatch(
      /\.child\("Assign an agent to work on this task \(… → Reassign\)\."\)/,
    );
  });
});

describe("machine editor on a Herdr-connected machine (t156)", () => {
  it("offers no Try Again / Install SSH Key when the SSH editor cannot reach it", () => {
    expect(src("editor.js")).toMatch(
      /state: "error", editor: true, noRetry: true, at: Date\.now\(\),\s*err: `Herdr gives no SSH login/,
    );
    expect(src("toolbar.js")).toContain(
      ".when(!st.noRetry, (el) => el.child(h_flex().gap(8)",
    );
  });
});

describe("tour form step (t156)", () => {
  it("centres the tutorial form in the window part the root box covers, not the whole root box", () => {
    const tour = src("tour.js");
    expect(tour).toContain(
      "const AW = Math.min(aw, aw / zm), AH = Math.min(ah, ah / zm);",
    );
    expect(tour).toContain(
      "Math.round((AW - (fw + GAP + GW)) / 2)), fy = Math.max(M, Math.round((AH - fh) / 2));",
    );
  });
});

describe("starting an agent (t156)", () => {
  it("no agent is started in a new space on the main checkout: every start goes through fleetctl dispatch", () => {
    // Review fixes d33728a, tickets 11 and 12: the space made on the spacedock folder is gone; dispatch makes
    // the agent's terminal in its isolated copy (test/fleet-view-adhoc-start.test.ts drives the start).
    expect(src("lib.js")).not.toContain(
      'run("space.new", { name: project.name, folder, tab: agent.name',
    );
  });
});

describe("agent risk from the screens (t156)", () => {
  it("agent set turns careful / balanced / autonomous into fleetctl's low / medium / high", async () => {
    await import("./herdr-mod-mock.ts");
    const { pathToFileURL } = await import("node:url");
    const lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
    for (const [ui, cli] of [
      ["careful", "low"],
      ["balanced", "medium"],
      ["autonomous", "high"],
      ["high", "high"],
    ]) {
      const [c] = lib.toFleetctlCalls(
        ["agent", "set", "a"],
        { p: "x", risk: ui },
        () => null,
      );
      expect(c.options.risk).toBe(cli);
    }
  });
});

describe("agents bulk bar menus (t156)", () => {
  it("a menu item's label does not shrink; its hint is truncated instead", () => {
    expect(src("agentsview.js")).toContain(
      ".child(it.lead ?? div().w(0)).child(div().flex_none().child(it.label))",
    );
  });
});

describe("new task in an epic (t156)", () => {
  it("goes into a Ship under that epic, not the first open Ship", async () => {
    await import("./herdr-mod-mock.ts");
    const { pathToFileURL } = await import("node:url");
    const form = await import(
      pathToFileURL(joinPath(p, modDir, "form.js")).href
    );
    const planItems = [
      { id: "P1", level: "epic", parent: null, status: "backlog" },
      { id: "P1.SS1", level: "feature", parent: "P1", status: "backlog" },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        status: "backlog",
      },
      { id: "P2", level: "epic", parent: null, status: "backlog" },
      { id: "P2.SS1", level: "feature", parent: "P2", status: "backlog" },
      {
        id: "P2.SS1.SH1",
        level: "sprint",
        parent: "P2.SS1",
        status: "backlog",
      },
    ];
    const sd = { path: "x", fleet: "local", name: "x", planItems };
    expect((await form.ensurePlanSprint(sd, "", "P2")).id).toBe("P2.SS1.SH1");
    expect((await form.ensurePlanSprint(sd, "")).id).toBe("P1.SS1.SH1");
    expect(src("form.js")).toContain(
      "ensurePlanSprint(sd, values.parent || extra.parent, extra.epic ?? null)",
    );
  });

  it("an engine epic with no tasks is not told to run hp epic plan", () => {
    expect(src("taskpanel.js")).toContain(
      "isEngineProject(p) ? `No tasks yet: Add task puts one in this ${word}.` :",
    );
  });
});

describe("project views lay out in app units at any zoom (t156)", () => {
  it("the Tasks board, Epics and Machines widths are the measured width divided by the app zoom", () => {
    const ws = src("workspace.js");
    expect(ws).toContain("layoutW() {");
    expect(ws).toMatch(/return \(this\.width \?\? 1000\) \/ zm;/);
    // no layout decision reads the raw (zoomed) width
    const raw = ws
      .split("\n")
      .filter(
        (l) =>
          /this\.width/.test(l) &&
          !/layoutW\(\) \{|this\.width = |Math\.abs\(size\.width - this\.width\)/.test(
            l,
          ),
      );
    expect(raw).toEqual([]);
  });
});

describe("Plan tab task panel (t156)", () => {
  it("makes the Chat message field in the click, not during render", () => {
    const pv = src("planview.js");
    // every InputState.new (the Chat box, and a card's comment box since P21.SS2.SH1.T2) is inside selectTask,
    // which the click handlers call
    const count = (s: string) => s.split("InputState.new(").length - 1;
    const body =
      /function selectTask\(p, s, id, tab = "detail"\) \{[\s\S]*?\n\}\n/.exec(
        pv,
      )?.[0] ?? "";
    expect(count(body)).toBe(2);
    expect(count(pv)).toBe(2);
    expect(pv).not.toContain("s.input ??= InputState.new");
    // Task P30.SS1.SH1.T62: a row of any level is selected the same way, by its click (planeditview.js planRow -> pick).
    expect(pv).toContain("pick: (id) => selectItem(p, s, id),");
    expect(pv).toMatch(
      /function selectItem\(p, s, id\) \{\s*selectTask\(p, s, id\);/,
    );
    // The page answers a press on a card that stands in a view of its own (task P30.SS2.SH1.T11).
    expect(pv).toContain("selectTask(s.p, s, x.id); pageCx(o, cx).notify();");
  });

  it("gives the message field a frame that takes the focus on click", () => {
    const pv = src("planview.js");
    expect(pv).toMatch(
      /h_flex\(\)\.id\("mp-plan-msg"\)\.on_click\(\(\) => \{ try \{ s\.input\.focus\(\); \} catch \{\} \}\)/,
    );
    expect(pv).toContain("Input.new(s.input).flex_1()");
  });

  it("lets the board scroll sideways when the task panel is open", () => {
    const pv = src("planview.js");
    expect(pv).toMatch(
      /div\(\)\.id\("mp-plan-board"\)[^\n]*\.overflow_x_scrollbar\(\)/,
    );
    expect(pv).not.toContain('scrollY("mp-plan-board"');
  });
});

describe("Project Access on a spacedock with no agents (t156)", () => {
  it("says so instead of closing as if the token had been shared", () => {
    const fm = src("form.js");
    expect(fm).toMatch(
      /const adding = all\.some\(\(x\) => want\.has\(x\.name\) && !\(x\.projects \?\? \[\]\)\.includes\(slug\)\);/,
    );
    expect(fm).toMatch(
      /if \(adding && !\(\(await this\.resolveSpacedock\(\)\)\?\.agents \?\? \[\]\)\.length\) return "This spacedock has no agents yet\./,
    );
  });
});

describe("project Settings breadcrumb (t156)", () => {
  it("names the Settings tab, not the raw key", () => {
    // The tab label map, whatever other tabs it names (P1.SS2.SH1.T18 added Metrics to it).
    const map = /const tabLabel = [^\n]*\(\{([^}]*)\}\[v\.tab\]/.exec(
      src("toolbar.js"),
    )?.[1];
    expect(map).toContain('settings: "Settings"');
    expect(map).toContain('resources: "Machines"');
    expect(map).toContain('metrics: "Metrics"');
  });
});

describe("no assign-task control fleetctl cannot honour (t156)", () => {
  it("Assign task buttons and the New Task agent picker need an engine with task assign", () => {
    expect(src("mapview.js")).toContain(
      '.when(engineHas("task", "assign"), (el) => el.child(button(t, "mp-map-task"',
    );
    expect(src("actions.js")).toContain(
      '...(engineHas("task", "assign") ? [{ id: "task", title: "Assign task"',
    );
    expect(src("workspace.js")).toContain(
      '.when(engineHas("task", "assign"), (el) => el.child(button(t, "mp-ag-task"',
    );
    expect(src("form.js")).toContain(
      '.when(!fixed && (isEpic || engineHas("task", "assign"))',
    );
    // the map's "t" key opened the same "New Task for <agent>" form
    expect(src("mapview.js")).toContain(
      'if (k === "t" && engineHas("task", "assign")) { assign(f); return true; }',
    );
  });
});

describe("agent map: a just-launched agent with no prompt (t156)", () => {
  it("finds its terminal by its named tab when it has reported no status yet", () => {
    const lib = src("lib.js");
    expect(lib).toContain(
      "const tab = arr(sp?.tabs).find((x) => x.named && x.name === name);",
    );
    expect(lib).toContain(
      // the first pane with a terminal in that tab, read from the render's lookup index (P9.SS2.SH3.T4)
      "const pane = tab ? ix.paneInTab(tab.id) : null;",
    );
  });

  it("an unnamed terminal in a tab named after a roster agent is that agent, not a second one", () => {
    const lib = src("lib.js");
    expect(lib).toContain("const tab = t.name ? null : namedTabOf(t.address);");
    expect(lib).toContain(
      "const j = tab ? out.findIndex((a) => !a.address && !a.term && a.name === tab) : -1;",
    );
  });
});

describe("agent Remove ends its terminal (t156)", () => {
  it("the terminal is looked up when Remove is clicked, before the roster row goes", () => {
    const a = src("actions.js");
    expect(a).toContain("const term = liveAgent(p, name) ?? live;");
    expect(a).toContain("stopTreeSaid(term.address, name)");
  });
});

describe("opening a task from a chat-less mode (t156)", () => {
  it("the mode change and the task panel open the chat column in one move", () => {
    const sb = src("sidebar.js");
    // a task panel that comes with the mode change makes applyMode open the chat (no rail slide racing it)
    expect(sb).toContain('applyMode(mode, cx, tpNew ? "open" : undefined)');
    expect(sb).toMatch(
      /if \(modeMoved\) \{[^}]*\}[\s\S]{0,160}?else if \(fresh\(tp\) && chatState\(\) !== "open"\)/,
    );
    const tb = src("toolbar.js");
    expect(tb).toContain("export function applyMode(mode, cx, right)");
    expect(tb).toContain("setChat(right ?? want.right, cx);");
  });
});

describe("Mailbox approvals from fleetctl ask (t156)", () => {
  it("a ledger approval request carries its id and its decision closes it", () => {
    const lib = src("lib.js");
    expect(lib).toContain('type: "approval", approvalId: rec.id,');
    expect(lib).toContain('if (rec.kind === "approval.decide")');
    expect(lib).toContain("answers: d.request ?? null");
    const mb = src("mailbox.js");
    expect(mb).toContain("?.[1] ?? e.approvalId ?? null;");
    expect(mb).toContain("auto: answeredLater(events, i)");
    // The answered rule moved to counts.js (task P8.SS1.SH1.T10), shared with the Overview "Today" card.
    expect(src("counts.js")).toContain("x.answers === apId");
  });

  it("Approve / Reject / Revise run fleetctl approve|reject <id> --root <spacedock>", () => {
    const lib = src("lib.js");
    expect(lib).toContain('|| a === "approve" || a === "reject"');
    expect(lib).toContain(
      'if (a === "approve" || a === "reject") return [call(pos, { root: sd.path, ...(note ? { note: String(note) } : {}) }, sd)];',
    );
  });
});

describe("secret wizard save (t156)", () => {
  it("a refused save is shown next to the buttons, not at the foot of the scrolling form", () => {
    const wiz = src("secretwizard.js");
    const body = wiz.indexOf('scrollY("mp-sw-body"');
    const err = wiz.indexOf(".child(this.error)");
    expect(body).toBeGreaterThan(0);
    // the body's scroll box closes before the error block
    expect(wiz.slice(body, err)).toContain(".child(body), { grow: false }))");
  });

  it("editing with the value left unchanged only changes the sharing", () => {
    const wiz = src("secretwizard.js");
    // Bug B18: an edit sets the value again only when one was typed; a new secret is saved on the chosen fleets.
    // T66: the value is read into the box, so "left unchanged" means the text equals what was read.
    expect(wiz).toContain("if (this.p.edit && value && !untouched) {");
    expect(wiz).toContain("} else if (!this.p.edit) {");
    // the type fields fleetctl does not keep are not asked again on an edit
    expect(wiz).toContain(
      "const miss = edit ? null : this.visibleFields().find(",
    );
  });
});

describe("Tokens & Access sharing and revoke (t156)", () => {
  it("the Shared with column names fleetctl's shared_with agents when no spacedock is listed", () => {
    const sec = src("secrets.js");
    expect(sec).toContain(
      'const shared = s.projects.length ? s.projects.map(projName).join(", ") : s.agents.join(", ");',
    );
    expect(sec).toContain('.child(shared || "Not shared")');
  });

  it("Revoke runs fleetctl secret remove; unshare runs fleetctl secret unshare per agent", () => {
    const lib = src("lib.js");
    expect(lib).toContain(
      'if (pos[0] === "secret" && pos[1] === "rm") pos[1] = "remove";',
    );
    expect(lib).not.toMatch(/"secret unshare",\s*\]\);/);
    expect(lib).toContain(
      '(a === "secret" && (b === "share" || b === "unshare"))',
    );
  });
});

describe("Machines search field (t156)", () => {
  it("the field's InputState is made outside render and outside cx.spawn", () => {
    const ws = src("workspace.js");
    expect(ws).toContain("try { msInput(this); } catch {}");
    const vm = src("vmview.js");
    expect(vm).toContain("export function msInput(owner)");
    expect(vm).not.toContain("cx.spawn(async (cx) => { msInput();");
  });
});

describe("New Secret hands the value over without standard input (t156)", () => {
  it("writes it to a file of the app's own and passes --value-file", () => {
    const sw = src("secretwizard.js");
    // Bug B18: per fleet; another fleet is named with --fleet and gets the file's value on standard input.
    expect(sw).toContain(
      'hp(["secret", "set", name], { "value-file": file, kind, fleet: isLocalFleet(fleet) ? undefined : fleet }, 60000)',
    );
    expect(sw).not.toContain('hp(["secret", "set", name, "-"]');
    expect(sw).toContain('.replace(/^set /, "")');
  });
});

describe("go:project:<name> (t156)", () => {
  it("a spacedock named without its fleet opens that spacedock", () => {
    const pal = src("palette.js");
    expect(pal).toContain(
      'if (kind === "project") gm[1] = cachedSpacedock(gm[1])?.slug ?? gm[1];',
    );
  });
});

describe("chat quick answers (t156)", () => {
  it("Approve / Reject / Wait are not offered under a question already answered", async () => {
    const { pathToFileURL } = await import("node:url");
    const { idOf, walk } = await import("../src/screen-check-host.ts");
    const { setRecordElements } = await import("./herdr-mod-mock.ts");
    const { Chat } = await import(
      pathToFileURL(joinPath(p, modDir, "chat.js")).href
    );
    const line = (id: string, from: string, to: string, text: string) => ({
      id,
      type: "message",
      from,
      to,
      thread: "q1",
      ts: `2026-12-28T05:0${id.slice(1)}:00.000Z`,
      text,
    });
    const question = line("q1", "first-mate", "ty", "Shall I light the lamp?");
    const answer = line("q2", "ty", "first-mate", "Approved. Go ahead.");
    /** The quick-answer buttons drawn under the question when the chat holds these lines. */
    const buttons = (events: unknown[]) => {
      const chat = Object.create(Chat.prototype);
      Object.assign(chat, {
        project: { slug: "local:x", name: "x", agents: [], planItems: [] },
        events,
        sent: [],
        doneIds: new Set(),
        hoverMsg: null,
        selMsg: null,
        w: 400,
      });
      return walk(chat.item({}, question, 0, undefined, events))
        .map((el) => String(idOf(el) ?? ""))
        .filter((id) => /^mp-c-q[arw]-/.test(id));
    };
    setRecordElements(true);
    try {
      expect(buttons([question])).toEqual([
        "mp-c-qa-0",
        "mp-c-qr-0",
        "mp-c-qw-0",
      ]);
      expect(buttons([question, answer])).toEqual([]);
    } finally {
      setRecordElements(false);
    }
  });
});

describe("bridge settings theme (t156)", () => {
  it("Appearance and Bridge colours apply layout.set through the herdr-app CLI", () => {
    const sec = src("secrets.js");
    expect(sec).toContain(
      'exec("herdr-app", ["do", "layout.set", "--layout", JSON.stringify(a.args.layout)]',
    );
    expect(sec).not.toMatch(
      /for \(const a of actions\) run\(a\.name, a\.args\);/,
    );
  });
});

describe("agent Remove (t156)", () => {
  it("ends the agent's terminal before the roster call, while the menu is still open", () => {
    const ac = src("actions.js");
    const rm = ac.slice(
      ac.indexOf(
        '{ id: "rm", title: "Remove", icon: "x", danger: true, go: async () => {',
      ),
    );
    const kill = rm.indexOf("stopTreeSaid(term.address, name)");
    const roster = rm.indexOf('await change(["agent", "rm", name]');
    expect(kill).toBeGreaterThan(0);
    expect(roster).toBeGreaterThan(kill);
  });
});
