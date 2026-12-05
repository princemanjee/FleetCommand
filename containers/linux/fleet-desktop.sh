#!/bin/sh
# The desktop in a FleetCommand Linux container (containers/linux/README.md, task P2.SS1.SH1.T69).
# Runs as the `fleet` user, started by the entrypoint:
#
#   fleet-desktop          serve the desktop and keep the FleetCommand window open (the entrypoint)
#   fleet-desktop window   open the FleetCommand window now if it is not open (what linux:desktops asks)
#
# The desktop is an Xfce session on TigerVNC's X server (Xvnc), display :0, VNC port 5900. That port
# is never published on the Mac: only the Guacamole container on the same Docker network reaches it
# (containers/guacamole/), and the owner reaches Guacamole. So the VNC server asks no password.
# The FleetCommand window is the Herdr app the Linux installer put in ~/.local/bin, switched to the
# FleetView layout; when it closes or crashes it is opened again within 15 seconds.
set -u

export DISPLAY=:0
export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin"
state="$HOME/.local/state/fleetcommand"
mkdir -p "$state"
app="$HOME/.local/bin/herdr-app"

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

window_open() { pgrep -u "$(id -u)" -x herdr-app >/dev/null 2>&1; }

# Open the window (when the installer has put the app in place) and show FleetView in it.
window() {
  [ -x "$app" ] || { say "window: no Herdr app yet (fleet-install has not finished)"; return 1; }
  if ! window_open; then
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
  # The first-run welcome dialog covers the pages; close it.
  if "$app" status 2>/dev/null | grep -q 'frame-welcome'; then
    "$app" do overlay.close >/dev/null 2>&1 || true
  fi
  return 0
}

desktop() {
  say "desktop: Xvnc on :0, VNC port 5900"
  Xvnc :0 -geometry "${FLEET_DESKTOP_SIZE:-1600x1000}" -depth 24 -rfbport 5900 \
    -SecurityTypes None -localhost=0 -AlwaysShared -desktop "$(hostname)" \
    >>"$state/xvnc.log" 2>&1 &
  tries=0
  until [ -e /tmp/.X11-unix/X0 ]; do
    tries=$((tries + 1))
    [ "$tries" -ge 30 ] && { say "desktop: PROBLEM: Xvnc did not start (see $state/xvnc.log)"; break; }
    sleep 1
  done
  say "desktop: Xfce session"
  nohup dbus-launch --exit-with-session startxfce4 >>"$state/xfce.log" 2>&1 &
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
