// `bun run parts:fixtures`: build every part in a tiny site of each kind with the real tools and check that all four
// give the same section (task P24.SS2.SH1.T10): the github-pages Jekyll in Docker (the same image and gems the site's
// publish uses, so this runs where Docker does: the Mac), Astro from npm, Handlebars, and the HTML as it is.
// The sites are left in .fleet/parts-fixtures/ to look at. `bun test test/parts-kit.test.ts` does the same comparison
// everywhere, with LiquidJS in place of Jekyll and a stand-in for Astro's runtime.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import Handlebars from "handlebars";
import { GEM_VOLUME, IMAGE } from "./pages-publish.ts";
import { kit, loadPart, normalise, partNames } from "./parts-lib.ts";

const root = join(import.meta.dir, "..");
const work = join(root, ".fleet", "parts-fixtures");
const fixtures = join(root, "test", "fixtures", "parts");

function put(file: string, body: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}
function run(cwd: string, cmd: string, args: string[]) {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    timeout: 600_000,
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1" },
  });
  if (r.error || r.status !== 0)
    throw new Error(
      `${cmd} failed: ${r.error?.message ?? ""}\n${r.stdout}\n${r.stderr}`,
    );
}
const shell = (title: string, body: string) =>
  `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>\n<body style="margin:0">\n${body}\n</body></html>\n`;

const parts = partNames(root).map((n) => loadPart(root, n));
const dirs = {
  jekyll: join(work, "jekyll"),
  astro: join(work, "astro"),
  html: join(work, "html"),
  handlebars: join(work, "handlebars"),
};
for (const d of [
  dirs.jekyll,
  dirs.html,
  dirs.handlebars,
  join(dirs.astro, "src"),
])
  rmSync(d, { recursive: true, force: true });
for (const kind of ["jekyll", "astro"])
  cpSync(join(fixtures, kind), join(work, kind), { recursive: true });

for (const p of parts) {
  const img = join(root, "parts", p.name, "html", "img");
  if (existsSync(img))
    for (const d of [
      dirs.jekyll,
      join(dirs.astro, "public"),
      dirs.html,
      dirs.handlebars,
    ])
      cpSync(img, join(d, "img"), { recursive: true });
  const at = kit.paths(p.name);
  // The files as they stand in parts/, not made afresh: what a person copies is what is checked.
  const file = (kind: string) =>
    readFileSync(join(root, "parts", p.name, at[kind] as string), "utf8");
  const how = kit.usage(p.name);
  const content = JSON.stringify(p.content);
  put(join(dirs.jekyll, "_includes", `${p.name}.html`), file("jekyll"));
  put(join(dirs.jekyll, "_data", `${p.name}.json`), content);
  put(
    join(dirs.jekyll, `${p.name}.html`),
    `---\n---\n${shell("Jekyll", how.jekyll?.code as string)}`,
  );
  put(
    join(dirs.astro, "src/components", basename(at.astro as string)),
    file("astro"),
  );
  put(join(dirs.astro, "src/data", `${p.name}.json`), content);
  const [, imports, use] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(
    how.astro?.code as string,
  ) as RegExpExecArray;
  put(
    join(dirs.astro, "src/pages", `${p.name}.astro`),
    `---\n${imports}\n---\n${shell("Astro", use as string)}`,
  );
  put(join(dirs.html, `${p.name}.html`), shell("HTML", file("html")));
  const hb = Handlebars.create();
  hb.registerPartial(p.name, file("handlebars"));
  put(
    join(dirs.handlebars, `${p.name}.html`),
    shell("Handlebars", hb.compile(how.handlebars?.code)({ data: p.content })),
  );
}

run(dirs.jekyll, "docker", [
  "run",
  "--rm",
  "--mount",
  `type=bind,source=${dirs.jekyll},target=/work`,
  "-v",
  `${GEM_VOLUME}:/usr/local/bundle`,
  IMAGE,
  "bash",
  "-c",
  "set -e; gem list -i github-pages >/dev/null || gem install -N github-pages >/dev/null; jekyll build -s /work -d /work/_site",
]);
run(dirs.astro, "bun", ["install"]);
run(dirs.astro, "bun", ["run", "--bun", "astro", "build"]);

let wrong = 0;
for (const p of parts) {
  const built: Record<string, string> = {
    jekyll: join(dirs.jekyll, "_site", `${p.name}.html`),
    astro: join(dirs.astro, "dist", `${p.name}.html`),
    handlebars: join(dirs.handlebars, `${p.name}.html`),
  };
  const html = normalise(
    readFileSync(join(dirs.html, `${p.name}.html`), "utf8"),
  );
  for (const [kind, f] of Object.entries(built)) {
    const same = existsSync(f) && normalise(readFileSync(f, "utf8")) === html;
    if (!same) wrong++;
    console.log(
      `${same ? "same" : "DIFFERENT"}  ${p.name}  ${kind} against html  ${f}`,
    );
  }
}
console.log(`parts fixtures: ${parts.length} parts, ${wrong} difference(s)`);
process.exit(wrong ? 1 : 0);
