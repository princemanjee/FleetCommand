#!/bin/sh
# The desktop in a FleetCommand Linux container (containers/linux/README.md, task P2.SS1.SH1.T69).
# Runs as the `fleet` user, started by the entrypoint:
#
#   fleet-desktop          serve the desktop and keep the FleetCommand window open (the entrypoint)
#   fleet-desktop window   open the FleetCommand window now if it is not open (what linux:desktops asks)
#
# Two kinds of desktop (FLEET_DESKTOP_KIND, set by the image):
#   xfce    (default) an Xfce session on TigerVNC's X server (Xvnc), display :0, VNC port 5900
#   weston  Weston, a Wayland desktop, served over RDP on port 3389, with Xwayland as display :0
#           (Rocky 10, which has no X server to serve over VNC)
# The port is never published on the Mac: only the Guacamole container on the same Docker network
# reaches it (containers/guacamole/), and the owner reaches Guacamole. So neither asks a password.
# The FleetCommand window is the Herdr app the Linux installer put in ~/.local/bin, switched to the
# FleetView layout, with its first-run welcome marked finished, on display :0 in both kinds; when it closes or crashes it is opened again within
# 15 seconds.
set -u

export DISPLAY=:0
export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin"
state="$HOME/.local/state/fleetcommand"
mkdir -p "$state"
app="$HOME/.local/bin/herdr-app"
kind="${FLEET_DESKTOP_KIND:-xfce}"

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

window_open() { pgrep -u "$(id -u)" -x herdr-app >/dev/null 2>&1; }

# The Herdr app's first-run welcome covers the pages, and a closed one comes back at the next start;
# finishing it is recorded in its shared.json as "frame.welcomed", so that is set before it opens.
welcomed() {
  HERDR_SHARED="$HOME/.config/herdr-app/shared.json" bun -e '
    const fs = require("node:fs");
    const p = process.env.HERDR_SHARED;
    let j = {};
    try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch {}
    if (j["frame.welcomed"] !== "finished") {
      j["frame.welcomed"] = "finished";
      fs.mkdirSync(require("node:path").dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify(j));
    }' >/dev/null 2>&1 || true
}

# Open the window (when the installer has put the app in place) and show FleetView in it.
window() {
  [ -x "$app" ] || { say "window: no Herdr app yet (fleet-install has not finished)"; return 1; }
  if ! window_open; then
    welcomed
    say "window: opening the Herdr app"
    nohup "$app" >>"$state/window.log" 2>&1 &
  fi
  # The app answers its own commands once the window is up.
  tries=0
  until "$app" status >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -ge 60 ] && { say "window: the Herdr app did not answer in 2 minutes"; return 1; }
    sleep 2
  done
  if ! "$app" status 2>/dev/null | grep -q '"layout": *"fleet-view"'; then
    "$app" do layout.switch --name fleet-view >/dev/null 2>&1 && say "window: FleetView layout on"
  fi
  return 0
}

# Wait up to 30 seconds for display :0's socket.
wait_display() {
  tries=0
  until [ -e /tmp/.X11-unix/X0 ]; do
    tries=$((tries + 1))
    [ "$tries" -ge 30 ] && { say "desktop: PROBLEM: display :0 did not start ($1)"; return 1; }
    sleep 1
  done
}

xfce() {
  say "desktop: Xfce on Xvnc, display :0, VNC port 5900"
  Xvnc :0 -geometry "${FLEET_DESKTOP_SIZE:-1600x1000}" -depth 24 -rfbport 5900 \
    -SecurityTypes None -localhost=0 -AlwaysShared -desktop "$(hostname)" \
    >>"$state/xvnc.log" 2>&1 &
  wait_display "see $state/xvnc.log" || true
  nohup dbus-launch --exit-with-session startxfce4 >>"$state/xfce.log" 2>&1 &
}

weston_desktop() {
  say "desktop: Weston over RDP, port 3389, Xwayland as display :0"
  # Weston's own runtime folder, for it alone: the window keeps the usual environment, so it finds
  # herdr-core where the core started.
  run="/tmp/weston-$(id -u)"
  mkdir -p -m 700 "$run"
  tls="$state/rdp"
  if [ ! -s "$tls/cert.pem" ]; then
    mkdir -p -m 700 "$tls"
    openssl req -x509 -newkey rsa:2048 -nodes -keyout "$tls/key.pem" -out "$tls/cert.pem" \
      -days 3650 -subj "/CN=$(hostname)" >/dev/null 2>&1
  fi
  size="${FLEET_DESKTOP_SIZE:-1600x1000}"
  XDG_RUNTIME_DIR="$run" nohup weston --backend=rdp --port=3389 \
    --rdp-tls-cert="$tls/cert.pem" --rdp-tls-key="$tls/key.pem" \
    --width="${size%x*}" --height="${size#*x}" --xwayland >>"$state/weston.log" 2>&1 &
  # Weston starts Xwayland at the first X client; the window is that client.
  sleep 3
}

desktop() {
  case "$kind" in
    weston) weston_desktop ;;
    *) xfce ;;
  esac
  while :; do
    window_open || window >>"$state/desktop.log" 2>&1 || true
    sleep 15
  done
}

case "${1:-}" in
  "") desktop ;;
  window) window ;;
  *)
    echo "Usage: fleet-desktop [window]" >&2
    exit 2
    ;;
esac
