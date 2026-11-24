# 21: fleetctl starts from PowerShell, and the installed copy is current

**What to build:** Typing `fleetctl` in a new PowerShell window runs the current build. Today the installed copy sits in a folder only Git Bash has on its path, and it is days older than `main`. Installing or upgrading puts the current build where PowerShell finds it, and says so in plain words; `fleetctl --version` shows which build is installed. Found in ticket 01, step 1.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A new PowerShell window runs `fleetctl --version`
- [ ] The version shown identifies the build, so an old copy is visible as old
- [ ] Installing or upgrading says where the program went and whether that folder is on the path

## Try it (the owner runs these)

1. Open a new PowerShell window and run `fleetctl --version`: it prints a version that matches the latest build.
2. Open Git Bash and run the same: same version.

## Comments
