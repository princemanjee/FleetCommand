#!/bin/bash
# Bring every container back on a fresh Docker disk from this folder's backups.
# Stages (run one with ./restore.sh <stage>, or all in order with ./restore.sh all):
#   images     docker load every archive, then check each image ID matches the record
#   volumes    recreate and refill every volume (restore-volumes.sh)
#   create     compose up --no-start for each project in compose/, docker create for the
#              stand-alone containers (run/<name>.sh), then copy back the saved
#              writable-layer files (rwlayers/<name>.tar) before anything starts
#   start      start every container that was running in inspect/ps-before.txt
set -euo pipefail
R="$(cd "$(dirname "$0")" && pwd)"
cd "$R"
stage="${1:-all}"

images() {
  while IFS=$'\t' read -r ref id f; do
    docker load -i "$f" >/dev/null
    got=$(docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null || true)
    if [ "$got" != "$id" ]; then echo "FAIL image $ref: want $id got ${got:-missing}"; exit 1; fi
    echo "OK image $ref"
  done < images/map.tsv
}

volumes() { ./restore-volumes.sh; }

networks() {
  # every recorded user network (not Docker's own, not extension ones), same subnet and labels,
  # made before any project so a project that joins another project's network finds it
  for f in inspect/network-*.json; do
    n=$(jq -r '.[0].Name' "$f")
    case "$n" in bridge|host|none|*desktop-extension*) continue ;; esac
    docker network inspect "$n" >/dev/null 2>&1 && continue
    args=(--driver "$(jq -r '.[0].Driver' "$f")")
    while IFS= read -r l; do [ -n "$l" ] && args+=(--label "$l"); done < <(jq -r '.[0].Labels // {} | to_entries[] | "\(.key)=\(.value)"' "$f")
    while IFS= read -r s; do [ -n "$s" ] && args+=(--subnet "$s"); done < <(jq -r '.[0].IPAM.Config // [] | .[].Subnet // empty' "$f")
    while IFS= read -r g; do [ -n "$g" ] && args+=(--gateway "$g"); done < <(jq -r '.[0].IPAM.Config // [] | .[].Gateway // empty' "$f")
    [ "$(jq -r '.[0].Internal' "$f")" = true ] && args+=(--internal)
    [ "$(jq -r '.[0].Attachable' "$f")" = true ] && args+=(--attachable)
    docker network create "${args[@]}" "$n" >/dev/null
    echo "OK network $n"
  done
}

create() {
  networks
  for p in compose/*/; do
    proj=$(basename "$p")
    docker compose -p "$proj" -f "$p/compose.yaml" up --no-start
  done
  for f in inspect/container-*.json; do
    name=$(jq -r '.[0].Name | ltrimstr("/")' "$f")
    if ! docker container inspect "$name" >/dev/null 2>&1; then
      "run/$name.sh"
    fi
  done
  for t in rwlayers/*.tar; do
    [ -e "$t" ] || continue
    name=$(basename "$t" .tar)
    docker cp -a - "$name:/" < "$t"
    echo "OK writable layer files copied into $name"
  done
}

start() {
  # compose projects: start the services that were running, in depends_on order, never recreating
  for p in compose/*/; do
    proj=$(basename "$p")
    svcs=()
    while IFS=$'\t' read -r name image status; do
      case "$status" in Up*) ;; *) continue ;; esac
      sp=$(jq -r '.[0].Config.Labels["com.docker.compose.project"] // ""' "inspect/container-$name.json")
      [ "$sp" = "$proj" ] && svcs+=("$(jq -r '.[0].Config.Labels["com.docker.compose.service"]' "inspect/container-$name.json")")
    done < inspect/ps-before.txt
    [ ${#svcs[@]} -gt 0 ] && docker compose -p "$proj" -f "$p/compose.yaml" up -d --no-recreate --no-deps "${svcs[@]}"
  done
  # stand-alone containers
  while IFS=$'\t' read -r name image status; do
    sp=$(jq -r '.[0].Config.Labels["com.docker.compose.project"] // ""' "inspect/container-$name.json")
    [ -n "$sp" ] && continue
    case "$status" in
      Up*) docker start "$name" >/dev/null && echo "started $name" ;;
      *) echo "left $name stopped (was: $status)" ;;
    esac
  done < inspect/ps-before.txt
}

case "$stage" in
  images|volumes|create|start) "$stage" ;;
  all) images && volumes && create && start ;;
  *) echo "unknown stage $stage"; exit 2 ;;
esac
