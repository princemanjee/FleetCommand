#!/bin/sh
# Start-up for every FleetCommand Linux container (containers/linux/README.md). Runs as root:
# puts the SSH host key and the allowed public keys in place, starts herdr-core and the FleetCommand
# keeper and the desktop for the `fleet` user, then runs sshd in the foreground. The keeper (fleet-install) installs
# FleetCommand with the published Linux installer at first start, catches up at every start, and
# again whenever the Mac's main moves. No sign-in or private key is ever put in the container;
# Commanders on the PC and the Mac reach it over SSH.
set -eu

# Every step here runs again at each restart, over what the last run left in the container layer and
# the home volume, so each one must work when its files are already there
# (test/linux-entrypoint.test.ts runs this twice).

# SSH host key: the one kept on the Mac (so it stays the same across rebuilds), else the one this
# container already has, else a new one.
if [ -f /run/fleet/host-key/ssh_host_ed25519_key ]; then
  cp /run/fleet/host-key/ssh_host_ed25519_key /etc/ssh/fleet_host_ed25519_key
elif [ ! -s /etc/ssh/fleet_host_ed25519_key ]; then
  rm -f /etc/ssh/fleet_host_ed25519_key
  ssh-keygen -q -t ed25519 -N "" -f /etc/ssh/fleet_host_ed25519_key
fi
chmod 600 /etc/ssh/fleet_host_ed25519_key

# Allowed public keys, read from the Mac at start-up.
install -d -m 700 -o fleet -g fleet /home/fleet/.ssh
if [ -f /run/fleet/authorized_keys ]; then
  install -m 600 -o fleet -g fleet /run/fleet/authorized_keys /home/fleet/.ssh/authorized_keys
fi

# A restart cuts off an install and leaves its lock in the home volume, where another program may
# now have the process number it names. Nothing of `fleet`'s runs yet, so no install holds it.
rm -rf /home/fleet/.local/state/fleetcommand/install.lock

# A `docker restart` (or the Mac's) keeps /tmp and /run in the container layer, so the desktop's
# locks, sockets and pid files from the last run are still there, naming processes that are gone:
# xrdp will not start over its pid file, Xvnc will not take display :0 while .X0-lock is there (and
# Weston's Xwayland takes :1 instead, where the window does not look), and fleet-desktop takes a
# dead X10 socket for an xrdp session that is open. Nothing of the desktop runs yet, so none is live
# (task P4.SS1.SH1.T14).
rm -rf /tmp/.X*-lock /tmp/.X11-unix/X* /tmp/weston-*/wayland-* /run/xrdp /var/run/xrdp
rm -f /run/xrdp*.pid /var/run/xrdp*.pid

# The key this container reaches the rest of the fleet with, through the Mac (scripts/linux-fleet-join.ts):
# the folder is mounted read-only and the key must belong to `fleet` to be used. Only what the Mac's
# relay allows is reachable with it.
if [ -f /run/fleet/mac/key ]; then
  install -d -m 700 -o fleet -g fleet /home/fleet/.ssh/mac
  for f in key via.sh known_hosts; do
    [ -f "/run/fleet/mac/$f" ] && install -m 600 -o fleet -g fleet "/run/fleet/mac/$f" "/home/fleet/.ssh/mac/$f"
  done
fi

# The build slots the seven containers share (fleet-install.sh): any a stopped run of this container left
# held are freed, and the folder is open to `fleet`.
if [ -d /run/fleet-slots ]; then
  chmod 1777 /run/fleet-slots
  for d in /run/fleet-slots/slot.*; do
    if [ -d "$d" ] && [ "$(cat "$d/owner" 2>/dev/null)" = "$(hostname)" ]; then rm -rf "$d"; fi
  done
fi

# Where the Linux installer puts programs for the `fleet` user: fleetctl, Herdr's app and Claude
# Code, Codex and Antigravity in ~/.local/bin, OpenCode in ~/.opencode/bin.
FLEET_PATH=/home/fleet/.local/bin:/home/fleet/.opencode/bin:/home/fleet/.bun/bin:/usr/local/bin:/usr/bin:/bin

# herdr-core for the `fleet` user, so the container is a running Sector from the start: this
# Mac's core joins it with `hc machine add` (bun run linux:containers). Nothing is signed in.
# Its PATH holds where the installer puts fleetctl and the agent programs, so the programs it
# starts (spawns) find them by name.
su -s /bin/sh fleet -c "PATH=$FLEET_PATH; export PATH; exec /usr/local/bin/hc server start" >/dev/null 2>&1 \
  || echo "PROBLEM: herdr-core did not start; hc starts it at the first connection"

# FleetCommand, installed and kept current in the background (fleet-install), so sshd answers
# while it builds. Its one-line log: ~fleet/.local/state/fleetcommand/install.log.
su -s /bin/sh fleet -c "PATH=$FLEET_PATH; export PATH; mkdir -p ~/.local/state/fleetcommand \
  && exec /usr/local/bin/fleet-install --watch ${FLEET_CATCHUP_EVERY:-120} >>~/.local/state/fleetcommand/install.log 2>&1" &

# What one image starts besides, as root (fc-kali's kali-start.sh: PostgreSQL and Metasploit's database).
if [ -x /usr/local/bin/fleet-start-extra ]; then
  /usr/local/bin/fleet-start-extra || echo "PROBLEM: fleet-start-extra failed"
fi

# The desktop (fleet-desktop): Xfce on Xvnc, VNC port 5900 on the containers' own Docker network
# only, with the FleetCommand window kept open in it; Guacamole on the Mac serves it to the owner.
# FLEET_DESKTOP=off leaves it out.
if [ "${FLEET_DESKTOP:-on}" != off ] && [ -x /usr/local/bin/fleet-desktop ]; then
  mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix
  # The full desktop (DESKTOP=full at build, xrdp-setup.sh): xrdp and its session manager run as
  # root; fleet-desktop opens the session as `fleet`.
  if [ "${FLEET_DESKTOP_MODE:-window}" = full ] && command -v xrdp >/dev/null 2>&1; then
    mkdir -p /var/run/xrdp /run/xrdp
    xrdp-sesman >/var/log/xrdp-sesman.out 2>&1 || echo "PROBLEM: xrdp-sesman did not start"
    xrdp >/var/log/xrdp.out 2>&1 || echo "PROBLEM: xrdp did not start"
  fi
  su -s /bin/sh fleet -c "mkdir -p ~/.local/state/fleetcommand \
    && exec /usr/local/bin/fleet-desktop >>~/.local/state/fleetcommand/desktop.log 2>&1" &
fi

# Dropbear where OpenSSH's sshd cannot run (the emulated Arch container; see arch.Dockerfile):
# keys only (-s), no root (-w), the same host key converted to Dropbear's format.
if [ "${FLEET_SSHD:-openssh}" = dropbear ]; then
  mkdir -p /etc/dropbear
  # dropbearconvert will not write over the key it converted at the last start.
  rm -f /etc/dropbear/fleet_host_ed25519_key
  dropbearconvert openssh dropbear /etc/ssh/fleet_host_ed25519_key /etc/dropbear/fleet_host_ed25519_key >/dev/null
  exec /usr/bin/dropbear -F -E -s -w -p 22 -r /etc/dropbear/fleet_host_ed25519_key
fi

mkdir -p /run/sshd
exec /usr/sbin/sshd -D -e \
  -o HostKey=/etc/ssh/fleet_host_ed25519_key \
  -o UsePAM=no \
  -o PasswordAuthentication=no \
  -o KbdInteractiveAuthentication=no \
  -o PermitRootLogin=no \
  -o AllowUsers=fleet
