// Every part's sources, for the gallery page. Written by bun run parts:build; do not edit.
window.FLEET_PARTS = {
  "theme": "/* What every part has in common: spacing, type, the card face, pictures, the small run and links. The settings it reads\n   (hue, font, size, corner, density, card) and the colours come first in each export, from the part's look. */\n.part-section {\n  --space-1: calc(6px * var(--part-density));\n  --space-2: calc(12px * var(--part-density));\n  --space-3: calc(18px * var(--part-density));\n  --space-4: calc(24px * var(--part-density));\n  --space-5: calc(32px * var(--part-density));\n  --space-6: calc(44px * var(--part-density));\n  --radius-control: calc(var(--part-corner) * 0.8);\n\n  box-sizing: border-box;\n  padding: var(--space-6) var(--space-5);\n  background: var(--page);\n  color: var(--text);\n  font-family: var(--part-font);\n  font-size: var(--part-size);\n  line-height: 1.5;\n}\n.part-section *,\n.part-section *::before,\n.part-section *::after {\n  box-sizing: border-box;\n}\n.part-heading {\n  margin: 0 0 var(--space-3);\n  color: var(--text);\n  font-family: var(--part-heading-font);\n  font-size: calc(var(--part-size) * 1.94);\n  font-weight: 700;\n  line-height: 1.2;\n}\n.part-intro {\n  margin: 0 0 var(--space-5);\n  max-width: 60ch;\n  font-size: calc(var(--part-size) * 1.25);\n}\n.part-item {\n  background: var(--part-card-fill);\n  border: 1px solid var(--part-card-edge);\n  border-radius: var(--part-corner);\n  box-shadow: var(--part-card-shadow);\n}\n.part-kicker {\n  font-family: var(--part-font);\n  font-size: var(--part-size);\n  font-weight: 600;\n  line-height: 1.3;\n}\n.part-title {\n  font-family: var(--part-heading-font);\n  font-size: calc(var(--part-size) * 1.25);\n  font-weight: 700;\n  line-height: 1.3;\n}\n/* An icon: its lines (.part-i-<name>, at the end) cut out of the text colour. */\n.part-svg {\n  display: block;\n  width: 24px;\n  height: 24px;\n  background: currentColor;\n  -webkit-mask: var(--part-draw, linear-gradient(transparent, transparent)) center / contain no-repeat;\n  mask: var(--part-draw, linear-gradient(transparent, transparent)) center / contain no-repeat;\n}\n/* A picture: 16:9 unless the layout says otherwise. One with its own fill colour is shown whole on it. */\n.part-picture {\n  position: relative;\n  min-width: 0;\n  aspect-ratio: 16 / 9;\n  overflow: hidden;\n  background: var(--art-fill, var(--surface-2));\n}\n.part-picture img {\n  position: relative;\n  display: block;\n  width: 100%;\n  height: 100%;\n  object-fit: var(--art-fit, cover);\n}\n/* The item's icon, large, on a panel. It gives way to the picture and its own fill colour only when the picture has\n   loaded, so an item with no picture, or one that is late or missing, shows this and never an empty dark box. */\n.part-loaded {\n  --art-fill: var(--picture-fill, var(--surface-2));\n}\n.part-loaded .part-picture-ph {\n  display: none;\n}\n.part-missing img {\n  opacity: 0;\n}\n.part-picture-ph {\n  position: absolute;\n  inset: 0;\n  display: grid;\n  place-items: center;\n  color: var(--primary-strong);\n  background:\n    radial-gradient(circle at 30% 20%, color-mix(in oklab, var(--primary) 28%, transparent), transparent 60%),\n    radial-gradient(circle at 80% 90%, color-mix(in oklab, var(--accent) 22%, transparent), transparent 55%),\n    linear-gradient(160deg, var(--surface-2), var(--surface-3));\n}\n.part-picture-ph .part-svg {\n  width: 34%;\n  max-width: 120px;\n  height: auto;\n  aspect-ratio: 1 / 1;\n  opacity: 0.45;\n  -webkit-mask-image: var(--part-draw-thin, linear-gradient(transparent, transparent));\n  mask-image: var(--part-draw-thin, linear-gradient(transparent, transparent));\n}\n.part-snippet {\n  margin: 0;\n  padding: var(--space-2);\n  border-radius: calc(var(--part-corner) * 0.6);\n  background: oklch(0.13 0.03 var(--part-hue));\n  color: oklch(0.82 0.06 var(--part-hue));\n  font-family: ui-monospace, \"SF Mono\", \"Cascadia Mono\", Menlo, Consolas, monospace;\n  font-size: calc(var(--part-size) * 0.72);\n  line-height: 1.45;\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n}\n.part-command {\n  display: block;\n  color: oklch(0.96 0.01 var(--part-hue));\n}\n.part-more {\n  font-size: calc(var(--part-size) * 0.85);\n}\n.part-more a {\n  color: var(--primary-strong);\n  text-underline-offset: 3px;\n}\n.part-more a:focus-visible {\n  outline: 2px solid currentColor;\n  outline-offset: 3px;\n}\n",
  "icons": {
    "coding": "<path d=\"M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 4l-3 16\"/>",
    "devops": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"5\" rx=\"1.5\"/><rect x=\"3\" y=\"15\" width=\"18\" height=\"5\" rx=\"1.5\"/><path d=\"M7 6.5h.01M7 17.5h.01M12 9v6\"/>",
    "bugs": "<path d=\"M9 7a3 3 0 016 0\"/><rect x=\"7\" y=\"7\" width=\"10\" height=\"12\" rx=\"5\"/><path d=\"M12 11v8M3 13h4M17 13h4M4 7l3 2M20 7l-3 2M4 19l3-2M20 19l-3-2\"/>",
    "agents": "<rect x=\"5\" y=\"8\" width=\"14\" height=\"11\" rx=\"3\"/><path d=\"M12 4v4M9.5 13h.01M14.5 13h.01M9.5 16.5h5M2.5 13v2M21.5 13v2\"/>",
    "orchestration": "<path d=\"M12 3l2.4 6.1L21 12l-6.6 2.9L12 21l-2.4-6.1L3 12l6.6-2.9z\"/><circle cx=\"12\" cy=\"12\" r=\"1.5\"/>",
    "cache": "<ellipse cx=\"12\" cy=\"6\" rx=\"7\" ry=\"2.5\"/><path d=\"M5 6v6c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12v6c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-6\"/>",
    "template": "<rect x=\"4\" y=\"3\" width=\"16\" height=\"18\" rx=\"2\"/><path d=\"M8 8h8M8 12h8M8 16h5\"/>",
    "chip": "<rect x=\"6\" y=\"6\" width=\"12\" height=\"12\" rx=\"2\"/><path d=\"M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4M10 10h4v4h-4z\"/>",
    "book": "<path d=\"M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2zM4 21V5M19 19v2H6\"/>",
    "compass": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M15.5 8.5l-2 5-5 2 2-5z\"/>",
    "heart": "<path d=\"M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z\"/>",
    "plane": "<path d=\"M10.5 13.5L3 11l1.5-1.5 7.5 1L16.5 6a2 2 0 013 3L15 13.5l1 7.5-1.5 1.5-2.5-7.5-3 3V20l-1.5 1-1-3-3-1 1-1.5H6z\"/>",
    "clock": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 7v5l3 2\"/>",
    "arrow": "<path d=\"M12 4v16M6 14l6 6 6-6\"/>",
    "coin": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M15 9.2c-.6-.9-1.7-1.4-3-1.4-1.7 0-3 .9-3 2.1 0 2.8 6 1.5 6 4.3 0 1.2-1.3 2.1-3 2.1-1.3 0-2.5-.5-3.1-1.4M12 6v1.8M12 16.3V18\"/>",
    "briefcase": "<rect x=\"3\" y=\"7\" width=\"18\" height=\"13\" rx=\"2\"/><path d=\"M9 7V5.5A1.5 1.5 0 0110.5 4h3A1.5 1.5 0 0115 5.5V7M3 12.5h18M11 12.5v1.5h2v-1.5\"/>"
  },
  "parts": [
    {
      "name": "five-jobs-bento",
      "title": "Five jobs: bento",
      "description": "One large tile for the first item and small tiles beside it, each with a square thumbnail.",
      "look": {},
      "content": {
        "title": "Five jobs that usually take five tools",
        "intro": "One install covers all five. Each card ends with a line from a real recorded run.",
        "items": [
          {
            "id": "coding",
            "icon": "coding",
            "title": "Coding",
            "benefit": "Main stays working while agents build.",
            "text": "Agents build each task in an isolated copy of your repository, so work in progress never touches your main branch.",
            "image": "img/agents-own-copy.webp",
            "alt": "Every agent works in its own copy. Five agents at desks in glass boxes, numbered 01 to 05, each joined through a check gate to a track labelled MAIN. Nothing touches main until it passes the checks.",
            "fill": "#0b0f1a",
            "command": "$ fleetctl berth diff P1.SS1.SH1.T1",
            "output": "P1.SS1.SH1.T1: fleet/cmd/P1.SS1.SH1.T1 against main (23b95c5), 2 ahead, 0 behind, 0 uncommitted",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/technical/#9-berths",
            "link_text": "Read more: Berths"
          },
          {
            "id": "devops",
            "icon": "devops",
            "title": "DevOps",
            "benefit": "Every machine you own works as one fleet.",
            "text": "Your Mac, Windows and Linux machines working together, with guards on merges, disks and dangerous commands.",
            "command": "$ fleetctl ship merge P1.SS1.SH1.T1",
            "output": "merged P1.SS1.SH1.T1 into main (28156dbc772a92a6d96527c8323c654142429915)",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/technical/#sectors",
            "link_text": "Read more: Sectors"
          },
          {
            "id": "bugs",
            "icon": "bugs",
            "title": "Bug tracking",
            "benefit": "A filed bug is already a fix in progress.",
            "text": "A bug becomes a fix task the moment it is filed, and its state is read from that task.",
            "output": "reported B1 in shop: fix Task P1.SS1.SH1.T1 in the Bugs Ship P1.SS1.SH1\nstate: closed (closed 2026-12-20T11:37:49.520Z)",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/faq/#how-do-i-report-a-bug",
            "link_text": "Read more: Reporting a bug"
          },
          {
            "id": "agents",
            "icon": "agents",
            "title": "Agents",
            "benefit": "The right agent for each job, all in one place.",
            "text": "Run Claude Code, Codex, Antigravity, OpenCode, Perplexity in Chrome or a local model, and send any of them a message while it works.",
            "command": "$ fleetctl dispatch P1.SS1.SH1.T1 --class claude-code --model haiku",
            "output": "template builder: effort medium (--effort)",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/how-to/#3-dispatch-a-worker-with-each-ship-class",
            "link_text": "Read more: Agent programs"
          },
          {
            "id": "orchestration",
            "icon": "orchestration",
            "title": "Orchestration",
            "benefit": "You decide. The supervisor does the chasing.",
            "text": "One supervisor plans, dispatches, nudges and reviews, and brings to you only what needs a person.",
            "image": "img/director-decisions.webp",
            "alt": "One supervisor. Only the real decisions reach you. A Director above agents in three groups, Mac, Windows and Linux; the lines down are marked handled, and one line goes up to a person with the note 1 decision for you today.",
            "fill": "#141c27",
            "command": "$ fleetctl answer P1.SS1.SH1.T1.D1 --option 1 --words \"Count it as 1.\"",
            "output": "answered P1.SS1.SH1.T1.D1: Count as 1 (price once)",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/instructions/#2-chain-of-command",
            "link_text": "Read more: How the supervisor works"
          }
        ]
      },
      "markup": "<!-- The markup of a section part. {{part}} is the part's name; the content fields are in content.json. An {{#if}} inside a\n     tag wraps one whole attribute. It holds no id of its own, so a page can have the same part twice.\n     bun run parts:build makes the four formats. -->\n<section class=\"{{part}}-section\"{{#if id}} id=\"{{id}}\"{{/if}}{{#if style}} style=\"{{style}}\"{{/if}}>\n  {{#if title}}<h2 class=\"{{part}}-heading\">{{title}}</h2>{{/if}}\n  {{#if intro}}<p class=\"{{part}}-intro\">{{intro}}</p>{{/if}}\n  <div class=\"{{part}}\">\n    {{#each items}}\n    <article class=\"{{part}}-item{{#if @first}} {{part}}-item--feature{{/if}}\" aria-label=\"{{item.title}}\">\n      <div class=\"{{part}}-art\">\n        <div class=\"{{part}}-picture\"{{#if item.fill}} style=\"--picture-fill: {{item.fill}}; --art-fit: contain\"{{/if}}>\n          <div class=\"{{part}}-picture-ph\" aria-hidden=\"true\"><span class=\"{{part}}-svg {{part}}-i-{{item.icon}}\"></span></div>\n          {{#if item.image}}<img src=\"{{item.image}}\" alt=\"{{item.alt}}\" loading=\"lazy\" decoding=\"sync\" onload=\"this.parentNode.classList.add('{{part}}-loaded')\" onerror=\"this.parentNode.classList.add('{{part}}-missing')\">{{/if}}\n        </div>\n      </div>\n      <div class=\"{{part}}-text\">\n        <h3 class=\"{{part}}-kicker\">{{#if item.icon}}<span class=\"{{part}}-icon\" aria-hidden=\"true\"><span class=\"{{part}}-svg {{part}}-i-{{item.icon}}\"></span></span>{{/if}}{{item.title}}</h3>\n        {{#if item.benefit}}<p class=\"{{part}}-title\">{{item.benefit}}</p>{{/if}}\n        {{#if item.text}}<p class=\"{{part}}-copy\">{{item.text}}</p>{{/if}}\n        {{#if item.output}}<pre class=\"{{part}}-snippet\">{{#if item.command}}<span class=\"{{part}}-command\">{{item.command}}</span>{{/if}}{{item.output}}</pre>{{/if}}\n        {{#if item.link}}<p class=\"{{part}}-more\"><a href=\"{{item.link}}\">{{item.link_text}}</a></p>{{/if}}\n      </div>\n    </article>\n    {{/each}}\n  </div>\n</section>\n",
      "layout": ".part {\n  --part-columns: 4;\n  --part-feature-span: 2;\n  --part-feature-rows: 2;\n  --part-small-span: 1;\n  --part-gap: var(--space-5);\n  --part-pad: var(--space-4) var(--space-5) var(--space-5);\n  --part-feature-ratio: 16 / 9;\n  --part-thumb: 72px;\n  --part-feature-title: 26px;\n  --part-title: 18px;\n  --part-kicker-ink: var(--text);\n  --part-text-ink: var(--text-2);\n  --part-icon-size: 32px;\n  --part-icon-bg: var(--primary-soft);\n  --part-icon-ink: var(--on-primary-soft);\n  --part-radius: var(--radius-control);\n\n  display: grid;\n  grid-template-columns: repeat(var(--part-columns), minmax(0, 1fr));\n  grid-auto-flow: dense;\n  gap: var(--part-gap);\n}\n.part > .part-item {\n  grid-column: span var(--part-small-span);\n  display: grid;\n  grid-template-columns: var(--part-thumb) minmax(0, 1fr);\n  align-items: start;\n  gap: var(--space-4);\n  min-width: 0;\n  padding: var(--part-pad);\n  overflow: hidden;\n}\n.part > .part-item--feature {\n  grid-column: span var(--part-feature-span);\n  grid-row: span var(--part-feature-rows);\n  grid-template-columns: minmax(0, 1fr);\n  padding: 0;\n  gap: 0;\n}\n.part-art {\n  min-width: 0;\n}\n.part-item:not(.part-item--feature) .part-picture {\n  border-radius: var(--part-radius);\n}\n.part-item--feature .part-picture {\n  aspect-ratio: var(--part-feature-ratio);\n  background: var(--art-fill, var(--surface-2));\n}\n.part-item--feature .part-picture img {\n  object-fit: contain;\n}\n.part-text {\n  display: flex;\n  flex-direction: column;\n  gap: var(--space-2);\n  min-width: 0;\n}\n.part-item--feature .part-text {\n  padding: var(--part-pad);\n}\n.part-text > * {\n  margin: 0;\n}\n.part .part-kicker {\n  display: flex;\n  align-items: center;\n  gap: var(--space-2);\n  color: var(--part-kicker-ink);\n  font-size: var(--part-title);\n}\n.part-item--feature .part-kicker {\n  font-size: var(--part-feature-title);\n}\n.part .part-icon {\n  display: inline-grid;\n  place-items: center;\n  flex: none;\n  width: var(--part-icon-size);\n  height: var(--part-icon-size);\n  border-radius: var(--part-radius);\n  background: var(--part-icon-bg);\n  color: var(--part-icon-ink);\n}\n.part .part-icon .part-svg {\n  width: 56%;\n  height: 56%;\n}\n.part .part-copy {\n  color: var(--part-text-ink);\n}\n@media (max-width: 900px) {\n  .part {\n    --part-columns: 1;\n    --part-feature-span: 1;\n    --part-feature-rows: 1;\n    --part-small-span: 1;\n    --part-feature-title: 20px;\n  }\n}\n@media (max-width: 640px) {\n  .part {\n    --part-gap: var(--space-4);\n    --part-pad: var(--space-3) var(--space-4) var(--space-4);\n    --part-thumb: 56px;\n  }\n  /* The small picture goes above its words, which keep the whole width of the card. */\n  .part-item:not(.part-item--feature) {\n    grid-template-columns: minmax(0, 1fr);\n  }\n  .part-item:not(.part-item--feature) .part-art {\n    max-width: 96px;\n  }\n}\n/* The five jobs in the bento: more words than the home page's time-back tiles, so a small tile puts its title beside the\n   thumbnail and the rest under both, and the benefit line is the large text. */\n.part .part-kicker {\n  font-size: calc(var(--part-size) * 0.85);\n  text-transform: uppercase;\n  letter-spacing: 0.08em;\n}\n.part-item .part-title {\n  font-size: var(--part-title);\n  text-wrap: balance;\n}\n.part-item--feature .part-title {\n  font-size: var(--part-feature-title);\n}\n.part-item--feature .part-copy {\n  font-size: calc(var(--part-size) * 1.15);\n}\n\n/* A small tile. Its thumbnail is always the icon: a picture with words in it cannot be read that small. */\n.part > .part-item:not(.part-item--feature) {\n  align-content: start;\n  gap: var(--space-2);\n}\n.part-item:not(.part-item--feature) .part-picture {\n  --art-fill: var(--surface-2);\n  aspect-ratio: 1 / 1;\n}\n.part-item:not(.part-item--feature) .part-picture img {\n  display: none;\n}\n.part-item:not(.part-item--feature) .part-picture .part-picture-ph {\n  display: grid;\n}\n.part-item:not(.part-item--feature) .part-picture-ph .part-svg {\n  display: block;\n  width: 45%;\n  opacity: 0.7;\n  -webkit-mask-image: var(--part-draw, linear-gradient(transparent, transparent));\n  mask-image: var(--part-draw, linear-gradient(transparent, transparent));\n}\n.part-item:not(.part-item--feature) .part-text {\n  display: contents;\n}\n.part-item:not(.part-item--feature) .part-kicker {\n  align-self: center;\n  font-size: calc(var(--part-size) * 0.72);\n  letter-spacing: 0.04em;\n}\n.part-item:not(.part-item--feature) .part-icon {\n  display: none;\n}\n.part-item:not(.part-item--feature) .part-text > :not(.part-kicker) {\n  grid-column: 1 / -1;\n  margin: 0;\n}\n\n/* The large tile, two rows high beside the small ones: its picture takes the height the words leave. */\n@media (min-width: 1201px) {\n  .part > .part-item--feature {\n    grid-template-rows: minmax(0, 1fr) auto;\n    align-items: stretch;\n  }\n  .part-item--feature .part-art {\n    display: grid;\n  }\n  .part-item--feature .part-picture {\n    aspect-ratio: auto;\n    min-height: 320px;\n  }\n  .part-item--feature .part-picture img {\n    position: absolute;\n    inset: 0;\n  }\n}\n/* Too narrow for four columns of words: the large tile across the top, the small ones two by two. */\n@media (min-width: 901px) and (max-width: 1200px) {\n  .part {\n    --part-columns: 2;\n    --part-feature-rows: 1;\n  }\n}\n"
    },
    {
      "name": "five-jobs-cards",
      "title": "Five jobs: art cards",
      "description": "A grid of cards with a wide picture on top. The first two cards take half the row each, the rest a third.",
      "look": {},
      "content": {
        "title": "Five jobs that usually take five tools",
        "intro": "One install covers all five. Each card ends with a line from a real recorded run.",
        "items": [
          {
            "id": "coding",
            "icon": "coding",
            "title": "Coding",
            "benefit": "Main stays working while agents build.",
            "text": "Agents build each task in an isolated copy of your repository, so work in progress never touches your main branch.",
            "image": "img/agents-own-copy.webp",
            "alt": "Every agent works in its own copy. Five agents at desks in glass boxes, numbered 01 to 05, each joined through a check gate to a track labelled MAIN. Nothing touches main until it passes the checks.",
            "fill": "#0b0f1a",
            "command": "$ fleetctl berth diff P1.SS1.SH1.T1",
            "output": "P1.SS1.SH1.T1: fleet/cmd/P1.SS1.SH1.T1 against main (23b95c5), 2 ahead, 0 behind, 0 uncommitted",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/technical/#9-berths",
            "link_text": "Read more: Berths"
          },
          {
            "id": "devops",
            "icon": "devops",
            "title": "DevOps",
            "benefit": "Every machine you own works as one fleet.",
            "text": "Your Mac, Windows and Linux machines working together, with guards on merges, disks and dangerous commands.",
            "command": "$ fleetctl ship merge P1.SS1.SH1.T1",
            "output": "merged P1.SS1.SH1.T1 into main (28156dbc772a92a6d96527c8323c654142429915)",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/technical/#sectors",
            "link_text": "Read more: Sectors"
          },
          {
            "id": "bugs",
            "icon": "bugs",
            "title": "Bug tracking",
            "benefit": "A filed bug is already a fix in progress.",
            "text": "A bug becomes a fix task the moment it is filed, and its state is read from that task.",
            "output": "reported B1 in shop: fix Task P1.SS1.SH1.T1 in the Bugs Ship P1.SS1.SH1\nstate: closed (closed 2026-12-20T11:37:49.520Z)",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/faq/#how-do-i-report-a-bug",
            "link_text": "Read more: Reporting a bug"
          },
          {
            "id": "agents",
            "icon": "agents",
            "title": "Agents",
            "benefit": "The right agent for each job, all in one place.",
            "text": "Run Claude Code, Codex, Antigravity, OpenCode, Perplexity in Chrome or a local model, and send any of them a message while it works.",
            "command": "$ fleetctl dispatch P1.SS1.SH1.T1 --class claude-code --model haiku",
            "output": "template builder: effort medium (--effort)",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/how-to/#3-dispatch-a-worker-with-each-ship-class",
            "link_text": "Read more: Agent programs"
          },
          {
            "id": "orchestration",
            "icon": "orchestration",
            "title": "Orchestration",
            "benefit": "You decide. The supervisor does the chasing.",
            "text": "One supervisor plans, dispatches, nudges and reviews, and brings to you only what needs a person.",
            "image": "img/director-decisions.webp",
            "alt": "One supervisor. Only the real decisions reach you. A Director above agents in three groups, Mac, Windows and Linux; the lines down are marked handled, and one line goes up to a person with the note 1 decision for you today.",
            "fill": "#141c27",
            "command": "$ fleetctl answer P1.SS1.SH1.T1.D1 --option 1 --words \"Count it as 1.\"",
            "output": "answered P1.SS1.SH1.T1.D1: Count as 1 (price once)",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/instructions/#2-chain-of-command",
            "link_text": "Read more: How the supervisor works"
          }
        ]
      },
      "markup": "<!-- The markup of a section part. {{part}} is the part's name; the content fields are in content.json. An {{#if}} inside a\n     tag wraps one whole attribute. It holds no id of its own, so a page can have the same part twice.\n     bun run parts:build makes the four formats. -->\n<section class=\"{{part}}-section\"{{#if id}} id=\"{{id}}\"{{/if}}{{#if style}} style=\"{{style}}\"{{/if}}>\n  {{#if title}}<h2 class=\"{{part}}-heading\">{{title}}</h2>{{/if}}\n  {{#if intro}}<p class=\"{{part}}-intro\">{{intro}}</p>{{/if}}\n  <div class=\"{{part}}\">\n    {{#each items}}\n    <article class=\"{{part}}-item{{#if @first}} {{part}}-item--feature{{/if}}\" aria-label=\"{{item.title}}\">\n      <div class=\"{{part}}-art\">\n        <div class=\"{{part}}-picture\"{{#if item.fill}} style=\"--picture-fill: {{item.fill}}; --art-fit: contain\"{{/if}}>\n          <div class=\"{{part}}-picture-ph\" aria-hidden=\"true\"><span class=\"{{part}}-svg {{part}}-i-{{item.icon}}\"></span></div>\n          {{#if item.image}}<img src=\"{{item.image}}\" alt=\"{{item.alt}}\" loading=\"lazy\" decoding=\"sync\" onload=\"this.parentNode.classList.add('{{part}}-loaded')\" onerror=\"this.parentNode.classList.add('{{part}}-missing')\">{{/if}}\n        </div>\n      </div>\n      <div class=\"{{part}}-text\">\n        <h3 class=\"{{part}}-kicker\">{{#if item.icon}}<span class=\"{{part}}-icon\" aria-hidden=\"true\"><span class=\"{{part}}-svg {{part}}-i-{{item.icon}}\"></span></span>{{/if}}{{item.title}}</h3>\n        {{#if item.benefit}}<p class=\"{{part}}-title\">{{item.benefit}}</p>{{/if}}\n        {{#if item.text}}<p class=\"{{part}}-copy\">{{item.text}}</p>{{/if}}\n        {{#if item.output}}<pre class=\"{{part}}-snippet\">{{#if item.command}}<span class=\"{{part}}-command\">{{item.command}}</span>{{/if}}{{item.output}}</pre>{{/if}}\n        {{#if item.link}}<p class=\"{{part}}-more\"><a href=\"{{item.link}}\">{{item.link_text}}</a></p>{{/if}}\n      </div>\n    </article>\n    {{/each}}\n  </div>\n</section>\n",
      "layout": ".part {\n  --part-columns: 6;\n  --part-span: 2;\n  --part-lead-span: 3;\n  --part-gap: var(--space-5);\n  --part-pad: var(--space-4) var(--space-5) var(--space-5);\n  --part-text-gap: var(--space-2);\n  --part-kicker-ink: var(--text-2);\n  --part-title-ink: var(--text);\n  --part-text-ink: var(--text-2);\n  --part-icon-size: 32px;\n  --part-icon-bg: var(--primary-soft);\n  --part-icon-ink: var(--on-primary-soft);\n  --part-radius: var(--radius-control);\n\n  display: grid;\n  grid-template-columns: repeat(var(--part-columns), minmax(0, 1fr));\n  gap: var(--part-gap);\n  align-items: start;\n}\n.part > .part-item {\n  grid-column: span var(--part-span);\n  display: flex;\n  flex-direction: column;\n  min-width: 0;\n  padding: 0;\n  gap: 0;\n  overflow: hidden;\n}\n.part-item:nth-child(-n + 2) {\n  grid-column: span var(--part-lead-span);\n}\n.part-art {\n  min-width: 0;\n}\n.part-text {\n  display: flex;\n  flex-direction: column;\n  gap: var(--part-text-gap);\n  padding: var(--part-pad);\n  flex: 1 1 auto;\n  min-width: 0;\n}\n.part-text > * {\n  margin: 0;\n}\n.part .part-kicker {\n  display: flex;\n  align-items: center;\n  gap: var(--space-2);\n  color: var(--part-kicker-ink);\n  text-transform: uppercase;\n  letter-spacing: 0.08em;\n}\n.part .part-icon {\n  display: inline-grid;\n  place-items: center;\n  flex: none;\n  width: var(--part-icon-size);\n  height: var(--part-icon-size);\n  border-radius: var(--part-radius);\n  background: var(--part-icon-bg);\n  color: var(--part-icon-ink);\n}\n.part .part-icon .part-svg {\n  width: 56%;\n  height: 56%;\n}\n.part .part-title {\n  color: var(--part-title-ink);\n  text-wrap: balance;\n}\n.part .part-copy {\n  color: var(--part-text-ink);\n}\n.part .part-more {\n  margin-top: auto;\n  padding-top: var(--space-2);\n}\n@media (max-width: 1100px) {\n  .part {\n    --part-columns: 2;\n    --part-span: 1;\n    --part-lead-span: 1;\n  }\n}\n@media (max-width: 640px) {\n  .part {\n    --part-columns: 1;\n    --part-gap: var(--space-4);\n    --part-pad: var(--space-3) var(--space-4) var(--space-4);\n  }\n}\n"
    },
    {
      "name": "five-jobs-rows",
      "title": "Five jobs: rows",
      "description": "One item per row, its picture beside the words, sides alternating.",
      "look": {},
      "content": {
        "title": "Five jobs that usually take five tools",
        "intro": "One install covers all five. Each card ends with a line from a real recorded run.",
        "items": [
          {
            "id": "coding",
            "icon": "coding",
            "title": "Coding",
            "benefit": "Main stays working while agents build.",
            "text": "Agents build each task in an isolated copy of your repository, so work in progress never touches your main branch.",
            "image": "img/agents-own-copy.webp",
            "alt": "Every agent works in its own copy. Five agents at desks in glass boxes, numbered 01 to 05, each joined through a check gate to a track labelled MAIN. Nothing touches main until it passes the checks.",
            "fill": "#0b0f1a",
            "command": "$ fleetctl berth diff P1.SS1.SH1.T1",
            "output": "P1.SS1.SH1.T1: fleet/cmd/P1.SS1.SH1.T1 against main (23b95c5), 2 ahead, 0 behind, 0 uncommitted",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/technical/#9-berths",
            "link_text": "Read more: Berths"
          },
          {
            "id": "devops",
            "icon": "devops",
            "title": "DevOps",
            "benefit": "Every machine you own works as one fleet.",
            "text": "Your Mac, Windows and Linux machines working together, with guards on merges, disks and dangerous commands.",
            "command": "$ fleetctl ship merge P1.SS1.SH1.T1",
            "output": "merged P1.SS1.SH1.T1 into main (28156dbc772a92a6d96527c8323c654142429915)",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/technical/#sectors",
            "link_text": "Read more: Sectors"
          },
          {
            "id": "bugs",
            "icon": "bugs",
            "title": "Bug tracking",
            "benefit": "A filed bug is already a fix in progress.",
            "text": "A bug becomes a fix task the moment it is filed, and its state is read from that task.",
            "output": "reported B1 in shop: fix Task P1.SS1.SH1.T1 in the Bugs Ship P1.SS1.SH1\nstate: closed (closed 2026-12-20T11:37:49.520Z)",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/faq/#how-do-i-report-a-bug",
            "link_text": "Read more: Reporting a bug"
          },
          {
            "id": "agents",
            "icon": "agents",
            "title": "Agents",
            "benefit": "The right agent for each job, all in one place.",
            "text": "Run Claude Code, Codex, Antigravity, OpenCode, Perplexity in Chrome or a local model, and send any of them a message while it works.",
            "command": "$ fleetctl dispatch P1.SS1.SH1.T1 --class claude-code --model haiku",
            "output": "template builder: effort medium (--effort)",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/how-to/#3-dispatch-a-worker-with-each-ship-class",
            "link_text": "Read more: Agent programs"
          },
          {
            "id": "orchestration",
            "icon": "orchestration",
            "title": "Orchestration",
            "benefit": "You decide. The supervisor does the chasing.",
            "text": "One supervisor plans, dispatches, nudges and reviews, and brings to you only what needs a person.",
            "image": "img/director-decisions.webp",
            "alt": "One supervisor. Only the real decisions reach you. A Director above agents in three groups, Mac, Windows and Linux; the lines down are marked handled, and one line goes up to a person with the note 1 decision for you today.",
            "fill": "#141c27",
            "command": "$ fleetctl answer P1.SS1.SH1.T1.D1 --option 1 --words \"Count it as 1.\"",
            "output": "answered P1.SS1.SH1.T1.D1: Count as 1 (price once)",
            "link": "https://cv.princerehman.com/FleetCommand/docs/manuals/instructions/#2-chain-of-command",
            "link_text": "Read more: How the supervisor works"
          }
        ]
      },
      "markup": "<!-- The markup of a section part. {{part}} is the part's name; the content fields are in content.json. An {{#if}} inside a\n     tag wraps one whole attribute. It holds no id of its own, so a page can have the same part twice.\n     bun run parts:build makes the four formats. -->\n<section class=\"{{part}}-section\"{{#if id}} id=\"{{id}}\"{{/if}}{{#if style}} style=\"{{style}}\"{{/if}}>\n  {{#if title}}<h2 class=\"{{part}}-heading\">{{title}}</h2>{{/if}}\n  {{#if intro}}<p class=\"{{part}}-intro\">{{intro}}</p>{{/if}}\n  <div class=\"{{part}}\">\n    {{#each items}}\n    <article class=\"{{part}}-item{{#if @first}} {{part}}-item--feature{{/if}}\" aria-label=\"{{item.title}}\">\n      <div class=\"{{part}}-art\">\n        <div class=\"{{part}}-picture\"{{#if item.fill}} style=\"--picture-fill: {{item.fill}}; --art-fit: contain\"{{/if}}>\n          <div class=\"{{part}}-picture-ph\" aria-hidden=\"true\"><span class=\"{{part}}-svg {{part}}-i-{{item.icon}}\"></span></div>\n          {{#if item.image}}<img src=\"{{item.image}}\" alt=\"{{item.alt}}\" loading=\"lazy\" decoding=\"sync\" onload=\"this.parentNode.classList.add('{{part}}-loaded')\" onerror=\"this.parentNode.classList.add('{{part}}-missing')\">{{/if}}\n        </div>\n      </div>\n      <div class=\"{{part}}-text\">\n        <h3 class=\"{{part}}-kicker\">{{#if item.icon}}<span class=\"{{part}}-icon\" aria-hidden=\"true\"><span class=\"{{part}}-svg {{part}}-i-{{item.icon}}\"></span></span>{{/if}}{{item.title}}</h3>\n        {{#if item.benefit}}<p class=\"{{part}}-title\">{{item.benefit}}</p>{{/if}}\n        {{#if item.text}}<p class=\"{{part}}-copy\">{{item.text}}</p>{{/if}}\n        {{#if item.output}}<pre class=\"{{part}}-snippet\">{{#if item.command}}<span class=\"{{part}}-command\">{{item.command}}</span>{{/if}}{{item.output}}</pre>{{/if}}\n        {{#if item.link}}<p class=\"{{part}}-more\"><a href=\"{{item.link}}\">{{item.link_text}}</a></p>{{/if}}\n      </div>\n    </article>\n    {{/each}}\n  </div>\n</section>\n",
      "layout": ".part {\n  --part-art: 260px;\n  --part-gap: var(--space-5);\n  --part-pad: var(--space-5) var(--space-6);\n  --part-text-gap: var(--space-2);\n  --part-kicker-ink: var(--text);\n  --part-text-ink: var(--text-2);\n  --part-icon-size: 36px;\n  --part-icon-bg: var(--primary-soft);\n  --part-icon-ink: var(--on-primary-soft);\n  --part-radius: var(--radius-control);\n  --part-phone-ratio: 16 / 9;\n  --part-art-align: stretch; /* start: the picture stays square at the top of a tall row */\n  --part-text-align: center; /* start: long words begin at the top */\n\n  display: flex;\n  flex-direction: column;\n  gap: var(--part-gap);\n}\n.part > .part-item {\n  display: grid;\n  grid-template-columns: var(--part-art) minmax(0, 1fr);\n  align-items: stretch;\n  min-width: 0;\n  padding: 0;\n  gap: 0;\n  overflow: hidden;\n}\n.part-item:nth-child(even) {\n  grid-template-columns: minmax(0, 1fr) var(--part-art);\n}\n.part-item:nth-child(even) .part-art {\n  order: 2;\n}\n.part-art {\n  min-width: 0;\n  display: flex;\n  align-items: var(--part-art-align);\n}\n.part-art .part-picture {\n  flex: 1 1 auto;\n  aspect-ratio: auto;\n  min-height: var(--part-art);\n  background: var(--art-fill, var(--surface-2));\n}\n.part-art .part-picture img {\n  object-fit: contain;\n}\n.part-text {\n  display: flex;\n  flex-direction: column;\n  justify-content: var(--part-text-align);\n  gap: var(--part-text-gap);\n  padding: var(--part-pad);\n  min-width: 0;\n}\n.part-text > * {\n  margin: 0;\n}\n.part .part-kicker {\n  display: flex;\n  align-items: center;\n  gap: var(--space-3);\n  color: var(--part-kicker-ink);\n}\n.part .part-icon {\n  display: inline-grid;\n  place-items: center;\n  flex: none;\n  width: var(--part-icon-size);\n  height: var(--part-icon-size);\n  border-radius: var(--part-radius);\n  background: var(--part-icon-bg);\n  color: var(--part-icon-ink);\n}\n.part .part-icon .part-svg {\n  width: 56%;\n  height: 56%;\n}\n.part .part-copy {\n  color: var(--part-text-ink);\n}\n@media (max-width: 760px) {\n  .part > .part-item,\n  .part-item:nth-child(even) {\n    grid-template-columns: minmax(0, 1fr);\n  }\n  .part-item:nth-child(even) .part-art {\n    order: 0;\n  }\n  .part-art .part-picture {\n    min-height: 0;\n    aspect-ratio: var(--part-phone-ratio);\n  }\n  .part {\n    --part-pad: var(--space-4);\n  }\n}\n/* The five jobs in rows: the job is a small label and the benefit line is the large text; words keep a readable width. */\n.part .part-kicker {\n  color: var(--part-text-ink);\n  text-transform: uppercase;\n  letter-spacing: 0.08em;\n}\n.part-item .part-title {\n  font-size: calc(var(--part-size) * 1.6);\n}\n.part-text > * {\n  max-width: 600px;\n}\n"
    }
  ]
};
