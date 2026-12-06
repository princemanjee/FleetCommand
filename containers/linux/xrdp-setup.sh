#!/bin/sh
# Settles xrdp for the full desktop (task P2.SS1.SH1.T69); run as root while an image is built, after
# the distribution's xrdp, xorgxrdp and Xfce packages are installed.
#   - port 3389 (the Guacamole container reaches it on the containers' own Docker network only);
#   - the session stays when the viewer disconnects, so the FleetCommand window and the owner's
#     programs are there at the next connection (sesman: KillDisconnected=false, no time limits);
#   - one session per user and colour depth, whatever the window size, so the session fleet-desktop
#     opens ahead is the one Guacamole reconnects to (Policy=UB);
#   - a session is Xfce, started with a session bus;
#   - xrdp's sign-in accepts any login (pam_permit): the port is on the private Docker network and
#     the account `fleet` has no password; the owner reaches it only through Guacamole's sign-in.
set -eu
ini=/etc/xrdp/xrdp.ini
sesman=/etc/xrdp/sesman.ini
sed -i -E 's/^port=.*/port=3389/' "$ini"
sed -i -E \
  -e 's/^;?Policy=.*/Policy=UB/' \
  -e 's/^;?KillDisconnected=.*/KillDisconnected=false/' \
  -e 's/^;?DisconnectedTimeLimit=.*/DisconnectedTimeLimit=0/' \
  -e 's/^;?IdleTimeLimit=.*/IdleTimeLimit=0/' \
  "$sesman"
cat >/etc/xrdp/startwm.sh <<'WM'
#!/bin/sh
# The session of the full desktop (xrdp-setup.sh).
export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin"
export XDG_CURRENT_DESKTOP=XFCE XDG_SESSION_DESKTOP=xfce
unset DBUS_SESSION_BUS_ADDRESS
exec dbus-launch --exit-with-session startxfce4
WM
chmod 755 /etc/xrdp/startwm.sh
cat >/etc/pam.d/xrdp-sesman <<'PAM'
auth     sufficient pam_permit.so
account  sufficient pam_permit.so
session  sufficient pam_permit.so
password sufficient pam_permit.so
PAM
