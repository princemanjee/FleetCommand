#!/bin/zsh
# FleetCommand: set up a new Mac as a fleet.
# Run in Terminal as the user who will run the agents:
#   zsh new-machine.sh
# Safe to run again: each step skips what is already there. It asks for your password once,
# to switch on Remote Login (SSH) so your other machines can reach this one.
set -e
have() { command -v "$1" >/dev/null 2>&1; }
step() { print -P "\n%F{cyan}== $1%f"; }
export PATH="$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

step "Command-line tools and Homebrew"
xcode-select -p >/dev/null 2>&1 || { xcode-select --install; echo "Finish the Command Line Tools install, then run this again."; exit 1; }
have brew || /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"

step "Programs (Git, GitHub CLI, Node 26, Bun)"
for p in git gh; do have $p && echo "$p: already installed" || brew install $p; done
# Node 26 (Homebrew's current node). REA supports Node 22.19+, 24.11+ or 26+, not 25.
brew list node >/dev/null 2>&1 || brew install node
node_major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
[ "$node_major" -ge 26 ] || echo "Node is $(node -v 2>/dev/null); expected 26 or later. Run: brew upgrade node"
have bun && echo "bun: already installed" || curl -fsSL https://bun.sh/install | bash

step "Claude Code"
have claude && echo "claude: already installed" || curl -fsSL https://claude.ai/install.sh | bash

step "Herdr"
if ! have herdr-app && [ ! -d /Applications/Herdr.app ] && [ ! -d /Applications/FleetCommand.app ]; then
  echo "Herdr is not installed. Install it from https://herdr.dev, open it once, then run this script again."
  open https://herdr.dev
  exit 1
fi
echo "herdr-app: installed"

step "Remote Login (SSH), so your other machines can reach this one"
sudo systemsetup -setremotelogin on 2>/dev/null || echo "Turn on System Settings > General > Sharing > Remote Login by hand."

step "GitHub sign-in (FleetCommand is a private repository)"
gh auth status >/dev/null 2>&1 || gh auth login --web --git-protocol https
gh auth setup-git

step "FleetCommand"
dir="$HOME/Documents/GitHub/FleetCommand"
if [ -d "$dir/.git" ]; then git -C "$dir" pull --ff-only
else mkdir -p "${dir:h}"; git clone https://github.com/princemanjee/FleetCommand.git "$dir"; fi
cd "$dir"
bun install
bun run upgrade
fleetctl --version

step "Done on this machine. Two things left:"
echo "1. Run 'claude' once here and sign in."
echo "2. On your PC, connect it (this also copies Herdr's hc here if needed):"
echo "     hc machine add $USER@$(scutil --get LocalHostName).local --install"
