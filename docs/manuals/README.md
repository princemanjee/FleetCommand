# FleetCommand manuals

These manuals explain FleetCommand in plain words. Start with the Quick Start Guide. It takes you from a bare machine to your first finished task.

Each manual is one folder with one `README.md` and its pictures in `img/`. Steps that differ on a Mac and on a Windows PC sit under the headings **On a Mac** and **On Windows (PC)**.

| Manual | Read it when you want to |
| --- | --- |
| [Quick Start Guide](quick-start/README.md) | Set up one machine and see an agent finish a task, start to end |
| [Installation Guide](installation/README.md) | Install, upgrade or remove FleetCommand on a Mac or a PC |
| [User Manual](user/README.md) | Learn every FleetView screen and what it shows |
| [How-To Guide](how-to/README.md) | Do one job, such as steering an agent or merging work |
| [Instructions](instructions/README.md) | Follow the rules agents and the owner work by |
| [Technical Manual](technical/README.md) | Understand how the parts fit together |
| [Development Guide](development/README.md) | Build, test and change FleetCommand itself |
| [Agents manual](agents/README.md) | See every built-in agent template and its fields |
| [FAQ](faq/README.md) | Find a short answer to a common question |
| [Support Guide](support/README.md) | Fix a problem or find out what went wrong |

## Read the manuals as a website

The manuals also build into one website that works with no network. It has a search box over every manual, one index of terms, a table of contents for each manual, drawn diagrams and a Mac or PC filter.

```sh
bun install
bun run docs:site
```

Then open `docs/manuals/site/index.html` in a browser. The command is the same in zsh on a Mac and in PowerShell on a PC.

- Press `/` to jump to the search box. Press `Esc` to clear it.
- Pick **Mac only** or **PC only** to hide the other machine's steps. The choice is kept for next time.
- **Index of terms** in the side bar lists every term from every manual.

The build stops with a `PROBLEM:` line when a manual links to a heading that does not exist, misses a picture, or has no table of contents or index. The site folder, `docs/manuals/site/`, is ignored by git and never committed, so branches that edit manuals do not collide on it. `bun run pages:publish` builds it into the copy it publishes, and GitHub Pages serves it as part of the docs library at `/docs/` (the site itself is built from the repo root). After changing a manual, commit only the manual; run `bun run docs:site` when you want to read the site here. Its pages show each manual's own pictures instead of copies, a link to another file under `docs/` (such as `docs/development.md`) points one folder further up, and a link to a file outside `docs/` (such as `GLOSSARY.md`), which GitHub Pages does not serve, is shown as that file's name.

`bun scripts/check-links.ts` checks every Markdown page in the repository for links and pictures that do not resolve, links to headings that do not exist, and mermaid blocks GitHub cannot draw, and counts a link into the manuals site as sound when the site build makes that page; `test/repo-links.test.ts` runs the same check in `bun run test`, and also builds the site into a scratch copy and checks its links. `bun run pages:publish` checks the links of the site it builds before it publishes.

## How a manual is laid out

```mermaid
flowchart LR
  A[Title and short intro] --> B[Contents]
  B --> C[Sections]
  C --> D[On a Mac]
  C --> E["On Windows (PC)"]
  C --> F[Index of terms]
```

- The first heading is the manual's title.
- **Contents** comes next and links to every section.
- **Index** comes last. Each line is a term and links to the headings that explain it: `- **Berth** — [What the words mean](#what-the-words-mean)`.
- Diagrams are Mermaid blocks in the Markdown.
- Pictures are FleetView screens of a made-up fleet, taken with `herdr-app shot`, never of a real one (`docs/what-not-to-commit.md`). Mac pictures are named `mac-*.png` and PC pictures `pc-*.png`.
