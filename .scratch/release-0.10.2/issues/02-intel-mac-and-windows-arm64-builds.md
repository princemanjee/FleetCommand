# Release builds for Intel Macs and Windows on ARM

Status: needs-triage
Type: task

`RELEASE_TARGETS` builds Windows x64, macOS arm64 and Linux x64/arm64. An Intel Mac has no download (the installer clones and builds), and Windows on ARM runs the x64 build under emulation. Bun can compile `bun-darwin-x64` and `bun-windows-arm64`; decide with the owner whether a release should carry them, then add the targets, archives and installer paths.

Done when: the owner has decided, and if yes the archives are built, packed and installed on such a machine.
