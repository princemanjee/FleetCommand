# 21: fleetctl starts from PowerShell, and the installed copy is current

**What to build:** Typing `fleetctl` in a new PowerShell window runs the current build. Today the installed copy sits in a folder only Git Bash has on its path, and it is days older than `main`. Installing or upgrading puts the current build where PowerShell finds it, and says so in plain words; `fleetctl --version` shows which build is installed. Found in ticket 01, step 1.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the owner, 2026-11-24 13:20)

- [x] A new PowerShell window runs `fleetctl --version`
- [x] The version shown identifies the build, so an old copy is visible as old
- [x] Installing or upgrading says where the program went and whether that folder is on the path

## Try it (the owner runs these)

1. Open a new PowerShell window and run `fleetctl --version`: it prints a version that matches the latest build.
2. Open Git Bash and run the same: same version.

## Comments

- 2026-11-24, the owner's decisions for this ticket: D1 (a), upgrade adds the program's folder to the Windows user path when PowerShell would not find it; D2, the supervisor contract is built into the program (fixing ticket 04's gap for installed copies); D3, the try-it ran the real upgrade on the owner's PC.
- 2026-11-24 13:10, the real upgrade: the installed fleetctl (in the bin folder of the owner's home) now answers "0.1.0 (019e8f6 2026-11-24)"; that folder was added to the user path, which kept its registry type.
- 2026-11-24 13:20, the owner ran `fleetctl --version` in a new PowerShell window ("0.1.0 (019e8f6 2026-11-24)") and said "accepted". Plain `fleetctl` inside WSL is not covered (Linux is outside the slice).
