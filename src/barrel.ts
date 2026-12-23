import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

// undefined marks a module that does more than re-export, so imports from
// it stay as written.
export type BarrelCache = Map<string, Map<string, Target> | undefined>;

type Target = { file: string; name: string };

const SCRIPT = /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/g;
// Only `import A from "lib"`, `import { a, b as c } from "lib"` and both
// at once; never a namespace, side-effect or `import type` one.
const IMPORT =
  /^([ \t]*)import\s+(?:([A-Za-z_$][\w$]*)\s*(?:,\s*\{([^}]*)\}\s*)?|\{([^}]*)\}\s*)from\s*(["'])([^"']+)\5;?/gm;
const REEXPORT = /^export\s*\{([^}]*)\}\s*from\s*(["'])(\.{1,2}\/[^"']+)\2$/;
const COMMENT = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
const BARE = /^[@a-z]/;
const ALIAS = /\s+as\s+/;
const TYPE = /^type\s+/;

function specifiers(list: string): { name: string; local: string }[] {
  return list
    .replace(COMMENT, "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [name = "", local = name] = part.split(ALIAS);
      return { name, local };
    });
}

function readBarrel(file: string): Map<string, Target> | undefined {
  if (!existsSync(file)) return undefined;
  const statements = readFileSync(file, "utf8")
    .replace(COMMENT, "")
    // A statement may span lines: `export {\n  a,\n} from "./a.js"`.
    .split(/;|\n(?=\s*(?:export|import)\b)/)
    .map((statement) => statement.trim())
    .filter(Boolean);
  const targets = new Map<string, Target>();
  for (const statement of statements) {
    const reexport = REEXPORT.exec(statement);
    if (!reexport) return undefined;
    const target = join(dirname(file), reexport[3] ?? "");
    for (const { name, local } of specifiers(reexport[1] ?? "")) {
      if (TYPE.test(name)) continue;
      targets.set(local, { file: target, name });
    }
  }
  return targets;
}

function rewriteImport(
  statement: string,
  indent: string,
  imports: { name: string; local: string }[],
  barrel: Map<string, Target>,
  specifier: string,
): string {
  const lines = [];
  for (const { name, local } of imports) {
    if (TYPE.test(name)) {
      const type = name.replace(TYPE, "");
      const as = local === name ? "" : ` as ${local}`;
      lines.push(
        `${indent}import type { ${type}${as} } from ${JSON.stringify(specifier)};`,
      );
      continue;
    }
    const target = barrel.get(name);
    if (!target) return statement;
    const from = JSON.stringify(target.file);
    lines.push(
      target.name === "default"
        ? `${indent}import ${local} from ${from};`
        : `${indent}import { ${target.name} as ${local} } from ${from};`,
    );
  }
  return lines.join("\n");
}

// compat: Bun drops a barrel's unused components but keeps their CSS
// imports, so a component imports what it uses from the files a barrel
// that only re-exports points at.
export function rewriteBarrelImports(
  source: string,
  importer: string,
  resolveEntry: (specifier: string, importer: string) => string | undefined,
  cache: BarrelCache,
): string {
  return source.replace(
    SCRIPT,
    (_block, open: string, code: string, close: string) => {
      const rewritten = code.replace(
        IMPORT,
        (
          statement,
          indent: string,
          defaultName: string | undefined,
          beside: string | undefined,
          list: string | undefined,
          _quote,
          specifier: string,
        ) => {
          if (!BARE.test(specifier)) return statement;
          const entry = resolveEntry(specifier, importer);
          if (entry === undefined || !entry.includes("node_modules")) {
            return statement;
          }
          if (!cache.has(entry)) cache.set(entry, readBarrel(entry));
          const barrel = cache.get(entry);
          const imports = specifiers(beside ?? list ?? "");
          if (defaultName) {
            imports.unshift({ name: "default", local: defaultName });
          }
          return barrel
            ? rewriteImport(statement, indent, imports, barrel, specifier)
            : statement;
        },
      );
      return `${open}${rewritten}${close}`;
    },
  );
}
