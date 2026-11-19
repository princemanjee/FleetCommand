#!/usr/bin/env bash
# Berth policy spike: fresh vs reused Commander berth under .fleet/spacedock/.
# Usage: measure.sh <repo-path> [runs]      (runs defaults to 3)
# Run it on a THROWAWAY clone: it adds an exclude line and creates worktrees.
# Works unchanged in Git Bash (Windows) and zsh/bash (macOS). Needs git, node, npm.
set -u
REPO=${1:?usage: measure.sh <repo-path> [runs]}
RUNS=${2:-3}
cd "$REPO" || exit 2
REPO=$(pwd -P)
SD=.fleet/spacedock
HEAD_SHA=$(git rev-parse HEAD)
now() { node -e 'console.log(Date.now())'; }
median() { sort -n | awk '{a[NR]=$1} END{print (NR%2)?a[(NR+1)/2]:int((a[NR/2]+a[NR/2+1])/2)}'; }
PLAT=$(uname -s)
echo "platform=$PLAT repo=$REPO head=$HEAD_SHA runs=$RUNS"

# Keep .fleet/ out of git status without touching committed files.
EXC=$(git rev-parse --git-path info/exclude)
mkdir -p "$(dirname "$EXC")"
grep -qxF '/.fleet/' "$EXC" 2>/dev/null || echo '/.fleet/' >> "$EXC"

# Remove a berth. On Windows, deep node_modules paths can make git fail ("Filename too long"), so fall back to rm -rf + prune.
rmberth() { git worktree remove --force "$1" >/dev/null 2>&1 || { rm -rf "$1"; git worktree prune; }; }

wt_add_ms=();inst_fresh_ms=()
for i in $(seq 1 "$RUNS"); do
  B=$SD/cmd-fresh-$i
  t0=$(now); git worktree add -q --detach "$B" "$HEAD_SHA"; t1=$(now)
  ( cd "$B" && npm ci --no-audit --no-fund --loglevel=error >/dev/null 2>&1 ); rc=$?; t2=$(now)
  echo "fresh run $i: worktree_add_ms=$((t1-t0)) install_ms=$((t2-t1)) install_rc=$rc"
  wt_add_ms+=($((t1-t0))); inst_fresh_ms+=($((t2-t1)))
  if [ "$i" = 1 ]; then
    STATUS_OUT=$(git status --porcelain)
    TEST_OUT=$(node -e '
      const fs=require("fs"),p=require("./package.json");
      const s=p.scripts["test:unit"]||p.scripts.test||"";
      const pats=[...s.matchAll(/(?:"([^"]+)"|\s(tests\/[^\s"&]+))/g)].map(m=>m[1]||m[2]).filter(x=>x&&x.includes("*"));
      let all=[];
      for(const g of pats){ try{ all=all.concat(fs.globSync(g,{cwd:process.cwd()})) }catch(e){ console.log("glob error: "+e.message) } }
      const bad=all.filter(f=>f.includes(".fleet/")||f.includes(".fleet\\"));
      console.log("patterns="+pats.length+" files="+all.length+" under_fleet="+bad.length);
    ')
    echo "check: $TEST_OUT"
  fi
  rmberth "$B"
done

# Reused berth: create once, then per run: reset to HEAD, clean tracked-state, install only if lockfile changed.
R=$SD/cmd-reused
git worktree add -q --detach "$R" "$HEAD_SHA"
( cd "$R" && npm ci --no-audit --no-fund --loglevel=error >/dev/null 2>&1 )
reuse_ms=()
for i in $(seq 1 "$RUNS"); do
  t0=$(now)
  ( cd "$R" && git checkout -q --detach "$HEAD_SHA" && git clean -fdq && npm install --no-audit --no-fund --prefer-offline --loglevel=error >/dev/null 2>&1 ); rc=$?
  t1=$(now)
  echo "reused run $i: reset_plus_install_ms=$((t1-t0)) rc=$rc"
  reuse_ms+=($((t1-t0)))
done
rmberth "$R"

echo "MEDIAN fresh_worktree_add_ms=$(printf '%s\n' "${wt_add_ms[@]}" | median)"
echo "MEDIAN fresh_install_ms=$(printf '%s\n' "${inst_fresh_ms[@]}" | median)"
echo "MEDIAN reused_reset_install_ms=$(printf '%s\n' "${reuse_ms[@]}" | median)"
if [ -z "$STATUS_OUT" ]; then echo "RESULT git_status_porcelain_empty=PASS"; else echo "RESULT git_status_porcelain_empty=FAIL"; printf '%s\n' "$STATUS_OUT"; fi
case "$TEST_OUT" in *"under_fleet=0"*) echo "RESULT test_command_sees_no_files_under_fleet=PASS";; *) echo "RESULT test_command_sees_no_files_under_fleet=FAIL ($TEST_OUT)";; esac
