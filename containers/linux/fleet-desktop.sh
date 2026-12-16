#!/bin/sh
# The desktop in a FleetCommand Linux container (containers/linux/README.md, task P2.SS1.SH1.T69).
# Runs as the `fleet` user, started by the entrypoint:
#
#   fleet-desktop          serve the desktop and keep the FleetCommand window open (the entrypoint)
#   fleet-desktop window   open the FleetCommand window now if it is not open (what linux:desktops asks)
#   fleet-desktop display  print the display the window is on (:0, or the xrdp session's)
#
# Two modes (FLEET_DESKTOP_MODE, set by the image's build argument DESKTOP): "window" (default) is
# the FleetCommand window alone on a plain desktop; "full" is Xfce with a browser, file manager and
# editor over xrdp, started by the entrypoint (as root); fleet-desktop opens its session ahead
# (xrdp-sesrun) so the window is there before anyone connects, and the session stays when the viewer
# leaves. Rocky has no Xfce or X server, so its full desktop is Weston with the programs in it.
# Kinds of desktop (FLEET_DESKTOP_KIND, set by the image):
#   xfce    (default) an Xfce session on TigerVNC's X server (Xvnc), display :0, VNC port 5900
#   weston  Weston, a Wayland desktop, served over RDP on port 3389, with Xwayland as display :0
#           (Rocky 10, which has no X server to serve over VNC)
# The port is never published on the Mac: only the Guacamole container on the same Docker network
# reaches it (containers/guacamole/), and the owner reaches Guacamole. So neither asks a password.
# The FleetCommand window is the Herdr app the Linux installer put in ~/.local/bin, switched to the
# FleetView layout, with its first-run welcome marked finished, on display :0 in both kinds; when it closes or crashes it is opened again within
# 15 seconds, and so is the display server (Xvnc or Weston) when it stops.
set -u

export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin"
state="$HOME/.local/state/fleetcommand"
mkdir -p "$state"
app="$HOME/.local/bin/herdr-app"
kind="${FLEET_DESKTOP_KIND:-xfce}"
mode="${FLEET_DESKTOP_MODE:-window}"
[ "$mode" = full ] && [ "$kind" = xfce ] && command -v xrdp-sesrun >/dev/null 2>&1 && kind=xrdp

# The display the window is on: :0 for Xvnc and Xwayland, the lowest xrdp session (:10 up) for xrdp.
pick_display() {
  if [ "$kind" = xrdp ]; then
    d=$(ls /tmp/.X11-unix 2>/dev/null | sed -n 's/^X\(1[0-9]\|[2-9][0-9]\)$/\1/p' | sort -n | head -1)
    [ -n "$d" ] && { echo ":$d"; return; }
  fi
  echo ":0"
}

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
  if [ "$kind" = xrdp ]; then ensure_session || return 1; fi
  DISPLAY=$(pick_display)
  export DISPLAY
  was_open=0
  if window_open; then
    was_open=1
  else
    welcomed
    say "window: opening the Herdr app"
    nohup "$app" >>"$state/window.log" 2>&1 &
  fi
  # The app answers its own commands once the window is up. Bound each status call so a hung
  # window does not wedge the loop; an already-open window that does not answer is restarted once.
  tries=0
  until timeout 30 "$app" status >/dev/null 2>&1; do
    tries=$((tries + 1))
    if [ "$was_open" -eq 1 ]; then
      was_open=0
      say "window: the Herdr app did not answer; restarting it"
      pkill -u "$(id -u)" -x herdr-app >/dev/null 2>&1 || true
      sleep 2
      welcomed
      nohup "$app" >>"$state/window.log" 2>&1 &
      continue
    fi
    [ "$tries" -ge 60 ] && { say "window: the Herdr app did not answer in 2 minutes"; return 1; }
    sleep 2
  done
  if ! timeout 30 "$app" status 2>/dev/null | grep -q '"layout": *"fleet-view"'; then
    timeout 30 "$app" do layout.switch --name fleet-view >/dev/null 2>&1 && say "window: FleetView layout on"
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
  # The full desktop's programs, as launchers on Weston's panel.
  if [ "$mode" = full ]; then
    mkdir -p "$HOME/.config"
    {
      echo "[shell]"; echo "panel-position=top"
      # Weston's launchers take PNG icons only (the programs' own are SVG): Firefox's, and Weston's.
      for p in "firefox:/usr/share/icons/hicolor/48x48/apps/firefox.png" \
               "nautilus:/usr/share/weston/home.png" \
               "gnome-text-editor:/usr/share/weston/icon_editor.png"; do
        cmd="${p%%:*}"; icon="${p#*:}"
        printf '[launcher]\npath=/usr/bin/%s\nicon=%s\n\n' "$cmd" "$icon"
      done
    } >"$HOME/.config/weston.ini"
  fi
  # No idle blanking or lock: left alone, Weston turns the screen off and asks to "Unlock your desktop".
  XDG_RUNTIME_DIR="$run" nohup weston --backend=rdp --port=3389 --idle-time=0 \
    --rdp-tls-cert="$tls/cert.pem" --rdp-tls-key="$tls/key.pem" \
    --width="${size%x*}" --height="${size#*x}" --xwayland >>"$state/weston.log" 2>&1 &
  # Weston starts Xwayland at the first X client; the window is that client.
  sleep 3
}

# xrdp: the session the owner will find is opened ahead, as the viewer would open it.
ensure_session() {
  [ "$(pick_display)" != ":0" ] && return 0
  tries=0
  until [ -S /run/xrdp/sockdir/sesman.socket ] || [ -S /run/xrdp/sesman.socket ]; do
    tries=$((tries + 1))
    [ "$tries" -ge 30 ] && { say "desktop: PROBLEM: xrdp-sesman did not answer"; return 1; }
    sleep 1
  done
  say "desktop: opening the xrdp session"
  size="${FLEET_DESKTOP_SIZE:-1600x1000}"
  # -p is for testing only, and is no secret here: xrdp's sign-in accepts any login (xrdp-setup.sh).
  xrdp-sesrun -g "$size" -b 24 -p x "$(id -un)" >>"$state/xrdp.log" 2>&1 || true
  tries=0
  while [ "$(pick_display)" = ":0" ]; do
    tries=$((tries + 1))
    [ "$tries" -ge 30 ] && { say "desktop: PROBLEM: the xrdp session did not start"; return 1; }
    sleep 1
  done
}

# Whether this user's display server runs. xrdp's runs as root, started by the entrypoint.
display_up() {
  case "$kind" in
    weston) pgrep -u "$(id -u)" -x weston >/dev/null 2>&1 ;;
    xrdp) return 0 ;;
    *) pgrep -u "$(id -u)" -x Xvnc >/dev/null 2>&1 ;;
  esac
}

start_display() {
  case "$kind" in
    weston) weston_desktop ;;
    xrdp) say "desktop: Xfce over xrdp, port 3389 (full desktop)" ;;
    *) xfce ;;
  esac
}

desktop() {
  start_display
  while :; do
    # A display server that stopped (Xvnc under the Mac's amd64 emulation can fail as it starts) is
    # started again, over the lock and socket it left, which no live process holds (task P4.SS1.SH1.T14).
    if ! display_up; then
      say "desktop: PROBLEM: the display server stopped; starting it again"
      pkill -u "$(id -u)" -x herdr-app >/dev/null 2>&1 || true
      rm -f /tmp/.X0-lock /tmp/.X11-unix/X0 /tmp/weston-"$(id -u)"/wayland-* 2>/dev/null || true
      start_display
    fi
    window_open || window >>"$state/desktop.log" 2>&1 || true
    sleep 15
  done
}

case "${1:-}" in
  "") desktop ;;
  window) window ;;
  display) pick_display ;;
  *)
    echo "Usage: fleet-desktop [window|display]" >&2
    exit 2
    ;;
esac
