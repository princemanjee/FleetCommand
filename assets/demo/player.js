/* Replays assets/demo/run.json (one real fleetctl session) by typing it into a Terminal window.
 *
 * Markup it enhances (see player.html):
 *   <div class="demo-term" data-demo-run="run.json">
 *     <pre class="demo-static">the whole session, written into the page</pre>
 *     <pre class="demo-live" aria-hidden="true"></pre>
 *   </div>
 *
 * Without JavaScript, and under prefers-reduced-motion, the static copy is all there is: the whole session at
 * once. With motion allowed the static copy stays for screen readers, the live copy types the run, and the
 * Replay and Show all buttons appear. Gaps in the recording longer than MAX_GAP_MS are shortened.
 * The video beside it never autoplays: this script also pauses it if a browser or an extension starts it
 * under reduced motion, and lights the caption line that is playing. */
(() => {
  "use strict";
  const MAX_GAP_MS = 1400; // a longer wait in the real run (an agent working) is shown as this
  const TYPE_MS = 22; // per typed character of a command
  const reduced = () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** Turns the recorded lines into steps: a command types, an output line appears. Times are the shortened ones. */
  function plan(run) {
    const steps = [];
    let clock = 0;
    let prev = run.lines.length ? run.lines[0].t : 0;
    for (const line of run.lines) {
      const gap = Math.min(Math.max(line.t - prev, 0), MAX_GAP_MS);
      prev = line.t;
      clock += gap;
      steps.push({ at: clock, line });
      // The next line waits until this command has been typed.
      if (line.k === "cmd") clock += line.s.length * TYPE_MS + 150;
    }
    return steps;
  }

  function mountTerminal(root) {
    const live = root.querySelector(".demo-live");
    const url = root.getAttribute("data-demo-run");
    if (!live || !url) return;
    const bar = root.querySelector(".demo-controls");
    let timers = [];
    let run = null;
    const stop = () => {
      for (const t of timers) clearTimeout(t);
      timers = [];
    };
    const showAll = () => {
      stop();
      root.classList.remove("is-playing");
      live.textContent = "";
    };
    const append = (text, cls) => {
      const row = document.createElement("span");
      if (cls) row.className = cls;
      row.textContent = text;
      live.append(row);
      return row;
    };
    const follow = () => {
      live.scrollTop = live.scrollHeight;
    };
    const play = () => {
      if (!run) return;
      stop();
      live.textContent = "";
      root.classList.add("is-playing");
      for (const { at, line } of plan(run)) {
        timers.push(
          setTimeout(() => {
            if (line.k === "cmd") {
              const row = append("", "demo-cmd");
              const prompt = document.createElement("span");
              prompt.className = "demo-prompt";
              prompt.textContent = "$ ";
              const text = document.createElement("span");
              row.append(prompt, text);
              let i = 0;
              const type = () => {
                text.textContent = line.s.slice(0, ++i);
                follow();
                if (i < line.s.length) timers.push(setTimeout(type, TYPE_MS));
                else row.append("\n"); // typed: the command ends its line
              };
              type();
            } else {
              append(`${line.s}\n`);
            }
            follow();
          }, at),
        );
      }
    };
    // run.data.js (written by scripts/demo-static.ts from run.json) sets the same session as a script, so the
    // replay plays from a page opened from disk too, where fetch is refused.
    const given = window.FleetCommandDemoRun;
    (given ? Promise.resolve(given) : fetch(url).then((r) => r.json()))
      .then((j) => {
        run = j;
        if (reduced()) return; // the whole session stays on show
        if (bar) bar.hidden = false;
        play();
      })
      .catch(() => {
        /* the static copy is still there */
      });
    const replay = root.querySelector("[data-demo-replay]");
    const all = root.querySelector("[data-demo-all]");
    if (replay) replay.addEventListener("click", play);
    if (all) all.addEventListener("click", showAll);
    // A change of the setting while the page is open: show everything at once when it is turned on.
    window
      .matchMedia("(prefers-reduced-motion: reduce)")
      .addEventListener("change", (e) => {
        if (e.matches) showAll();
      });
  }

  function mountVideo(fig) {
    const video = fig.querySelector("video");
    if (!video) return;
    video.muted = true;
    video.autoplay = false;
    video.removeAttribute("autoplay");
    if (reduced()) video.pause();
    const cues = [...fig.querySelectorAll("[data-cue-start]")];
    const mark = () => {
      const t = video.currentTime;
      for (const el of cues) {
        const on =
          t >= Number(el.getAttribute("data-cue-start")) &&
          t < Number(el.getAttribute("data-cue-end"));
        el.classList.toggle("is-now", on);
        if (on) el.setAttribute("aria-current", "true");
        else el.removeAttribute("aria-current");
      }
    };
    video.addEventListener("timeupdate", mark);
    video.addEventListener("seeked", mark);
    video.addEventListener("play", () => {
      // Under reduced motion only a press on the player's own play button starts it.
      if (reduced() && !video.dataset.userPlay) video.pause();
    });
    video.addEventListener("click", () => {
      video.dataset.userPlay = "1";
    });
    video.addEventListener("keydown", () => {
      video.dataset.userPlay = "1";
    });
  }

  const start = () => {
    for (const el of document.querySelectorAll("[data-demo-run]"))
      mountTerminal(el);
    for (const el of document.querySelectorAll(".demo-video"))
      mountVideo(el);
  };
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", start);
  else start();
})();
