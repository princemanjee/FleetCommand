/* The home page's controls (P24.SS2.SH1.T5): the feature tabs, the savings calculator and the Copy buttons.
 * Every one improves markup that already reads without JavaScript:
 *   - the three feature views show one after another; here they become tabs (ARIA tabs: arrow keys, Home, End);
 *   - the calculator's ratios show as a table with their bases; here the form appears and applies them;
 *   - each install line is plain text to select; here a Copy button appears beside it.
 * The calculator applies only ratios recorded in _data/savings.yml (embedded as #savings-ratios) and names the
 * basis of each one it applies. Its results are tokens, hours and percentages, never money (owner, D15). */
(() => {
  "use strict";

  /* ---- feature tabs ---- */
  function mountTabs(root) {
    const list = root.querySelector('[role="tablist"]');
    if (!list) return;
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    const panels = tabs.map((t) =>
      document.getElementById(t.getAttribute("aria-controls")),
    );
    if (panels.some((p) => !p)) return;
    const select = (i, focus) => {
      tabs.forEach((t, k) => {
        const on = k === i;
        t.setAttribute("aria-selected", String(on));
        t.tabIndex = on ? 0 : -1;
        t.classList.toggle("is-selected", on);
        t.classList.toggle("hyp-m-control", on);
        panels[k].hidden = !on;
      });
      if (focus) tabs[i].focus();
    };
    for (const [k, p] of panels.entries()) {
      p.setAttribute("role", "tabpanel");
      p.setAttribute("aria-labelledby", tabs[k].id);
      p.tabIndex = 0;
    }
    tabs.forEach((t, i) => {
      t.addEventListener("click", () => select(i, false));
      t.addEventListener("keydown", (e) => {
        const n = tabs.length;
        const to =
          e.key === "ArrowRight"
            ? (i + 1) % n
            : e.key === "ArrowLeft"
              ? (i - 1 + n) % n
              : e.key === "Home"
                ? 0
                : e.key === "End"
                  ? n - 1
                  : -1;
        if (to < 0) return;
        e.preventDefault();
        select(to, true);
      });
    });
    root.classList.add("is-tabbed");
    list.hidden = false;
    select(0, false);
  }

  /* ---- savings calculator ---- */
  const groupDigits = (n) => Math.round(n).toLocaleString("en-GB");
  function tokens(n) {
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)} billion tokens`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)} million tokens`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)} thousand tokens`;
    return `${groupDigits(n)} tokens`;
  }
  const hours = (n) => `${n >= 10 ? n.toFixed(0) : n.toFixed(1)} hours`;
  const percent = (n) => `${n.toFixed(1).replace(/\.0$/, "")}%`;
  const plain = (s) => s.replace(/ Tasks\b/g, " tasks").replace(/ Task\b/g, " task");

  function h(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function mountCalculator(form) {
    const data = document.getElementById("savings-ratios");
    const out = document.querySelector("[data-calc-results]");
    const error = form.querySelector(".home-calc-error");
    if (!data || !out) return;
    let ratios = [];
    try {
      ratios = JSON.parse(data.textContent || "[]");
    } catch {
      return;
    }
    const byId = new Map(ratios.map((r) => [r.id, r]));
    const team = form.querySelector("#calc-team");
    const agentHours = form.querySelector("#calc-hours");

    /** One result: its title, the value, how it was worked out, and the basis of each ratio it applied. */
    function result(title, value, working, applied) {
      const li = h("li", "hyp-card hyp-m-card home-result");
      li.append(h("p", "hyp-label home-result-title", title));
      const v = h("p", "hyp-title-2 home-result-value", `${value} `);
      // Only a result that applies a measured ratio is an estimate; one that only divides the visitor's own numbers
      // is not labelled as one.
      if (applied.length)
        v.append(h("span", "hyp-badge hyp-badge--warning hyp-small", "Estimate"));
      li.append(v);
      li.append(h("p", "hyp-small home-result-working", working));
      if (applied.length) {
        const basis = h("ul", "home-result-basis hyp-small");
        for (const r of applied) {
          const item = h("li", "");
          item.append(h("strong", "", `${plain(r.title)}: `));
          item.append(document.createTextNode(r.basis_line));
          basis.append(item);
        }
        li.append(basis);
      } else {
        li.append(
          h(
            "p",
            "hyp-small home-result-working",
            "No measured ratio: this is your own two numbers divided.",
          ),
        );
      }
      return li;
    }

    function draw() {
      const people = Number(team.value);
      const hrs = Number(agentHours.value);
      const bad = [];
      if (!(Number.isInteger(people) && people >= 1))
        bad.push("Team size must be a whole number of people, 1 or more.");
      if (!(Number.isFinite(hrs) && hrs >= 0) || agentHours.value === "")
        bad.push("Agent hours a week must be a number, 0 or more.");
      team.setAttribute("aria-invalid", String(bad[0]?.startsWith("Team") ?? false));
      agentHours.setAttribute(
        "aria-invalid",
        String(bad.some((b) => b.startsWith("Agent"))),
      );
      error.textContent = bad.join(" ");
      out.replaceChildren();
      if (bad.length) return;

      const items = [];
      const perTask = byId.get("unattended-hours-per-task");
      const tokensPerTask = byId.get("tokens-per-task");
      const waiting = byId.get("share-time-waiting-on-a-person");
      const clean = byId.get("share-merged-without-redo");
      const tasks = perTask && perTask.value > 0 ? hrs / perTask.value : undefined;

      if (tasks !== undefined && tokensPerTask) {
        const t = tasks * tokensPerTask.value;
        items.push(
          result(
            "Tokens your agents would use in a week",
            tokens(t),
            `${hrs} agent hours at ${perTask.value} hours per task is about ${groupDigits(tasks)} tasks, at ${tokens(tokensPerTask.value)} per task.`,
            [perTask, tokensPerTask],
          ),
          result(
            "Tokens a week for each person",
            tokens(t / people),
            `The tokens above, shared across ${people} ${people === 1 ? "person" : "people"}.`,
            [perTask, tokensPerTask],
          ),
        );
      }
      if (waiting) {
        const w = (hrs * waiting.value) / 100;
        items.push(
          result(
            "Agent hours a week spent waiting on a person",
            hours(w),
            `${percent(waiting.value)} of ${hrs} agent hours.`,
            [waiting],
          ),
          result(
            "Agent hours a week with no person holding them up",
            hours(hrs - w),
            `${hrs} agent hours, less the ${hours(w)} spent waiting.`,
            [waiting],
          ),
        );
      }
      items.push(
        result(
          "Agent hours a week for each person",
          hours(hrs / people),
          `${hrs} agent hours across ${people} ${people === 1 ? "person" : "people"}.`,
          [],
        ),
      );
      if (clean) {
        const working =
          tasks !== undefined
            ? `About ${groupDigits((tasks * clean.value) / 100)} of the ${groupDigits(tasks)} tasks a week would merge on their first start.`
            : "The share of tasks that merged on their first start.";
        items.push(
          result(
            "Tasks merged without a redo",
            percent(clean.value),
            working,
            tasks !== undefined ? [clean, perTask] : [clean],
          ),
        );
      }
      const ul = h("ul", "home-results");
      ul.append(...items);
      out.append(ul);
      clearTimeout(said);
      said = setTimeout(() => {
        if (status)
          status.textContent = `${items.length} estimates shown for ${people} ${people === 1 ? "person" : "people"} and ${hrs} agent hours a week.`;
      }, 700);
    }
    let said;
    const status = document.querySelector("[data-calc-status]");

    form.addEventListener("input", draw);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      draw();
    });
    form.hidden = false;
    out.hidden = false;
    draw();
  }

  /* ---- Copy buttons ---- */
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext)
      return navigator.clipboard.writeText(text);
    return new Promise((resolve, reject) => {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      if (ok) resolve();
      else reject(new Error("copy refused"));
    });
  }

  function mountCopy(button) {
    const line = document.getElementById(button.getAttribute("data-copy"));
    const done = button.parentElement.querySelector(".home-copy-done");
    if (!line) return;
    let timer;
    button.addEventListener("click", () => {
      copyText(line.textContent.trim()).then(
        () => {
          button.textContent = "Copied";
          if (done) done.textContent = "Copied to the clipboard.";
        },
        () => {
          if (done) done.textContent = "Could not copy. Select the line and copy it.";
        },
      );
      clearTimeout(timer);
      timer = setTimeout(() => {
        button.textContent = "Copy";
        if (done) done.textContent = "";
      }, 2500);
    });
    button.hidden = false;
  }

  /* ---- the five jobs' look, for the design preview (P24.SS2.SH1.T9) ----
   * The page is built in the chosen look (data-look on #areas); ?areas=a, b or c shows another of the three looks
   * put to the owner, so each can be seen on the same build. Anything else leaves the built look. */
  function previewLook() {
    const look = new URLSearchParams(location.search).get("areas");
    const areas = document.getElementById("areas");
    if (areas && look && /^[abc]$/.test(look)) areas.dataset.look = look;
  }

  const start = () => {
    previewLook();
    for (const el of document.querySelectorAll("[data-tabs]")) mountTabs(el);
    for (const el of document.querySelectorAll("[data-calc]")) mountCalculator(el);
    for (const el of document.querySelectorAll("[data-copy]")) mountCopy(el);
  };
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", start);
  else start();
})();
