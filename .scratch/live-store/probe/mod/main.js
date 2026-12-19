// livestore-probe: a throwaway Herdr mod for task P26.SS1.SH1.T1. Opened in the real
// window with `herdr-app do mod.open '{"name":"livestore-probe"}'`, it opens the
// window's own `websocket` module to the URL in target.json beside it, sends CONNECT
// and PING, waits for PONG, times 100 round trips, writes what happened to
// <app home>/livestore-probe-result.json and closes itself. Removed after the proof.
import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { appHome, checking, readTextFile, run, theme, writeTextFile } from "herdr";
import { WebSocket } from "websocket";
import { pingRounds, summarise } from "./natsping.js";

const now = () => (globalThis.performance?.now ? performance.now() : Date.now());

export default class Probe extends View {
  init(_p, cx) {
    this.line = "starting";
    if (checking()) return;
    cx.spawn(async (cx) => {
      // Never sit over the owner's window: everything below gives up after 20 s.
      const timeout = (what) =>
        new Promise((_, reject) => cx.timer.after(20000, () => reject(new Error(`${what} gave no answer in 20 s`))));
      const within = (p, what) => Promise.race([p, timeout(what)]);
      const out = { at: new Date().toISOString(), clock: globalThis.performance?.now ? "performance.now" : "Date.now" };
      try {
        const target = JSON.parse((await readTextFile(`${appHome()}/mods/livestore-probe/target.json`)) ?? "{}");
        out.url = target.url;
        // Optional side checks: does fetch (another TLS path) trust the same certificate?
        if (target.fetch) {
          try {
            const res = await within(fetch(target.fetch), "fetch");
            out.fetch = { url: target.fetch, status: res.status };
          } catch (e) {
            out.fetch = { url: target.fetch, error: String(e?.message ?? e) };
          }
        }
        const t0 = now();
        const socket = await within(WebSocket.connect(target.url), "WebSocket.connect");
        out.connect_ms = now() - t0;
        this.line = "connected; pinging";
        cx.notify();
        const r = await within(pingRounds(socket, { rounds: target.rounds ?? 100, now }), "nats-server");
        await socket.close();
        out.ok = true;
        out.server = { version: r.info.version, tls_required: r.info.tls_required ?? null };
        out.summary = summarise(r.samples);
        out.samples = r.samples;
        this.line = `PONG: median ${out.summary.median.toFixed(2)} ms, worst ${out.summary.worst.toFixed(2)} ms`;
      } catch (e) {
        out.ok = false;
        out.error = String(e?.message ?? e);
        this.line = `failed: ${out.error}`;
      }
      try {
        await writeTextFile(`${appHome()}/livestore-probe-result.json`, JSON.stringify(out, null, 1), null);
      } catch (e) {
        this.line += ` (result not written: ${e?.message ?? e})`;
      }
      cx.notify();
      await new Promise((r) => cx.timer.after(1500, r));
      run("mod.open", { name: "livestore-probe" }); // mod.open toggles: this closes the overlay
    });
  }

  render() {
    const t = theme();
    return v_flex()
      .size_full()
      .p(16)
      .gap(6)
      .bg(t.popover)
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Live store WebSocket probe"))
      .child(div().text_size(12).text_color(t.muted).child(this.line));
  }
}
