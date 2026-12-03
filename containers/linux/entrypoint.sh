#!/bin/sh
# Start-up for every FleetCommand Linux container (containers/linux/README.md). Runs as root:
# puts the SSH host key and the allowed public keys in place, clones the repository for the
# `fleet` user the first time, then runs sshd in the foreground. No sign-in or private key is
# ever put in the container; Commanders on the PC and the Mac reach it over SSH.
set -eu

# SSH host key: the one kept on the Mac (so it stays the same across rebuilds), else a new one.
if [ -f /run/fleet/host-key/ssh_host_ed25519_key ]; then
  cp /run/fleet/host-key/ssh_host_ed25519_key /etc/ssh/fleet_host_ed25519_key
else
  ssh-keygen -q -t ed25519 -N "" -f /etc/ssh/fleet_host_ed25519_key
fi
chmod 600 /etc/ssh/fleet_host_ed25519_key

# Allowed public keys, read from the Mac at start-up.
install -d -m 700 -o fleet -g fleet /home/fleet/.ssh
if [ -f /run/fleet/authorized_keys ]; then
  install -m 600 -o fleet -g fleet /run/fleet/authorized_keys /home/fleet/.ssh/authorized_keys
fi

# The repository, cloned from the Mac's copy (mounted read-only) the first time.
if [ ! -d /home/fleet/FleetCommand/.git ] && [ -d /srv/fleetcommand.git ]; then
  echo "cloning the repository into /home/fleet/FleetCommand"
  su -s /bin/sh fleet -c 'git clone --quiet /srv/fleetcommand.git /home/fleet/FleetCommand' \
    && su -s /bin/sh fleet -c 'cd /home/fleet/FleetCommand && bun install --frozen-lockfile' \
    || echo "PROBLEM: the clone or bun install failed; sshd starts anyway"
fi

# herdr-core for the `fleet` user, so the container is a running Sector from the start: this
# Mac's core joins it with `hc machine add` (bun run linux:containers). Nothing is signed in.
su -s /bin/sh fleet -c '/usr/local/bin/hc server start' >/dev/null 2>&1 \
  || echo "PROBLEM: herdr-core did not start; hc starts it at the first connection"

# Dropbear where OpenSSH's sshd cannot run (the emulated Arch container; see arch.Dockerfile):
# keys only (-s), no root (-w), the same host key converted to Dropbear's format.
if [ "${FLEET_SSHD:-openssh}" = dropbear ]; then
  mkdir -p /etc/dropbear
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
