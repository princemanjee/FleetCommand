#!/bin/sh
# Settles xrdp for the full desktop (task P2.SS1.SH1.T69); run as root while an image is built, after
# the distribution's xrdp, xorgxrdp and Xfce packages are installed.
#   - xrdp listens on 3389 as shipped (the Guacamole container reaches it on the containers' own
#     Docker network only; nothing is published on the Mac);
#   - the session stays when the viewer disconnects, so the FleetCommand window and the owner's
#     programs are there at the next connection (sesman: KillDisconnected=false, no time limits);
#   - one session per user and colour depth, whatever the window size, so the session fleet-desktop
#     opens ahead is the one Guacamole reconnects to (Policy=UB);
#   - a session is Xfce, started with a session bus by /etc/xrdp/startwm.sh (the distributions name
#     their own default window manager, Fedora's a login shell that does something else);
#   - xrdp's sign-in accepts any login (pam_permit): the port is on the private Docker network and
#     the account `fleet` has no password; the owner reaches it only through Guacamole's sign-in.
set -eu
sesman=/etc/xrdp/sesman.ini
sed -i -E \
  -e 's/^;?Policy=.*/Policy=UB/' \
  -e 's/^;?KillDisconnected=.*/KillDisconnected=false/' \
  -e 's/^;?DisconnectedTimeLimit=.*/DisconnectedTimeLimit=0/' \
  -e 's/^;?IdleTimeLimit=.*/IdleTimeLimit=0/' \
  -e 's#^;?DefaultWindowManager=.*#DefaultWindowManager=/etc/xrdp/startwm.sh#' \
  -e 's/^;?EnableUserWindowManager=.*/EnableUserWindowManager=false/' \
  "$sesman"
cat >/etc/xrdp/startwm.sh <<'WM'
#!/bin/sh
# The session of the full desktop (xrdp-setup.sh).
export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin"
export XDG_CURRENT_DESKTOP=XFCE XDG_SESSION_DESKTOP=xfce
unset DBUS_SESSION_BUS_ADDRESS
# Sound: PipeWire with xrdp's module (pipewire-module-xrdp) where the image has it. It runs in a
# runtime folder of its own, so the rest of the session keeps the usual environment (herdr-core is
# found by where it started); programs reach it through PULSE_SERVER.
if command -v pipewire >/dev/null 2>&1; then
  RUN="/tmp/runtime-$(id -un)"
  mkdir -p -m 700 "$RUN"
  (
    export XDG_RUNTIME_DIR="$RUN"
    pipewire & sleep 1
    wireplumber & pipewire-pulse & sleep 2
    for s in /usr/libexec/pipewire-module-xrdp/load_pw_modules.sh; do [ -x "$s" ] && "$s"; done
  ) >/dev/null 2>&1 &
  export PULSE_SERVER="unix:$RUN/pulse/native"
fi
exec dbus-launch --exit-with-session startxfce4
WM
chmod 755 /etc/xrdp/startwm.sh
# xrdp drops to its own user and then reads its TLS key, /etc/xrdp/key.pem, a link to ssl-cert's snakeoil key,
# which only the ssl-cert group may read. Debian's package puts xrdp in that group; Kali's does not, so every
# sign-in failed ("Log in failed" in Guacamole; task P10.SS1.SH1.T119). Wherever both exist, xrdp is in it.
if getent group ssl-cert >/dev/null 2>&1 && id xrdp >/dev/null 2>&1; then
  usermod -a -G ssl-cert xrdp
fi
cat >/etc/pam.d/xrdp-sesman <<'PAM'
auth     sufficient pam_permit.so
account  sufficient pam_permit.so
session  sufficient pam_permit.so
password sufficient pam_permit.so
PAM
