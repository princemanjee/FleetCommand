#!/bin/sh
# FleetCommand in a Linux container, installed the way a Linux user installs it
# (containers/linux/README.md). Runs as the `fleet` user.
#
#   fleet-install                 catch up now: install the Mac's main if it is not installed yet
#   fleet-install --watch <secs>  catch up now, then again every <secs> seconds (the entrypoint)
#
# So that seven containers do not swamp the Mac (task P10.SS1.SH1.T219: Docker's VM used 22 cores when all
# seven built at once right after a push), an update by --watch is paced three ways. The first install of a
# container, and a plain `fleet-install`, skip the first two.
#   settle    only once the Mac's main has stayed the same for FLEET_UPDATE_QUIET seconds (default 600)
#   spacing   at most one update per FLEET_UPDATE_MIN_GAP seconds (default 1800)
#   stagger   at most FLEET_UPDATE_SLOTS (default 2) updates build at once across all containers: each
#             takes a slot folder in FLEET_SLOTS_DIR, a volume the seven share; one that finds none waits
# and the installer runs under nice -n FLEET_UPDATE_NICE (default 19).
#
# The installer is the published one: scripts/install.sh from the Mac's main, run as the
# installation manual's Linux line runs it but with --clone: a published Linux release would
# otherwise be downloaded, and these machines run the test suite from the clone (T98). It clones the repository into
# ~/Documents/GitHub/FleetCommand (from the Mac's repository, mounted read-only, since nothing signs
# in to GitHub here), builds fleetctl and installs it to ~/.local/bin, with Herdr's app and core and
# the agent programs. Running it again pulls the clone and builds again, so when the Mac's main moves
# (FleetCommand lands) the next catch-up installs the new commit. Only one install runs at a time;
# a second one waits for it.
set -u

src="${FLEET_SOURCE_REPO:-/srv/fleetcommand.git}"
# What is installed is the ref refs/fleet/main of the mounted repository, which the Mac's watcher keeps at origin's
# main (task P10.SS1.SH1.T216). Never the Mac checkout's local main, and never the branch checked out there.
ref="${FLEET_SOURCE_REF:-refs/fleet/main}"
branch=main
dir="$HOME/Documents/GitHub/FleetCommand"
state="${FLEET_INSTALL_STATE:-$HOME/.local/state/fleetcommand}"
lock="$state/install.lock"
quiet="${FLEET_UPDATE_QUIET:-600}"
min_gap="${FLEET_UPDATE_MIN_GAP:-1800}"
slots_dir="${FLEET_SLOTS_DIR:-/run/fleet-slots}"
slots="${FLEET_UPDATE_SLOTS:-2}"
slot_stale_min="${FLEET_SLOT_STALE_MIN:-90}"
nice_level="${FLEET_UPDATE_NICE:-19}"
owner="${FLEET_SLOT_OWNER:-$(hostname)}"
mkdir -p "$state"

say() { printf '%s\n' "$*"; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
short() { printf '%s' "$1" | cut -c1-7; }

# The commit to install: refs/fleet/main, as the mounted repository has it now.
target() { git -C "$src" rev-parse --verify -q "$ref^{commit}"; }

up_to_date() {
  [ "$(cat "$state/installed-commit" 2>/dev/null)" = "$1" ] && [ -x "$HOME/.local/bin/fleetctl" ]
}

# Take the lock, waiting for an install already running; a lock whose process is gone is taken over.
take_lock() {
  waited=0
  while ! mkdir "$lock" 2>/dev/null; do
    pid=$(cat "$lock/pid" 2>/dev/null || true)
    if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then
      rm -rf "$lock"
      continue
    fi
    if [ "$waited" -ge 3600 ]; then
      say "fleet-install: another install has held $lock for an hour; giving up"
      return 1
    fi
    sleep 2
    waited=$((waited + 2))
  done
  echo $$ >"$lock/pid"
}

# Whether the Mac's main $1 has stayed the same for $quiet seconds and the last update was $min_gap or more
# seconds ago. The keeper notes when it first saw each commit; a newer one starts the wait again, so two
# pushes five minutes apart make one update.
gate() {
  now_s=$(date +%s)
  seen=$(cat "$state/main-seen" 2>/dev/null || true)
  if [ "${seen%% *}" = "$1" ]; then
    seen_at=${seen#* }
  else
    printf '%s %s\n' "$1" "$now_s" >"$state/main-seen"
    seen_at=$now_s
  fi
  [ $((now_s - seen_at)) -ge "$quiet" ] || return 1
  last=$(cat "$state/last-install-epoch" 2>/dev/null || echo 0)
  [ $((now_s - last)) -ge "$min_gap" ]
}

# Take one of the $slots build slots shared by all containers (a folder each in $slots_dir, naming its owner).
# A slot held by this container's earlier run, or untouched for $slot_stale_min minutes, is taken over.
# $1 = "wait" keeps trying for up to an hour; otherwise one pass.
slot=
take_slot() {
  [ "$slots" -gt 0 ] 2>/dev/null || return 0
  mkdir -p "$slots_dir" 2>/dev/null || return 0
  waited=0
  while :; do
    n=1
    while [ "$n" -le "$slots" ]; do
      s="$slots_dir/slot.$n"
      if [ -d "$s" ] && { [ "$(cat "$s/owner" 2>/dev/null)" = "$owner" ] || [ -n "$(find "$s" -maxdepth 0 -mmin "+$slot_stale_min" 2>/dev/null)" ]; }; then
        rm -rf "$s"
      fi
      if mkdir "$s" 2>/dev/null; then
        printf '%s\n' "$owner" >"$s/owner"
        slot="$s"
        return 0
      fi
      n=$((n + 1))
    done
    [ "${1:-}" = wait ] && [ "$waited" -lt 3600 ] || return 1
    sleep 5
    waited=$((waited + 5))
  done
}
release_slot() { [ -z "$slot" ] || rm -rf "$slot"; slot=; }

# The clone here is only ever a copy of the Mac's main. When its HEAD is not part of the Mac's main (the Mac's main
# was rewritten, or something committed in the clone), the installer's fast-forward pull fails every time and this
# container stays on its old fleetctl (task P10.SS1.SH1.T107: all six stayed on 0.7.3 from 8 Dec). What the clone
# had, its uncommitted changes included, is kept on a branch fleet-install/kept-<time>, and its main is set to the
# Mac's main ($1).
#
# The clone follows the ref, not whatever branch the mounted repository has checked out (its HEAD): the installer's
# `git clone` and `git pull --ff-only` would otherwise take that branch (fc-kali sat on feat/kali-desktop). So the
# keeper makes the clone itself (no checkout), points its `main` at the ref, and puts the clone on `main` at $1.
realign() {
  if [ ! -d "$dir/.git" ]; then
    mkdir -p "$(dirname "$dir")" &&
      git clone -q --no-checkout "$src" "$dir" 2>/dev/null || return 0
  fi
  git -C "$dir" config remote.origin.fetch "+$ref:refs/remotes/origin/$branch"
  git -C "$dir" config "branch.$branch.remote" origin
  git -C "$dir" config "branch.$branch.merge" "$ref"
  git -C "$dir" fetch -q origin "+$ref:refs/remotes/origin/$branch" 2>/dev/null || return 0
  head=$(git -C "$dir" rev-parse -q --verify HEAD 2>/dev/null) || head=
  if [ -z "$head" ]; then
    # A clone with nothing checked out yet.
    git -C "$dir" checkout -q -f -B "$branch" "$1" 2>/dev/null && git -C "$dir" branch -q -u "origin/$branch" "$branch" 2>/dev/null
    return 0
  fi
  on=$(git -C "$dir" symbolic-ref -q --short HEAD 2>/dev/null || true)
  if [ "$on" = "$branch" ] && git -C "$dir" merge-base --is-ancestor "$head" "$1" 2>/dev/null; then
    return 0
  fi
  keep="fleet-install/kept-$(date -u +%Y%m%d%H%M%S)"
  git -C "$dir" checkout -q -B "$keep" &&
    git -C "$dir" -c user.name=fleet-install -c user.email=fleet-install@localhost \
      commit -q -a --no-verify -m "fleet-install: what the clone had before it was set to the Mac's $branch" >/dev/null 2>&1
  if git -C "$dir" checkout -q -f -B "$branch" "$1" && git -C "$dir" branch -q -u "origin/$branch" "$branch" 2>/dev/null; then
    say "fleet-install: $(now) the clone was not part of the Mac's $branch; kept it on $keep and set $branch to $(short "$1")"
  else
    say "fleet-install: $(now) PROBLEM: the clone is not part of the Mac's $branch and could not be set to it"
  fi
}

# Install the Mac's main unless it is installed already. $1 = "quiet" says nothing when up to date.
# $2 = "watch" paces an update of an installed container (settle, spacing, a build slot); else it goes at once.
once() {
  mode="${2:-now}"
  want=$(target) || {
    say "fleet-install: PROBLEM: no $ref in $src (is the Mac's repository mounted, and is its watcher running?)"
    return 1
  }
  if up_to_date "$want"; then
    [ "${1:-}" = quiet ] || say "fleet-install: up to date at $(short "$want") (the Mac's $branch)"
    return 0
  fi
  if [ "$mode" = watch ] && [ -s "$state/installed-commit" ] && [ -x "$HOME/.local/bin/fleetctl" ]; then
    gate "$want" || return 0
  fi
  take_lock || return 1
  # Another install may have finished it while this one waited.
  want=$(target)
  if up_to_date "$want"; then
    rm -rf "$lock"
    [ "${1:-}" = quiet ] || say "fleet-install: up to date at $(short "$want") (the Mac's $branch)"
    return 0
  fi
  if [ "$mode" = watch ]; then
    take_slot || {
      rm -rf "$lock"
      if [ "$(cat "$state/slot-wait" 2>/dev/null)" != "$want" ]; then
        say "fleet-install: $(now) $(short "$want") is ready; waiting for a build slot ($slots at a time)"
        printf '%s\n' "$want" >"$state/slot-wait"
      fi
      return 0
    }
  else
    take_slot wait || {
      say "fleet-install: no build slot free after an hour; giving up"
      rm -rf "$lock"
      return 1
    }
  fi
  say "fleet-install: $(now) installing $(short "$want") from $ref (the Mac's $branch) with its scripts/install.sh"
  realign "$want"
  installer=$(mktemp)
  log="$state/last-install.log"
  code=0
  git -C "$src" show "$want:scripts/install.sh" >"$installer" || code=$?
  if [ "$code" = 0 ]; then
    FLEET_INSTALL_REPO_URL="$src" nice -n "$nice_level" sh "$installer" --clone </dev/null >"$log" 2>&1 || code=$?
  fi
  rm -f "$installer"
  if [ "$code" = 0 ]; then
    have=$(git -C "$dir" rev-parse HEAD 2>/dev/null || true)
    printf '%s\n' "$have" >"$state/installed-commit"
    # The clone's old place, kept as a link so `~/FleetCommand` still reaches it.
    [ -e "$HOME/FleetCommand" ] || [ -L "$HOME/FleetCommand" ] || ln -s "$dir" "$HOME/FleetCommand"
    say "fleet-install: $(now) installed $(short "$have"): $("$HOME/.local/bin/fleetctl" --version 2>&1)"
  else
    say "fleet-install: $(now) FAILED (exit $code); the installer's output is in $log:"
    tail -n 15 "$log" 2>/dev/null | sed 's/^/  /'
  fi
  printf '%s %s %s\n' "$(now)" "$(short "$want")" "$([ "$code" = 0 ] && echo installed || echo "failed $code")" >>"$state/history"
  date +%s >"$state/last-install-epoch"
  release_slot
  rm -rf "$lock"
  return "$code"
}

# Keep this container joined to the Mac's live store (task P30.SS1.SH1.T23): `livestore join --if-needed` does
# nothing while the join holds and the store answers, and joins again after a restart that lost it or an upgrade
# that replaced fleetctl. Inside a container fleetctl reaches the store at host.docker.internal (Docker's network),
# never at a Tailscale address. It asks the Mac for its two users through the Mac's relay (--hub). A failure is one
# log line per change, never a stop: the next pass tries again.
join_store() {
  [ -x "$HOME/.local/bin/fleetctl" ] || return 0
  [ "${FLEET_LIVESTORE:-on}" != off ] || return 0
  # The Mac's sector name in this container: the Mac writes it beside the relay key (/run/fleet/mac/mac-name).
  hub="${FLEET_LIVESTORE_HUB:-$(cat /run/fleet/mac/mac-name 2>/dev/null || echo macos)}"
  out=$("$HOME/.local/bin/fleetctl" livestore join --if-needed --hub "$hub" 2>&1) && code=0 || code=$?
  if [ -n "$out" ] || [ "$code" != 0 ]; then
    line=$(printf '%s' "$out" | tail -n 3 | tr '\n' ' ')
    if [ "$(cat "$state/livestore-last" 2>/dev/null)" != "$code $line" ]; then
      say "fleet-install: $(now) live store join (exit $code): $line"
      printf '%s\n' "$code $line" >"$state/livestore-last"
    fi
  else
    rm -f "$state/livestore-last"
  fi
}

# Keep a watcher running: a container has no systemd user session, so the timer that starts an ended one on other
# machines (`fleetctl watch autostart`) is not there. It looks every FLEET_WATCHER_EVERY seconds (default 30, as that
# timer does), beside the loop below and not in it: there an ended watcher waited for up to a whole round, an install
# and the live store join included, over 2 minutes on 25 Dec (task P30.SS1.SH1.T44). One stopped by hand stays stopped.
keep_watcher() {
  while kill -0 $$ 2>/dev/null; do # $$ is the keeper itself, also in here
    if [ -x "$HOME/.local/bin/fleetctl" ]; then
      case "$("$HOME/.local/bin/fleetctl" watch status 2>/dev/null)" in
        "running pid"* | *"stopped by hand"*) ;;
        *) "$HOME/.local/bin/fleetctl" watch --background >/dev/null 2>&1 || true ;;
      esac
    fi
    sleep "${FLEET_WATCHER_EVERY:-30}"
  done
}

case "${1:-}" in
  --watch)
    every="${2:-300}"
    keep_watcher &
    while :; do
      once quiet watch || true
      join_store
      sleep "$every"
    done
    ;;
  --paced) once quiet watch ;; # one pass of --watch's loop (what the test runs)
  "") once ;;
  *)
    say "Usage: fleet-install [--watch <seconds>]" >&2
    exit 2
    ;;
esac
