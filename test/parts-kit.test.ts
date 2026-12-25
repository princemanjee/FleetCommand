// The section parts kit (task P24.SS2.SH1.T10): one source per part, four generated formats, and clones.
import { afterAll, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloneArgs, runClone } from "../scripts/parts-clone.ts";
import { handleGallery } from "../scripts/parts-gallery.ts";
import {
  buildParts,
  kit,
  loadPart,
  normalise,
  partNames,
  staleOutputs,
} from "../scripts/parts-lib.ts";
import { type Format, renderAs } from "./parts-render.ts";

const repo = join(import.meta.dir, "..");
const SHIPPED = ["five-jobs-bento", "five-jobs-cards", "five-jobs-rows"];
const FORMATS: Format[] = ["jekyll", "astro", "html", "handlebars"];
const read = (f: string) => readFileSync(join(repo, f), "utf8");

const temps: string[] = [];
/** A copy of what the kit reads, so a clone never lands in this repository. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "parts-kit-"));
  temps.push(dir);
  for (const d of [
    "parts",
    "assets/parts",
    "assets/css",
    "assets/img/home",
    "_includes",
    "docs/parts",
  ])
    cpSync(join(repo, d), join(dir, d), { recursive: true });
  for (const n of partNames(dir))
    if (!SHIPPED.includes(n))
      rmSync(join(dir, "parts", n), { recursive: true, force: true });
  buildParts(dir);
  return dir;
}
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

describe("the shipped parts", () => {
  test("the three Five jobs looks are parts", () => {
    for (const n of SHIPPED) expect(partNames(repo)).toContain(n);
  });

  test("the committed exports and gallery data are what the sources make now (bun run parts:build)", () => {
    expect(staleOutputs(repo)).toEqual([]);
  });

  test("each shipped part takes its layout from the home page's own stylesheet, so there is one source", () => {
    for (const look of ["cards", "bento", "rows"]) {
      const j = JSON.parse(read(`parts/five-jobs-${look}/part.json`));
      expect(j.layout).toBe(`../../assets/css/look-${look}.css`);
      const css = kit.css(loadPart(repo, `five-jobs-${look}`));
      const first = /--look-\w+-([\w-]+): ([^;]+);/.exec(
        read(`assets/css/look-${look}.css`),
      );
      expect(css).toContain(`--five-jobs-${look}-${first?.[1]}: ${first?.[2]}`);
    }
  });

  test("no export depends on this site: no site class, no unfilled placeholder", () => {
    for (const n of SHIPPED)
      for (const [path, text] of Object.entries(
        kit.exports(loadPart(repo, n)),
      )) {
        expect(text, path).not.toMatch(/[."\s](hyp|look|home)-[a-z]/);
        expect(text, path).not.toMatch(/\{\{part\}\}|\.part\b|--part-/);
      }
  });

  test("every custom property a part uses is defined in it", () => {
    for (const n of SHIPPED) {
      const css = kit.css(loadPart(repo, n));
      for (const m of css.matchAll(/var\((--[\w-]+)(,)?/g))
        if (!m[2]) expect(css, `${n} ${m[1]}`).toContain(`${m[1]}:`);
    }
  });
});

describe("the pictures", () => {
  test("are files in the repository, beside each part's HTML and the gallery, never loaded from a live site", () => {
    for (const n of SHIPPED) {
      const part = loadPart(repo, n);
      const named = part.content.items.flatMap((i) => i.image ?? []);
      expect(named.length).toBeGreaterThan(0);
      for (const f of named) {
        expect(f).toMatch(/^img\/[\w.-]+$/);
        expect(existsSync(join(repo, "parts", n, "html", f)), f).toBe(true);
        expect(
          existsSync(join(repo, "assets/parts/img", n, f.slice(4))),
          f,
        ).toBe(true);
      }
      for (const [path, text] of Object.entries(kit.exports(part)))
        expect(text, path).not.toMatch(/<img[^>]*src="https?:/);
    }
  });

  test("every item has its icon panel, which goes only once its picture has loaded, so a late or missing one is no black box", () => {
    for (const n of SHIPPED) {
      const part = loadPart(repo, n);
      const html = kit.exports(part)[`html/${n}.html`] as string;
      expect(
        html.match(new RegExp(`class="${n}-picture-ph"`, "g"))?.length,
      ).toBe(part.content.items.length);
      for (const img of html.match(/<img[^>]*>/g) ?? []) {
        expect(img).toContain(
          `onload="this.parentNode.classList.add('${n}-loaded')"`,
        );
        expect(img).toContain(
          `onerror="this.parentNode.classList.add('${n}-missing')"`,
        );
      }
      expect(kit.css(part)).toMatch(
        new RegExp(`\\.${n}-loaded \\.${n}-picture-ph \\{\\s*display: none;`),
      );
    }
  });

  test("a clone brings its pictures, says which one is missing, and leaves none behind when it is deleted", () => {
    const root = scratch();
    expect(runClone(root, ["five-jobs-cards", "pics"]).error).toBeUndefined();
    const mine = join(root, "parts/pics/html/img/agents-own-copy.webp");
    expect(readFileSync(mine)).toEqual(
      readFileSync(join(repo, "assets/img/home/agents-own-copy.webp")),
    );
    rmSync(mine);
    expect(() => buildParts(root)).toThrow("agents-own-copy.webp");
    rmSync(join(root, "parts/pics"), { recursive: true });
    buildParts(root);
    expect(existsSync(join(root, "assets/parts/img/pics"))).toBe(false);
  });
});

describe("every format renders the same", () => {
  for (const n of SHIPPED)
    test(n, async () => {
      const part = loadPart(repo, n);
      const html = normalise(await renderAs(part, "html"));
      expect(html.match(/<article/g)?.length).toBe(5);
      expect(html).toContain("Five jobs that usually take five tools");
      for (const f of FORMATS)
        expect(normalise(await renderAs(part, f)), f).toBe(html);
    });

  test("a part holds no id of its own in any format, so a page can have it twice, and every icon it names is drawn", async () => {
    for (const n of SHIPPED) {
      const part = loadPart(repo, n);
      for (const f of FORMATS) {
        const section = normalise(await renderAs(part, f));
        expect(section, `${n} ${f}`).not.toMatch(
          /\s(id|aria-labelledby|for)="|href="#/,
        );
        for (const i of part.content.items)
          expect(section, `${n} ${f}`).toContain(`${n}-i-${i.icon}"`);
      }
      // With async decoding Chrome painted the dark backing before the picture: a black box.
      expect(part.markup).toContain('decoding="sync"');
      const css = kit.css(part);
      for (const i of part.content.items)
        expect(css).toContain(`.${n}-i-${i.icon} {`);
    }
  });

  test("awkward words, missing fields and an own id render the same and are escaped", async () => {
    const part = loadPart(repo, "five-jobs-bento");
    part.content = {
      id: "mine",
      title: `Tom & "Jerry" <b>'s`,
      style: "--five-jobs-bento-hue: 90",
      items: [
        { id: "a", icon: "coding", title: "Only a title", text: "" },
        {
          id: "b",
          icon: "bugs",
          title: "A <script>alert(1)</script> {x} {{y}}",
          output: "one\n  two",
        },
      ],
    };
    const raw = await renderAs(part, "html");
    expect(raw).toMatch(/<section[^>]* id="mine"/);
    expect(raw).not.toContain("<script>alert");
    expect(raw).toContain("one\n  two");
    expect(raw.match(/<article[^>]*item--feature/g)?.length).toBe(1);
    for (const f of FORMATS) {
      const out = await renderAs(part, f);
      expect(out, f).not.toContain("<script>alert");
      expect(normalise(out), f).toBe(normalise(raw));
    }
  });
});

describe("parts:clone", () => {
  test("the owner's command makes a new part in all four formats and lists it in the gallery", async () => {
    const root = scratch();
    const r = runClone(root, [
      "five-jobs-cards",
      "my-cards",
      "--hue",
      "30",
      "--font",
      "serif",
    ]);
    expect(r.error).toBeUndefined();
    for (const f of [
      "part.json",
      "markup.html",
      "layout.css",
      "content.json",
      "jekyll/my-cards.html",
      "astro/MyCards.astro",
      "html/my-cards.html",
      "handlebars/my-cards.hbs",
    ])
      expect(existsSync(join(root, "parts/my-cards", f)), f).toBe(true);
    const part = loadPart(root, "my-cards");
    const css = kit.css(part);
    expect(css).toContain("--my-cards-hue: 30;");
    expect(css).toMatch(/--my-cards-font: [^;]*Georgia[^;]*serif;/);
    expect(css).not.toContain("five-jobs");
    const data = readFileSync(join(root, "assets/parts/parts.data.js"), "utf8");
    for (const n of [...SHIPPED, "my-cards"])
      expect(data).toContain(`"name": "${n}"`);
    const html = normalise(await renderAs(part, "html"));
    for (const f of FORMATS)
      expect(normalise(await renderAs(part, f)), f).toBe(html);
    expect(staleOutputs(root)).toEqual([]);
  });

  test("a clone with no options differs from its base only by its name", () => {
    for (const n of SHIPPED) {
      const base = loadPart(repo, n);
      const same = kit.clone(base, "zz-copy", {});
      expect(kit.css(same).replaceAll("zz-copy", n)).toBe(kit.css(base));
    }
  });

  test("every look option lands in the stylesheet", () => {
    const { from, name, options } = cloneArgs(
      "five-jobs-cards c --hue 120 --heading-font mono --size 18 --radius 0 --density compact --card outline --mode light --set columns=4".split(
        " ",
      ),
    );
    const css = kit.css(kit.clone(loadPart(repo, from), name, options));
    for (const s of [
      "--c-hue: 120;",
      "--c-size: 18px;",
      "--c-corner: 0px;",
      "--c-density: 0.75;",
      "--c-card-shadow: none;",
      "--c-columns: 4;",
      "color-scheme: light;",
    ])
      expect(css, s).toContain(s);
    expect(css).toMatch(/--c-heading-font: [^;]*monospace;/);
    // The breakpoints still narrow the columns: the set value replaces the first one only.
    expect(css).toMatch(/@media[^{]+\{\s*\.c \{\s*--c-columns: 2;/);
  });

  test("a clone of a clone keeps its look, and an edited clone rebuilds from its own files", () => {
    const root = scratch();
    expect(
      runClone(root, ["five-jobs-cards", "one", "--hue", "30"]).error,
    ).toBeUndefined();
    expect(
      runClone(root, ["one", "two", "--radius", "2"]).error,
    ).toBeUndefined();
    const css = kit.css(loadPart(root, "two"));
    expect(css).toContain("--two-hue: 30;");
    expect(css).toContain("--two-corner: 2px;");
    const f = join(root, "parts/two/layout.css");
    writeFileSync(
      f,
      `${readFileSync(f, "utf8")}\n.part-item { rotate: 1deg; }\n`,
    );
    expect(staleOutputs(root).length).toBeGreaterThan(0);
    buildParts(root);
    expect(
      readFileSync(join(root, "parts/two/handlebars/two.hbs"), "utf8"),
    ).toContain(".two-item { rotate: 1deg; }");
  });

  test("a bad request says what is wrong and writes nothing", () => {
    const root = scratch();
    const before = readdirSync(join(root, "parts"));
    for (const [args, words] of [
      [["nope", "x"], "no part named nope"],
      [["five-jobs-cards", "My Cards"], "lower-case"],
      [["five-jobs-cards", "../evil"], "lower-case"],
      [["../parts/five-jobs-cards", "x"], "no part named"],
      [["five-jobs-cards", "shared"], "shared"],
      [["five-jobs-cards", "five-jobs-rows"], "already"],
      [["five-jobs-cards", "x", "--hue", "red"], "--hue"],
      [["five-jobs-cards", "x", "--hue"], "--hue needs a value"],
      [["five-jobs-cards", "x", "--card", "wavy"], "raised"],
      [["five-jobs-cards", "x", "--font", "a;} body{"], "--font"],
      [["five-jobs-cards", "x", "--glow", "1"], "--glow"],
      [["five-jobs-cards", "x", "--set", "nope=1"], "nope"],
      [["five-jobs-cards", "x", "--set", "gap=1px;}"], "--set"],
      [["five-jobs-cards"], "Usage"],
    ] as [string[], string][])
      expect(runClone(root, args).error, args.join(" ")).toContain(words);
    expect(readdirSync(join(root, "parts"))).toEqual(before);
  });
});

describe("the gallery", () => {
  test("the page is in the docs, linked from the navigation, and loads the kit and the parts", () => {
    const page = read("docs/parts/index.html");
    for (const f of ["kit.js", "parts.data.js", "gallery.js", "gallery.css"])
      expect(page).toContain(`../../assets/parts/${f}`);
    expect(read("_data/nav.yml")).toContain("url: /docs/parts/");
    // A link in a preview opens a new tab; without this it replaced the preview.
    const js = read("assets/parts/gallery.js");
    expect(js).toContain('<base target="_blank">');
    expect(js).toContain("allow-popups");
    expect(js).not.toContain("allow-scripts");
  });

  test("the command the page shows is one parts:clone takes, with the same result", () => {
    const base = loadPart(repo, "five-jobs-bento");
    const options = {
      hue: 30,
      font: "Avenir Next, sans-serif",
      card: "flat",
      density: 1.2,
      set: { gap: "10px" },
    };
    const line = kit.command("five-jobs-bento", "mine", options);
    const words = [...line.matchAll(/'([^']*)'|(\S+)/g)].map(
      (m) => m[1] ?? (m[2] as string),
    );
    expect(words.slice(0, 3)).toEqual(["bun", "run", "parts:clone"]);
    const a = cloneArgs(words.slice(3));
    expect(kit.css(kit.clone(base, a.name, a.options))).toBe(
      kit.css(kit.clone(base, "mine", options)),
    );
  });

  test("the local gallery writes the clone, and only for its own page", async () => {
    const root = scratch();
    const post = (body: unknown, headers: Record<string, string>) =>
      handleGallery(
        root,
        new Request("http://127.0.0.1:4600/clone", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        }),
      );
    const ask = {
      from: "five-jobs-cards",
      name: "from-page",
      options: { hue: 30 },
    };
    const own = { origin: "http://127.0.0.1:4600", host: "127.0.0.1:4600" };
    expect(
      (await post(ask, { ...own, origin: "https://evil.example" })).status,
    ).toBe(403);
    expect((await post(ask, { ...own, host: "evil.example" })).status).toBe(
      403,
    );
    expect(partNames(root)).not.toContain("from-page");
    const ok = await post(ask, own);
    expect(ok.status).toBe(200);
    expect(partNames(root)).toContain("from-page");
    expect((await post(ask, own)).status).toBe(400);
    const get = async (p: string) =>
      handleGallery(
        root,
        new Request(`http://127.0.0.1:4600${p}`, {
          headers: { host: "127.0.0.1:4600" },
        }),
      );
    expect((await get("/assets/parts/parts.data.js")).status).toBe(200);
    expect((await get("/docs/parts/")).status).toBe(200);
    expect((await get("/parts/shared/theme.css")).status).toBe(404);
    expect((await get("/assets/..%2f..%2fpackage.json")).status).toBe(404);
  });

  test("the zip a published page hands over holds the same files the command writes", () => {
    const part = kit.clone(loadPart(repo, "five-jobs-cards"), "z", {});
    const files = kit.files(part);
    const text = Buffer.from(kit.zip("parts/z/", files)).toString("utf8");
    for (const [p, body] of Object.entries(files)) {
      expect(text).toContain(`parts/z/${p}`);
      expect(text).toContain(body);
    }
  });
});
