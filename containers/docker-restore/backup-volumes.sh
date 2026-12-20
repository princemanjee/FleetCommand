#!/bin/bash
# Tar every docker volume into volumes/<name>.tar and check each archive is complete.
# Run with the containers that use the volumes stopped.
# Check: entry count and byte total inside the volume equal those in the archive.
set -uo pipefail
R="$(cd "$(dirname "$0")" && pwd)"
IMG="fleetcommand/linux-debian:latest"   # already local; has GNU tar and find
mkdir -p "$R/volumes"
fail=0
LOG="$R/logs/volumes.log"
if [ $# -gt 0 ]; then LIST="$*"; LOG="$R/logs/volumes-trial.log"; else LIST="$(cat "$R/inspect/volumes.txt")"; fi
: > "$LOG"
for v in $LIST; do
  out="$R/volumes/$v.tar"
  docker run --rm --network none --user 0 --entrypoint bash \
    --mount "type=volume,source=$v,target=/v,readonly" \
    --mount "type=bind,source=$R/volumes,target=/out" "$IMG" -c '
      set -euo pipefail
      cd /v
      tar --numeric-owner --xattrs --acls -cpf "/out/$1.tar" .
      # sockets are not archived (tar cannot hold them); hard-linked data is stored once
      want_n=$(find . ! -type s | wc -l)
      want_b=$(find . -type f -printf "%i %s\n" | sort -u | awk "{s+=\$2} END {print s+0}")
      got_n=$(tar -tf "/out/$1.tar" | wc -l)
      got_b=$(tar -tvf "/out/$1.tar" | awk "substr(\$1,1,1)==\"-\" {s+=\$3} END {print s+0}")
      echo "$want_n $want_b $got_n $got_b"
      [ "$want_n" = "$got_n" ] && [ "$want_b" = "$got_b" ]' _ "$v" > "$R/logs/vol-$v.check" 2>&1
  rc=$?
  read wn wb gn gb < <(tail -1 "$R/logs/vol-$v.check")
  if [ $rc -eq 0 ]; then st=OK; else st=FAIL; fail=1; fi
  echo -e "$st\t$v\tentries $wn/$gn\tbytes $wb/$gb" | tee -a "$LOG"
done
exit $fail
