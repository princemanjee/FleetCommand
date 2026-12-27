#!/bin/sh
# The live store's server under a lease (task P27.SS1.SH2.T2). Used only for a store that has a backup.
#
# active:  every feed and window may sign in (/etc/nats/nats.conf)
# standby: only the two keepers may, so the copy goes on and nobody else writes (the same file with users/standby.conf)
#
# /guard/lease, written by fleetctl:  1 <boot id> <until> <term>   the server is active until that moment and no longer
# /guard/tick, written here:          <boot id> <now> <mode> <term>
# Both times are hundredths of a second of /proc/uptime. So a store whose fleetctl is dead or frozen goes to standby by
# itself, and the change of server ends every connection the old one had.
set -u
dir=/guard
read -r boot </proc/sys/kernel/random/boot_id
sed 's#users/users.conf#users/standby.conf#' /etc/nats/nats.conf >/etc/nats/standby.conf

mode=none
term=0
pid=

end_server() {
  [ -n "$pid" ] || return 0
  kill -TERM "$pid" 2>/dev/null
  n=0
  while kill -0 "$pid" 2>/dev/null && [ "$n" -lt 10 ]; do
    sleep 0.1
    n=$((n + 1))
  done
  kill -KILL "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
  pid=
}
trap 'end_server; exit 0' TERM INT
# `fleetctl livestore join` has process 1 read the users again.
trap '[ -z "$pid" ] || kill -HUP "$pid"' HUP

while :; do
  read -r up _ </proc/uptime
  now=${up%.*}${up#*.}
  want=standby
  want_term=0
  if [ -r "$dir/lease" ] && read -r v lease_boot until lease_term <"$dir/lease"; then
    if [ "$v" = 1 ] && [ "$lease_boot" = "$boot" ] && [ "$now" -lt "$until" ]; then
      want=active
      want_term=$lease_term
    fi
  fi
  if [ "$want" != "$mode" ] || ! kill -0 "$pid" 2>/dev/null; then
    end_server
    file=standby.conf
    [ "$want" = active ] && file=nats.conf
    nats-server --config "/etc/nats/$file" &
    pid=$!
    mode=$want
  fi
  term=$want_term
  echo "$boot $now $mode $term" >"$dir/tick.new" && mv "$dir/tick.new" "$dir/tick"
  sleep 0.2
done
