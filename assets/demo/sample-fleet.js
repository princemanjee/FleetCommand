/* The interactive sample fleet (task P24.SS2.SH1.T8): a clickable plan, agent map and Task view drawn as a
   Terminal screen. It reads window.FleetCommandSampleFleet, which sample-fleet.data.js sets from
   sample-fleet.json (scripts/sample-fleet.ts writes it), so it makes no network call at all, even from file://.
   Mount: any element with data-sample-fleet. Without JavaScript the page's <noscript> picture shows instead. */
(() => {
  "use strict";

  const LEVEL_WORD = { epic: "epic", feature: "feature", sprint: "sprint", task: "Task", item: "work item" };
  const STATE_TONE = { done: "success", resolved: "success", working: "", doing: "", "needs-decision": "warning", blocked: "danger", failed: "danger", todo: "muted" };

  /** Make an element: h("p", { className: "x", onclick: f }, "text", child). Text is always set as text. */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "className") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "hidden") el.hidden = Boolean(v);
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kid of kids.flat()) {
      if (kid === undefined || kid === null || kid === false) continue;
      el.append(typeof kid === "string" || typeof kid === "number" ? document.createTextNode(String(kid)) : kid);
    }
    return el;
  }

  function badge(state, text) {
    const tone = STATE_TONE[state] ?? "";
    return h("span", { className: `t-badge sf-badge${tone ? ` sf-badge--${tone}` : ""}` }, text ?? state);
  }

  function tokens(n) {
    if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M tokens`;
    if (n >= 1e3) return `${Math.round(n / 1e3)}k tokens`;
    return `${n} tokens`;
  }

  /** "2026-03-14T10:12:48.000Z" to "10:12" (the sample times are UTC and shown as written). */
  function clock(ts) {
    return ts.slice(11, 16);
  }

  let uid = 0;

  function mount(root, fleet) {
    const n = ++uid;
    const id = (s) => `sf${n}-${s}`;
    const items = fleet.plan.items;
    const byId = new Map(items.map((i) => [i.id, i]));
    const kids = (pid) => items.filter((i) => i.parent === pid && !i.hold);
    const holdsOf = (tid) => items.filter((i) => i.hold && i.hold.origin === tid);
    const events = (tid) =>
      fleet.ledger
        .filter((e) => e.data.task === tid || (e.actor && e.actor.toLowerCase() === `cmd-${tid}`.toLowerCase()))
        .sort((a, b) => a.ts.localeCompare(b.ts));
    const machine = (mid) => fleet.machines.find((m) => m.id === mid);
    const total = fleet.agents.reduce((s, a) => s + a.tokens, 0);
    const share = (t) => `${Math.round((t / total) * 100)}%`;
    const tasks = items.filter((i) => i.level === "task" && !i.hold);
    const featured = tasks.find((t) => events(t.id).some((e) => e.kind === "ship.merge") && holdsOf(t.id).length) ?? tasks[0];

    root.classList.add("ds-terminal", "sf");
    root.replaceChildren();

    /* ---- tabs ---- */
    const views = [
      { key: "plan", label: "Plan" },
      { key: "map", label: "Agent map" },
      { key: "task", label: "Task" },
    ];
    const tabs = {};
    const panels = {};
    const tablist = h("div", { className: "t-tabs sf-tabs", role: "tablist", "aria-label": "Sample fleet views" });
    for (const v of views) {
      tabs[v.key] = h(
        "button",
        {
          type: "button",
          className: "t-tab",
          role: "tab",
          id: id(`tab-${v.key}`),
          "aria-controls": id(`panel-${v.key}`),
          "aria-selected": "false",
          tabindex: "-1",
          onclick: () => show(v.key),
          onkeydown: (e) => tabKey(e, v.key),
        },
        v.label,
      );
      tablist.append(tabs[v.key]);
      panels[v.key] = h("div", {
        className: "t-tabpanel sf-panel",
        role: "tabpanel",
        id: id(`panel-${v.key}`),
        "aria-labelledby": id(`tab-${v.key}`),
        tabindex: "0",
        hidden: true,
      });
    }

    function show(key, focusTab) {
      for (const v of views) {
        const on = v.key === key;
        tabs[v.key].setAttribute("aria-selected", String(on));
        tabs[v.key].tabIndex = on ? 0 : -1;
        panels[v.key].hidden = !on;
      }
      if (focusTab) tabs[key].focus();
    }

    function tabKey(e, key) {
      const i = views.findIndex((v) => v.key === key);
      let to = null;
      if (e.key === "ArrowRight") to = (i + 1) % views.length;
      else if (e.key === "ArrowLeft") to = (i - 1 + views.length) % views.length;
      else if (e.key === "Home") to = 0;
      else if (e.key === "End") to = views.length - 1;
      if (to === null) return;
      e.preventDefault();
      show(views[to].key, true);
    }

    /* ---- plan ---- */
    function planNode(item, depth) {
      const children = kids(item.id);
      const li = h("li", { className: `sf-node sf-node--${item.level}` });
      const holds = holdsOf(item.id);
      const label = [
        h("span", { className: "sf-id" }, item.id),
        h("span", { className: "sf-level" }, LEVEL_WORD[item.level]),
        h("span", { className: "sf-title" }, item.title),
      ];
      const meta = h(
        "span",
        { className: "sf-meta" },
        holds.length ? h("span", { className: "t-muted sf-dec" }, `${holds.length} decision`) : null,
        badge(item.status),
      );
      if (children.length) {
        const open = depth < 3;
        const list = h("ul", { className: "sf-tree", role: "list", hidden: !open });
        const toggle = h(
          "button",
          {
            type: "button",
            className: "sf-toggle",
            "aria-expanded": String(open),
            onclick: () => {
              const now = toggle.getAttribute("aria-expanded") !== "true";
              toggle.setAttribute("aria-expanded", String(now));
              list.hidden = !now;
            },
          },
          h("span", { className: "sf-caret", "aria-hidden": "true" }),
          ...label,
        );
        const row = h("div", { className: "sf-row" }, toggle, meta);
        if (item.level === "task") row.append(openTaskButton(item));
        li.append(row, list);
        for (const c of children) list.append(planNode(c, depth + 1));
      } else {
        const row = h("div", { className: "sf-row sf-row--leaf" }, h("span", { className: "sf-leaf" }, h("span", { className: "sf-caret sf-caret--none", "aria-hidden": "true" }), ...label), meta);
        if (item.level === "task") row.append(openTaskButton(item));
        li.append(row);
      }
      return li;
    }

    function openTaskButton(task) {
      return h(
        "button",
        { type: "button", className: "t-btn t-btn--sm sf-open", onclick: () => openTask(task.id), "aria-label": `Open Task ${task.id}: ${task.title}` },
        "Open",
      );
    }

    const plan = panels.plan;
    plan.append(
      h("p", { className: "sf-prompt" }, h("span", { "aria-hidden": "true" }, "$ "), `fleetctl plan list   # ${fleet.plan.title}`),
      h("p", { className: "sf-help t-muted" }, "Epic, feature, sprint, Task and work item. Open a branch to see what is under it; open a Task to see its reports, its decision and its merge."),
    );
    const root0 = h("ul", { className: "sf-tree sf-tree--root", role: "list" });
    for (const top of kids(null)) root0.append(planNode(top, 0));
    plan.append(root0);

    /* ---- agent map ---- */
    const map = panels.map;
    map.append(
      h("p", { className: "sf-prompt" }, h("span", { "aria-hidden": "true" }, "$ "), "fleetctl agents --map"),
      h("p", { className: "sf-help t-muted" }, `Three sample machines; the supervisor runs on ${machine("sample-mac")?.name ?? "one of them"} and any machine can command the others. Shares are of the sample fleet's ${tokens(total)}.`),
    );
    const grid = h("div", { className: "sf-map" });
    for (const m of fleet.machines) {
      const crew = fleet.agents.filter((a) => a.machine === m.id);
      const used = crew.reduce((s, a) => s + a.tokens, 0);
      const headId = id(`m-${m.id}`);
      grid.append(
        h(
          "section",
          { className: "t-card sf-machine", "aria-labelledby": headId },
          h("h3", { id: headId }, m.name),
          h("p", { className: "t-meta" }, `${m.kind} · ${m.os} · ${tokens(used)} · ${share(used)}`),
          h("p", { className: "sf-role" }, m.role),
          h("ul", { className: "sf-models", role: "list", "aria-label": `Models on ${m.name}` }, m.models.map((x) => h("li", null, x))),
          h(
            "ul",
            { className: "t-list sf-agents", role: "list", "aria-label": `Agents on ${m.name}` },
            crew.map((a) =>
              h(
                "li",
                null,
                h(
                  "button",
                  { type: "button", className: "t-row sf-agent", onclick: () => openTask(a.task) },
                  h("span", { className: "sf-agent-main" }, h("span", { className: "sf-agent-name" }, a.name), h("span", { className: "t-row__meta" }, [a.rank, a.class, a.model, a.where].flatMap((x, i) => [i ? " · " : null, h("span", { className: "sf-nw" }, x)]))),
                  badge(a.state),
                  h("span", { className: "sf-sr" }, `. Open Task ${a.task}`),
                ),
              ),
            ),
          ),
        ),
      );
    }
    map.append(grid);

    /* ---- Task ---- */
    const taskPanel = panels.task;
    const picker = h("div", { className: "sf-picker", role: "group", "aria-label": "Choose a Task" });
    const detail = h("div", { className: "sf-detail", "aria-live": "polite" });
    const pickButtons = new Map();
    for (const t of tasks) {
      const short = t.id.split(".").slice(1).join(".");
      const b = h("button", { type: "button", className: "t-btn t-btn--sm", "aria-pressed": "false", onclick: () => openTask(t.id, false) }, short, h("span", { className: "sf-sr" }, `: ${t.title}`));
      b.title = t.title;
      pickButtons.set(t.id, b);
      picker.append(b);
    }
    taskPanel.append(h("p", { className: "sf-prompt" }, h("span", { "aria-hidden": "true" }, "$ "), "fleetctl task show"), picker, detail);

    function section(title, ...body) {
      return h("section", { className: "sf-sect" }, h("h4", { className: "sf-sect-title" }, title), ...body);
    }

    function renderTask(tid) {
      const t = byId.get(tid);
      const evs = events(tid);
      const crew = fleet.agents.filter((a) => a.task === tid);
      const used = crew.reduce((s, a) => s + a.tokens, 0);
      const m = t.machine ? machine(t.machine) : null;
      const lead = crew.find((a) => a.rank === "Commander");
      const dispatch = evs.find((e) => e.kind === "ship.dispatch");
      const head = h("h3", { className: "sf-task-title", tabindex: "-1" }, h("span", { className: "sf-id" }, t.id), " ", t.title);

      const facts = h(
        "dl",
        { className: "sf-facts" },
        h("dt", null, "Status"),
        h("dd", null, badge(t.status)),
        h("dt", null, "Machine"),
        h("dd", null, m ? `${m.name} (${m.kind})` : "not started"),
        h("dt", null, "Agents"),
        h("dd", null, crew.length ? crew.map((a) => `${a.rank} ${a.name} · ${a.class} · ${a.model} (${a.where})`).join("; ") : "none yet"),
        h("dt", null, "Branch"),
        h("dd", null, dispatch ? dispatch.data.branch : "none yet"),
        h("dt", null, "Cost"),
        h("dd", null, used ? `${tokens(used)} · ${share(used)} of the sample fleet` : "none yet"),
      );

      const work = kids(tid);
      const workList = h(
        "ul",
        { className: "sf-work", role: "list" },
        work.map((w) => h("li", null, badge(w.status), " ", h("span", { className: "sf-id" }, w.id.split(".").pop()), " ", w.title)),
      );

      /* Reports: dispatch, fighters and every report, in time order. */
      const lines = [];
      for (const e of evs) {
        if (e.kind === "ship.dispatch") lines.push([e.ts, badge("working", "dispatched"), `to ${machine(e.data.machine)?.name ?? e.data.machine} · ${e.data.class} · ${e.data.model}`]);
        else if (e.kind === "fighter.launch") lines.push([e.ts, badge("working", "fighter"), `${e.data.rank} ${e.data.name} (${e.data.template}, ${e.data.model}) on ${e.data.target.split(".").pop()}`]);
        else if (e.kind === "ship.report") lines.push([e.ts, badge(e.data.state), e.data.line]);
      }
      const reports = lines.length
        ? h("ol", { className: "sf-log", role: "list" }, lines.map(([ts, b, text]) => h("li", null, h("time", { datetime: ts }, clock(ts)), b, h("span", { className: "sf-line" }, text))))
        : h("p", { className: "t-muted" }, "No reports yet.");

      /* Decision: the held decision and its answer, or a question still open. */
      const holds = holdsOf(tid);
      let decision;
      if (holds.length) {
        decision = holds.map((d) => {
          const a = d.hold.answer;
          return h(
            "div",
            { className: "sf-decision" },
            h("p", { className: "sf-q" }, h("span", { className: "sf-id" }, d.id.split(".").pop()), " ", d.hold.prompt),
            h(
              "ol",
              { className: "sf-options", role: "list" },
              d.hold.options.map((o) => {
                const chosen = a && (a.chosen ?? [a.option]).includes(o.text);
                return h(
                  "li",
                  { className: chosen ? "is-chosen" : "" },
                  h("span", { className: "sf-opt" }, o.text),
                  o.recommended ? h("span", { className: "t-badge sf-badge" }, "recommended") : null,
                  chosen ? h("span", { className: "t-badge sf-badge sf-badge--success" }, "chosen") : null,
                  h("span", { className: "sf-reason t-muted" }, o.reason),
                );
              }),
            ),
            a
              ? h("p", { className: "sf-answer" }, `Answered ${clock(a.at)} by the ${a.by === "first-mate" ? "First Mate" : "Fleet Admiral"}: `, h("span", { className: "t-bright" }, a.words))
              : h("p", { className: "sf-answer" }, badge("needs-decision", "open"), " waiting on the Decisions page"),
          );
        });
      } else {
        const ask = evs.filter((e) => e.kind === "ship.report" && e.data.state === "needs-decision").pop();
        decision = ask
          ? h("p", { className: "sf-answer" }, badge("needs-decision", "open"), ` ${ask.data.line} Waiting on the Decisions page.`)
          : h("p", { className: "t-muted" }, "No decision was needed.");
      }

      /* Merge: the check on each machine, then the merge. */
      const steps = evs.filter((e) => e.kind === "land.step");
      const merged = evs.find((e) => e.kind === "ship.merge");
      const merge = merged
        ? h(
            "ol",
            { className: "sf-log", role: "list" },
            steps.map((s) => h("li", null, h("time", { datetime: s.ts }, clock(s.ts)), badge(s.data.ok ? "done" : "failed", s.data.ok ? "pass" : "fail"), h("span", { className: "sf-line" }, s.data.detail))),
            h(
              "li",
              null,
              h("time", { datetime: merged.ts }, clock(merged.ts)),
              badge("done", "merged"),
              h("span", { className: "sf-line" }, `${merged.data.policy} into ${merged.data.branch}, ${merged.data.from}..${merged.data.to}, accepted by the ${merged.data.accepted_by === "first-mate" ? "First Mate" : "Fleet Admiral"}`),
            ),
          )
        : h("p", { className: "t-muted" }, t.status === "todo" ? "Not started." : "Not merged yet: the Task is still being worked.");

      detail.replaceChildren(
        head,
        h("p", { className: "sf-desc" }, t.desc),
        facts,
        work.length ? section("Work items", workList) : null,
        section("Reports", reports),
        section("Decision", decision),
        section("Merge", merge),
      );
      for (const [k, b] of pickButtons) b.setAttribute("aria-pressed", String(k === tid));
      if (lead) head.title = `Led by ${lead.name}`;
      return head;
    }

    function openTask(tid, focusHead = true) {
      const head = renderTask(tid);
      show("task");
      if (focusHead) head.focus();
    }

    /* ---- the screen ---- */
    const screen = h(
      "section",
      { className: "t-panel sf-screen", "aria-label": "Sample fleet, sample data" },
      h("div", { className: "t-titlebar" }, h("strong", null, `fleetctl · ${fleet.plan.project}`), h("span", { className: "sf-sample" }, fleet.label)),
      h(
        "div",
        { className: "t-panel__body" },
        h("p", { className: "sf-note" }, `${fleet.label}: every name, path and figure here is a sample. Costs are tokens and shares of the sample fleet, never money.`),
        tablist,
        panels.plan,
        panels.map,
        panels.task,
      ),
    );
    root.append(screen);
    renderTask(featured.id);
    show("plan");
  }

  function start() {
    const fleet = window.FleetCommandSampleFleet;
    if (!fleet) return;
    for (const el of document.querySelectorAll("[data-sample-fleet]")) mount(el, fleet);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
