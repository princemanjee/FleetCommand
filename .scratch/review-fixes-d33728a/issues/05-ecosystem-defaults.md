# 05: Merge guard protects non-TypeScript ecosystems (whole files)

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Pick guarded defaults from the files present at the merge base (D19): JavaScript/TypeScript extras (`eslint.config.*`, `.eslintrc*`, `vitest.config.*`, `jest.config.*` beside today's set), Python whole-file configs (`ruff.toml`, `.ruff.toml`, `pytest.ini`, `tox.ini`, `mypy.ini`, `.flake8`), Go (`.golangci.yml`, `.golangci.yaml`), Rust (`clippy.toml`, `rustfmt.toml`, `.rustfmt.toml`) and every repository (`Makefile`, `justfile`, `.pre-commit-config.yaml`). `pyproject.toml` and `setup.cfg` are handled by 06, not here.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A Python fixture whose branch deletes `ruff.toml` is refused when the Task does not name it, and merges when it does
- [ ] Go and Rust fixtures are refused for their files
- [ ] A change to `Makefile` is refused in any repository
- [ ] TypeScript behaviour is unchanged
