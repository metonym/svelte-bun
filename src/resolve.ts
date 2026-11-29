import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

// undefined where no package is installed, so the lookup walks on to the
// parent's node_modules.
export type ExportsCache = Map<string, object | undefined>;

function readExports(root: string): object | undefined {
  const manifest = join(root, "package.json");
  if (!existsSync(manifest)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(manifest, "utf8"));
  if (typeof parsed !== "object" || parsed === null) return {};
  const exports = "exports" in parsed ? parsed.exports : undefined;
  return typeof exports === "object" && exports !== null ? exports : {};
}

function conditionEntry(
  exports: object,
  subpath: string,
  conditions: readonly string[],
): string | undefined {
  const entry: unknown = Object.entries(exports).find(
    ([key]) => key === subpath,
  )?.[1];
  if (typeof entry !== "object" || entry === null) return undefined;
  const targets = new Map(Object.entries(entry));
  for (const condition of conditions) {
    const target: unknown = targets.get(condition);
    if (typeof target === "string") return target;
  }
  return undefined;
}

// Node's order, so it matches Bun's: the first key of the package's own
// that's active wins, and a nested map is matched the same way.
function matchTarget(
  target: unknown,
  active: ReadonlySet<string>,
): string | undefined {
  if (typeof target === "string") return target;
  if (typeof target !== "object" || target === null) return undefined;
  for (const [condition, value] of Object.entries(target)) {
    if (!active.has(condition)) continue;
    const found = matchTarget(value, active);
    if (found !== undefined) return found;
  }
  return undefined;
}

// By walking node_modules, not Bun.resolveSync, which at runtime runs the
// plugin's own onResolve. The real path, since Bun keys a module by it: a
// symlinked copy found here and the same copy Bun resolves are one module.
export function findSvelteRoot(from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const root = join(dir, "node_modules", "svelte");
    if (existsSync(join(root, "package.json"))) return realpathSync(root);
    if (dir === dirname(dir)) return undefined;
  }
}

// undefined where no Svelte resolves, so the import falls back to Bun.
export type SvelteRoots = Map<string, string | undefined>;

// `svelte` and `svelte/*` by the side's conditions, since Bun's own
// runtime takes them only from --conditions; from the copy `from`
// resolves; undefined leaves the import to Bun.
export function resolveSvelte(
  specifier: string,
  from: string,
  active: ReadonlySet<string>,
  caches: { roots: SvelteRoots; exports: ExportsCache },
): string | undefined {
  if (!caches.roots.has(from)) caches.roots.set(from, findSvelteRoot(from));
  const root = caches.roots.get(from);
  if (root === undefined) return undefined;
  if (!caches.exports.has(root)) caches.exports.set(root, readExports(root));
  const exports = caches.exports.get(root) ?? {};
  const subpath = `.${specifier.slice("svelte".length)}`;
  const entry: unknown = Object.entries(exports).find(
    ([key]) => key === subpath,
  )?.[1];
  const target = matchTarget(entry, active);
  return target === undefined ? undefined : join(root, target);
}

// Bun's dev server ignores a plugin's conditions, and its runtime takes
// them only from --conditions, so the plugin resolves them itself.
export function resolveCondition(
  specifier: string,
  importer: string,
  conditions: readonly string[],
  cache: ExportsCache,
): string | undefined {
  const parts = specifier.split("/");
  const name = specifier.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : (parts[0] ?? specifier);
  const subpath = `.${specifier.slice(name.length)}`;
  for (let dir = dirname(importer); ; dir = dirname(dir)) {
    const root = join(dir, "node_modules", name);
    if (!cache.has(root)) cache.set(root, readExports(root));
    const exports = cache.get(root);
    if (exports !== undefined) {
      const target = conditionEntry(exports, subpath, conditions);
      return target === undefined ? undefined : join(root, target);
    }
    if (dir === dirname(dir)) return undefined;
  }
}
