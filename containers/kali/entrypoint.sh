#!/bin/sh
# Start-up of the Kali desktop (containers/kali/README.md). Runs again at every restart, so each step
# must work when its files are already there.
set -eu
# A home volume starts empty: give it Kali's skeleton once.
if [ ! -e /home/kali/.zshrc ]; then
  cp -rn /etc/skel/. /home/kali/ 2>/dev/null || true
  chown -R kali:kali /home/kali
fi
# What the last run left in /tmp and /run (docker restart keeps them).
rm -f /tmp/.X*-lock /tmp/.X11-unix/X* /run/xrdp/*.pid /run/xrdp/xrdp*.pid 2>/dev/null || true
mkdir -p /run/xrdp && chown xrdp:xrdp /run/xrdp 2>/dev/null || true
# Metasploit's database: PostgreSQL, then msfdb init once (the data is in the msf volume).
service postgresql start
if [ ! -s /usr/share/metasploit-framework/config/database.yml ]; then
  msfdb init || echo "kali-entrypoint: msfdb init failed; run 'sudo msfdb init' in the desktop" >&2
fi
# xrdp's session manager, then xrdp in the foreground.
/usr/sbin/xrdp-sesman
exec /usr/sbin/xrdp --nodaemon
