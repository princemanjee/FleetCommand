---
name: file-tree
description: Draw the folder layout of a project from what is on disk, so a reader can find things. Use when asked where something lives, for a map of the repository, or before changing an area you do not know.
---

# File tree

Read the layout from the repository, never from memory.

1. List what git tracks: `git ls-files`. This leaves out build output and ignored folders.
2. Pick the depth that answers the question: two levels for a map of the whole repository, deeper only for the area asked about.
3. Draw it as an indented tree, folders first, one line each, with a few plain words for each folder saying what it holds. Only name a folder after you have seen it listed.
4. Point at the docs that already explain an area, such as `docs/development.md`, `GLOSSARY.md` and `docs/adr/`, instead of repeating them.
5. Give full paths when naming a file or folder to the owner.

Leave generated files, `node_modules` and `.fleet/` out of the tree unless they are the subject.
