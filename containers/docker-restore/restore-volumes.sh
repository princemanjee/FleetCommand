#!/bin/bash
# Recreate every volume (same name, labels, driver options) and untar its archive into it.
# Check: entry count and byte total after restore equal those recorded at backup time.
set -uo pipefail
R="$(cd "$(dirname "$0")" && pwd)"
IMG="fleetcommand/linux-debian:latest"
fail=0
LOG="$R/logs/volumes-restore.log"
if [ $# -gt 0 ]; then LIST="$*"; else LIST="$(cat "$R/inspect/volumes.txt")"; fi
: > "$LOG"
for v in $LIST; do
  args=()
  while IFS= read -r l; do [ -n "$l" ] && args+=(--label "$l"); done < <(jq -r '.[0].Labels // {} | to_entries[] | "\(.key)=\(.value)"' "$R/inspect/volume-$v.json")
  while IFS= read -r o; do [ -n "$o" ] && args+=(--opt "$o"); done < <(jq -r '.[0].Options // {} | to_entries[] | "\(.key)=\(.value)"' "$R/inspect/volume-$v.json")
  drv=$(jq -r '.[0].Driver' "$R/inspect/volume-$v.json")
  if docker volume inspect "$v" >/dev/null 2>&1; then
    echo "volume $v already exists; refusing to overwrite" | tee -a "$LOG"; fail=1; continue
  fi
  docker volume create --driver "$drv" ${args[@]+"${args[@]}"} "$v" >/dev/null || { echo -e "FAIL\t$v\tcreate" | tee -a "$LOG"; fail=1; continue; }
  read wn wb _ _ < <(tail -1 "$R/logs/vol-$v.check")
  docker run --rm --network none --user 0 --entrypoint bash \
    --mount "type=volume,source=$v,target=/v" \
    --mount "type=bind,source=$R/volumes,target=/in,readonly" "$IMG" -c '
      set -euo pipefail
      cd /v
      tar --numeric-owner --xattrs --acls --same-owner -xpf "/in/$1.tar"
      n=$(find . ! -type s | wc -l)
      b=$(find . -type f -printf "%i %s\n" | sort -u | awk "{s+=\$2} END {print s+0}")
      echo "$n $b"
      [ "$n" = "$2" ] && [ "$b" = "$3" ]' _ "$v" "$wn" "$wb" > "$R/logs/volr-$v.check" 2>&1
  rc=$?
  read gn gb < <(tail -1 "$R/logs/volr-$v.check")
  if [ $rc -eq 0 ]; then st=OK; else st=FAIL; fail=1; fi
  echo -e "$st\t$v\tentries $wn/$gn\tbytes $wb/$gb" | tee -a "$LOG"
done
exit $fail
