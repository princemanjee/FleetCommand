// Renders a part's export the way each framework would, for the parts tests (task P24.SS2.SH1.T10): Handlebars with
// Handlebars itself, the Jekyll include with LiquidJS in its Jekyll mode, the Astro component with Astro's own
// compiler and a small stand-in for Astro's runtime. `bun run parts:fixtures` builds the same parts with the real
// Jekyll and the real Astro.
import { transform } from "@astrojs/compiler";
import Handlebars from "handlebars";
import { Liquid } from "liquidjs";
import { kit, type Part } from "../scripts/parts-lib.ts";

export type Format = "jekyll" | "astro" | "html" | "handlebars";

const esc = (s: unknown) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&#34;")
    .replace(/'/g, "&#39;");

class Raw {
  constructor(readonly html: string) {}
}

function show(v: unknown): string {
  if (v instanceof Raw) return v.html;
  if (Array.isArray(v)) return v.map(show).join("");
  if (typeof v === "function") return show(v());
  if (v === undefined || v === null || v === false || v === "") return "";
  return esc(v);
}

async function astro(source: string, props: object): Promise<string> {
  const { code, diagnostics } = await transform(source, {
    filename: "/Part.astro",
    internalURL: "astro-runtime",
  });
  const errors = diagnostics.filter((d) => d.severity === 1);
  if (errors.length) throw new Error(errors.map((d) => d.text).join("; "));
  const js = new Bun.Transpiler({ loader: "ts" })
    .transformSync(code)
    .replace(/^\s*import[\s\S]*?from\s*["'][^"']+["'];?/gm, "")
    .replace(/^\s*import\s*["'][^"']+["'];?/gm, "")
    .replace(/^export default .*$/gm, "")
    .replace(/^export (const|var|let) /gm, "$1 ")
    .replace(/^export \{[\s\S]*?\};?/gm, "");
  const name = /(?:const|var|let) (\$\$\w+) = (?:\$\$)?createComponent/.exec(
    js,
  )?.[1];
  if (!name) throw new Error(`no component in the compiled Astro:\n${js}`);
  const render = (parts: TemplateStringsArray, ...values: unknown[]) =>
    new Raw(parts.map((p, i) => p + show(values[i])).join(""));
  const attribute = (v: unknown, k: string) =>
    new Raw(v === undefined || v === null ? "" : ` ${k}="${esc(v)}"`);
  const component = (
    _result: unknown,
    _name: string,
    _type: unknown,
    _props: unknown,
    slots: { default: () => unknown },
  ) => slots.default();
  const names: Record<string, unknown> = {
    render,
    createAstro: () => ({}),
    createMetadata: () => ({}),
    createComponent: (f: unknown) => f,
    maybeRenderHead: () => "",
    renderHead: () => "",
    addAttribute: attribute,
    renderComponent: component,
  };
  const runtime: Record<string, unknown> = { Fragment: Symbol("Fragment") };
  for (const [k, v] of Object.entries(names)) {
    runtime[k] = v;
    runtime[`$$${k}`] = v;
  }
  const made = new Function(...Object.keys(runtime), `${js}\nreturn ${name};`)(
    ...Object.values(runtime),
  ) as (...a: unknown[]) => unknown;
  // Astro's compiled code asks for its props with either (props, slots) or (site, props, slots).
  const result = {
    createAstro: (...a: unknown[]) => ({
      props: a.length === 3 ? a[1] : a[0],
    }),
  };
  return show(made(result, props, {}));
}

/** The export's HTML with the part's own sample content. */
export async function renderAs(part: Part, kind: Format): Promise<string> {
  const file = Object.entries(kit.exports(part)).find(([p]) =>
    p.startsWith(`${kind}/`),
  )?.[1] as string;
  if (kind === "html") return file;
  if (kind === "handlebars") {
    const hb = Handlebars.create();
    hb.registerPartial(part.name, file);
    return hb.compile(`{{> ${part.name} data}}`)({ data: part.content });
  }
  if (kind === "jekyll") {
    const engine = new Liquid({
      jekyllInclude: true,
      dynamicPartials: false,
      templates: { [`${part.name}.html`]: file },
    });
    const keys = Object.keys(part.content)
      .map((k) => `${k}=site.data.part.${k}`)
      .join(" ");
    return engine.parseAndRender(`{% include ${part.name}.html ${keys} %}`, {
      site: { data: { part: part.content } },
    });
  }
  return astro(file, part.content);
}
