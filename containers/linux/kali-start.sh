#!/bin/sh
# What fc-kali starts besides the rest of a FleetCommand Linux container (containers/linux/README.md): run as root by
# the entrypoint (fleet-start-extra) before the desktop. Runs again at every restart, so each step must work when its
# files are already there. A failure here is said and does not stop the container.
set -u
# Metasploit's database: PostgreSQL, then msfdb init once (the data and config are in the fc-kali-msf volumes).
service postgresql start >/dev/null 2>&1 || echo "PROBLEM: PostgreSQL did not start (Metasploit has no database)"
if [ ! -s /usr/share/metasploit-framework/config/database.yml ]; then
  msfdb init >/var/log/msfdb-init.log 2>&1 \
    || echo "PROBLEM: msfdb init failed (/var/log/msfdb-init.log); run 'sudo msfdb init' in the desktop"
fi
exit 0
