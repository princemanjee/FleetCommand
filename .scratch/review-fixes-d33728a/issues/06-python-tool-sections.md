# 06: Python multi-purpose files guarded by tool section

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Guard only the tool sections of `pyproject.toml` (`[tool.*]` tables) and `setup.cfg` (`[flake8]`, `[tool:pytest]`, `[mypy*]`), the way only `package.json` scripts are guarded today (D19).

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] A dependency-only change to `pyproject.toml` merges
- [ ] A change to a `[tool.ruff]` table is refused unless the Task names `pyproject.toml`
- [ ] A change to `setup.cfg`'s `[flake8]` section is refused; a metadata-only change merges
