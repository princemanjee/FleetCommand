#!/bin/zsh
# FleetCommand: set up a new Mac as a fleet, at the keyboard.
# Run in Terminal as the user who will run the agents:
#   zsh new-machine.sh [--download | --clone]
# --download installs the latest published release (no Bun needed; Apple silicon only).
# --clone clones the repository and builds it with Bun (for contributors).
# With neither, a Mac that already has the clone keeps it; otherwise the release is downloaded
# when one is published and the repository is cloned when none is.
#
# This script does the parts that need you: Homebrew, the GitHub CLI and its sign-in, Node 26 for
# REA, and Remote Login (it asks for your password once). Everything else (Herdr, git, fleetctl
# and FleetView, the agent programs, the sign-in checklist) is install.sh, which it runs last.
# Safe to run again: each step skips what is already there.
set -e
have() { command -v "$1" >/dev/null 2>&1; }
step() { print -P "\n%F{cyan}== $1%f"; }
export PATH="$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

mode="${1:-}"
case "$mode" in
  --download|--clone|"") ;;
  *) echo "Usage: zsh new-machine.sh [--download | --clone]"; exit 2 ;;
esac

step "Command-line tools and Homebrew"
xcode-select -p >/dev/null 2>&1 || { xcode-select --install; echo "Finish the Command Line Tools install, then run this again."; exit 1; }
have brew || /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"

step "Programs (GitHub CLI and Node 26)"
have gh && echo "gh: already installed" || brew install gh
# Node 26 (Homebrew's current node). REA supports Node 22.19+, 24.11+ or 26+, not 25.
brew list node >/dev/null 2>&1 || brew install node
node_major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
[ "$node_major" -ge 26 ] || echo "Node is $(node -v 2>/dev/null); expected 26 or later. Run: brew upgrade node"

step "Remote Login (SSH), so your other machines can reach this one"
sudo systemsetup -setremotelogin on 2>/dev/null || echo "Turn on System Settings > General > Sharing > Remote Login by hand."

step "GitHub sign-in (FleetCommand is a private repository)"
gh auth status >/dev/null 2>&1 || gh auth login --web --git-protocol https
gh auth setup-git

step "The suite (install.sh)"
installer="${0:A:h}/install.sh"
if [ ! -f "$installer" ]; then
  # A copy of this file saved on its own: fetch the published installer.
  installer=$(mktemp)
  curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh -o "$installer" ||
    { echo "install.sh is not beside this script and could not be fetched. Save scripts/install.sh next to it and run this again."; exit 1; }
fi
sh "$installer" ${mode:+"$mode"}
