// Finds inner functions that hold themselves (task P30.SS1.SH1.T94). Herdr runs the mod in QuickJS, which frees a value when
// its last reference goes. An inner function that calls itself through the variable it is kept in (`const walk = (x) =>
// ... walk(y)`) holds that variable, and the variable holds it: neither goes when the outer function returns, nor does
// anything else the function reads, a whole plan for one. Only the collector frees such a loop, and it runs when the heap
// has grown by half; near the 256 MiB ceiling it never does. Two that call each other hold each other the same way.
// `const walk = function walk(x) { ... walk(y) }` reads its own name instead, which holds nothing.
import ts from "typescript";

export interface SelfHolding {
  line: number;
  names: string[];
}

type Fn = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration;
const isFn = (n: ts.Node): n is Fn =>
  ts.isArrowFunction(n) ||
  ts.isFunctionExpression(n) ||
  ts.isFunctionDeclaration(n);

/** The names a function reads from outside itself. */
function readsOutside(fn: Fn, names: Set<string>): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.Node, hidden: Set<string>) => {
    let h = hidden;
    if (ts.isFunctionLike(n) || ts.isBlock(n)) {
      h = new Set(hidden);
      if (ts.isFunctionLike(n)) {
        if (ts.isFunctionExpression(n) && n.name) h.add(n.name.text);
        for (const p of n.parameters) bound(p.name, h);
      }
      const body = ts.isBlock(n)
        ? n
        : "body" in n && n.body && ts.isBlock(n.body as ts.Node)
          ? (n.body as ts.Block)
          : undefined;
      for (const s of body?.statements ?? []) {
        if (ts.isVariableStatement(s))
          for (const d of s.declarationList.declarations) bound(d.name, h);
        if (ts.isFunctionDeclaration(s) && s.name) h.add(s.name.text);
      }
    }
    if (ts.isIdentifier(n) && names.has(n.text) && !h.has(n.text)) {
      const p = n.parent;
      const isName =
        (ts.isPropertyAccessExpression(p) && p.name === n) ||
        (ts.isPropertyAssignment(p) && p.name === n) ||
        (ts.isMethodDeclaration(p) && p.name === n) ||
        (isFn(p) && p.name === n);
      if (!isName) out.add(n.text);
    }
    ts.forEachChild(n, (c) => visit(c, h));
  };
  visit(fn, new Set());
  return out;
}

function bound(n: ts.BindingName, into: Set<string>) {
  if (ts.isIdentifier(n)) into.add(n.text);
  else
    for (const e of n.elements) if (ts.isBindingElement(e)) bound(e.name, into);
}

/** Every group of inner functions of `source` that hold themselves or each other. */
export function selfHolding(source: string, file = "x.js"): SelfHolding[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: SelfHolding[] = [];
  const scope = (statements: readonly ts.Statement[]) => {
    const fns = new Map<string, Fn>();
    for (const s of statements) {
      if (ts.isFunctionDeclaration(s) && s.name) fns.set(s.name.text, s);
      if (ts.isVariableStatement(s))
        for (const d of s.declarationList.declarations)
          if (ts.isIdentifier(d.name) && d.initializer && isFn(d.initializer))
            fns.set(d.name.text, d.initializer);
    }
    const names = new Set(fns.keys());
    const reads = new Map(
      [...fns].map(([n, f]) => [n, readsOutside(f, names)] as const),
    );
    const reach = (from: string) => {
      const seen = new Set<string>();
      const todo = [...(reads.get(from) ?? [])];
      for (let n = todo.pop(); n !== undefined; n = todo.pop())
        if (!seen.has(n)) {
          seen.add(n);
          todo.push(...(reads.get(n) ?? []));
        }
      return seen;
    };
    const told = new Set<string>();
    for (const n of names) {
      const r = reach(n);
      if (!r.has(n) || told.has(n)) continue;
      const group = [n, ...[...r].filter((x) => x !== n && reach(x).has(n))];
      for (const x of group) told.add(x);
      const at = (fns.get(n) as Fn).getStart(sf);
      found.push({
        line: sf.getLineAndCharacterOfPosition(at).line + 1,
        names: group,
      });
    }
  };
  const walk = (n: ts.Node, inside: boolean) => {
    if (inside && (ts.isBlock(n) || ts.isCaseOrDefaultClause(n)))
      scope(n.statements);
    ts.forEachChild(n, (c) => walk(c, inside || ts.isFunctionLike(n)));
  };
  walk(sf, false);
  return found;
}

if (import.meta.main) {
  // bun test/helpers/self-holding.ts <file...>
  for (const f of process.argv.slice(2)) {
    const src = await Bun.file(f).text();
    for (const x of selfHolding(src, f))
      console.log(
        `${f}:${x.line} ${x.names.join(" <-> ")}  ${src.split("\n")[x.line - 1]?.trim().slice(0, 130)}`,
      );
  }
}
