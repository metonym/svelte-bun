import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import type { BunPlugin, OnLoadArgs } from "bun";
import type { CompileOptions } from "svelte/compiler";

import { type BarrelCache, rewriteBarrelImports } from "./barrel.ts";
import { loadBunfigSettings, type Override } from "./bunfig.ts";
import {
  type CacheOptions,
  type CompileCache,
  createCompileCache,
  parseCacheOption,
  pathKey,
  preprocessSalt,
} from "./cache.ts";
import {
  type A11yMode,
  compileComponent,
  type CompileWarning,
  formatWarning,
  parseA11yMode,
  RUNE_MODULE,
  type Side,
  type SvelteCompiler,
  toSvelteMajor,
} from "./component.ts";
import {
  compilerOptionsByEnv,
  entryFile,
  hasDom,
  productionByEnv,
  warn,
  workingDirectory,
} from "./env.ts";
import { SvelteBunError } from "./errors.ts";
import { esmEnvModule, inlineEsmEnv } from "./esm-env.ts";
import type * as Pool from "./pool.ts";
import {
  type ExportsCache,
  findSvelteRoot,
  resolveCondition,
  resolveSvelte,
  type SvelteRoots,
} from "./resolve.ts";

export type { CacheOptions } from "./cache.ts";

/**
 * Compiler options for one file, given its path, its preprocessed source,
 * and its compiler options so far: the static `compilerOptions` with
 * bunfig.toml's overrides merged in; undefined adds none.
 */
export type DynamicCompileOptions = (file: {
  readonly filename: string;
  readonly code: string;
  readonly compileOptions: Readonly<Record<string, unknown>>;
}) => Readonly<CompileOptions> | undefined;

/**
 * The options a plugin compiles with, its own merged over
 * `svelte.config.*`, as `plugin.api.options` gives them to other tools.
 */
export type ResolvedSvelteOptions = {
  readonly root: string;
  readonly extensions: readonly string[];
  readonly preprocess: unknown;
  readonly compilerOptions: Readonly<Record<string, unknown>> | undefined;
  readonly css: "external" | "injected";
  readonly conditions: readonly string[];
  readonly cache: boolean | string | CacheOptions;
  readonly cacheKey:
    ((path: string, source: string) => string | undefined) | undefined;
  readonly dynamicCompileOptions: DynamicCompileOptions | undefined;
  readonly dedupe: boolean;
  readonly a11y: "svelte5" | "legacy";
};

/**
 * svelte-bun's plugin, whose `api.options` tells other tools, such as a
 * type checker or an editor's config, what it compiles with.
 */
export type SveltePlugin = BunPlugin & {
  readonly api: { readonly options: ResolvedSvelteOptions };
};

/**
 * Options for `svelte()`; the bunfig entries read `svelte.config.js` and
 * bunfig.toml's `[svelte-bun]`.
 */
export type SvelteBunOptions = {
  /**
   * Where `svelte.config.js`, bunfig.toml and `svelte` resolve from.
   * @default the working directory
   */
  root?: string;
  /**
   * Whether to drop Svelte's dev checks, HMR, and dev-only runtime code.
   * @default NODE_ENV === "production"
   */
  production?: boolean;
  /**
   * @default what the dev server asks for; at runtime, "client" with a DOM,
   * "server" in a test file marked `@vitest-environment node`;
   * else "client"
   */
  side?: Side;
  /** @default svelte.config.js's */
  preprocess?: unknown;
  /**
   * The file extensions compiled as components, such as `".md"` for
   * pages a preprocessor turns into components.
   * @default svelte.config.js's, else [".svelte"]
   */
  extensions?: readonly string[];
  /** @default svelte.config.js's */
  compilerOptions?: Readonly<CompileOptions>;
  /**
   * Compiler options for one file, merged over `compilerOptions` and
   * bunfig.toml's overrides, as vite-plugin-svelte's hook of the same
   * name gives them.
   * @default svelte.config.js's `vitePlugin.dynamicCompileOptions`
   */
  dynamicCompileOptions?: DynamicCompileOptions;
  /**
   * Whether `svelte` and `svelte/*` resolve from `root` for every file
   * that imports them, as Vite's `dedupe` does. On Svelte 5 it costs the
   * dev server its hot updates.
   * @default true on Svelte 3 and 4, which have no HMR; false on 5
   */
  dedupe?: boolean;
  /**
   * On Svelte 3 and 4, `"svelte5"` drops the a11y warnings Svelte 5 skips
   * on an element with a spread attribute; `"legacy"` keeps them. No
   * effect on Svelte 5.
   * @default svelte.config.js's `svelteBun.a11y`, then bunfig.toml's;
   * else "svelte5"
   */
  a11y?: "svelte5" | "legacy";
  /**
   * `"external"` writes the CSS beside the component, so its relative
   * `@import`s resolve; `"injected"` keeps it in the JS. It wins over a
   * static `compilerOptions.css`; a `css` from an override,
   * `dynamicCompileOptions` or SVELTE_BUN_COMPILER_OPTIONS wins over it
   * for that file.
   * @default `compilerOptions.css`, else "external"
   */
  css?: "external" | "injected";
  /**
   * Export conditions, first match wins; a custom renderer puts
   * `svelte-custom-renderer` first.
   * @default ["svelte"]
   */
  conditions?: readonly string[];
  /**
   * @default svelte.config.js's `onwarn(warning, defaultHandler)`, as
   * vite-plugin-svelte calls it; else prints each warning, except
   * under node_modules
   */
  onwarn?: (warning: string, path: string) => void;
  /**
   * Source to compile instead of the file's, before preprocessing, as
   * carbon-preprocess-svelte's `optimizeCarbonBun()` provides.
   */
  load?: (path: string) => { code: string } | string | undefined;
  /**
   * Keep each component's preprocessed and compiled output on disk, so a
   * warm build or test run skips both: `true` for
   * `node_modules/.cache/svelte-bun` under `root`, a directory, or
   * `{ dir, maxAge }`. An entry unread for `maxAge`, 7 days unless set,
   * is removed.
   * @default svelte.config.js's `svelteBun.cache`, then bunfig.toml's
   * `[svelte-bun]` cache; else on in Bun's dev server and in Bun's
   * runtime, as `svelte-bun/register` runs, and off in `Bun.build`
   */
  cache?: boolean | string | CacheOptions;
  /**
   * Inputs from outside the file that change its preprocessed output,
   * such as the source of files a preprocessor inlines, as one string.
   */
  cacheKey?: (path: string, source: string) => string | undefined;
  /**
   * How many worker threads one `Bun.build` also compiles on. They
   * start once the build has compiled for a while on its own thread, so a
   * small or a warm build starts none, and stop when it ends. The dev
   * server and the runtime use none.
   * @default 0
   */
  workers?: number;
};

// As vite-plugin-svelte calls it, so one config serves both: the
// warning, and the handler that prints it.
type ConfigOnwarn = (
  warning: CompileWarning,
  defaultHandler: (warning?: unknown) => void,
) => void;

type Config = {
  preprocess?: unknown;
  extensions?: readonly string[];
  compilerOptions?: Readonly<Record<string, unknown>>;
  dynamicCompileOptions?: DynamicCompileOptions;
  onwarn?: ConfigOnwarn;
  cache?: ReturnType<typeof parseCacheOption>;
  a11y?: A11yMode;
  overrides: readonly Override[];
};

type Setup = {
  // perf[warm start]: loaded on the first miss, so a run that every
  // compile hits never loads it: 123 to 41 ms for a process rendering one
  // cached component.
  compiler: () => SvelteCompiler;
  version: string;
  major: number;
  preprocess: unknown;
  compilerOptions: Readonly<Record<string, unknown>> | undefined;
  renderer: string | undefined;
  conditions: readonly string[];
  dedupe: boolean;
};

// perf[cold build]: a worker loads Svelte's compiler, 62 to 79 ms, then
// runs it slowly until it warms up: a build of 1,000 small components,
// 1.9 s, ended no sooner on four that started after 150 ms.
const POOL_AFTER_MS = 500;

const SVELTE_SPECIFIER = /^svelte(\/|$)/;
// Vitest's and Jest's per-file comment, matched anywhere in the file,
// since Bun's test runner reads it there too.
const NODE_ENVIRONMENT = /@(?:vitest|jest)-environment\s+node\b/;
const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const BARE = /^[@a-z]/;
const ESM_ENV = /^esm-env$/;
const ANY = /.*/;
const SVELTE_RUNTIME =
  /[\\/]node_modules[\\/]svelte[\\/]src[\\/](?!compiler[\\/]).+\.js$/;
// `Foo.svelte?client` loads a copy compiled for that side, in a namespace
// of its own, since Bun keys a module by its path and namespace: both
// copies live in one process. What a copy imports takes its side.
const SIDE_SUFFIX = /\?(client|server)$/;
const SIDE_NAMESPACE = /^svelte-bun-(client|server)$/;
const NAMESPACED = /^svelte-bun-(?:client|server):/;
const namespaceOf = (side: Side) => `svelte-bun-${side}`;
const sideOf = (match: RegExpExecArray | null): Side | undefined =>
  match?.[1] === "server" ? "server" : match ? "client" : undefined;
// Bun names a namespaced importer `<namespace>:<path>`, which no
// directory lookup would find.
const importerPath = (importer: string) => importer.replace(NAMESPACED, "");
// Svelte's runtime files that belong to one side, so a copy for the other
// side in the same process gets the right `BROWSER`.
const RUNTIME_SIDE =
  /[\\/]svelte[\\/]src[\\/](?:internal[\\/]|index-|legacy[\\/]legacy-)(client|server)(?:[\\/]|\.js$)/;
const NODE_MODULES = /[\\/]node_modules[\\/]/;
const RELATIVE = /^\.\.?([\\/]|$)/;
const CONFIG_FILES = [
  "svelte.config.js",
  "svelte.config.mjs",
  "svelte.config.ts",
];
const SVELTE_BUN_KEYS = new Set(["cache", "a11y"]);

function parseConfig(module: unknown, file: string): Omit<Config, "overrides"> {
  const config =
    typeof module === "object" && module !== null && "default" in module
      ? module.default
      : undefined;
  if (typeof config !== "object" || config === null) return {};
  const parsed: Omit<Config, "overrides"> = {};
  if ("preprocess" in config) parsed.preprocess = config.preprocess;
  if ("extensions" in config) {
    const extensions = config.extensions;
    if (
      !Array.isArray(extensions) ||
      !extensions.every((e) => typeof e === "string" && e.startsWith("."))
    ) {
      throw new SvelteBunError(
        "SB_CONFIG_INVALID",
        `svelte-bun config: ${basename(file)}: extensions is ${JSON.stringify(extensions)}: make it a list such as [".svelte", ".md"]`,
      );
    }
    parsed.extensions = extensions.map(String);
  }
  if ("compilerOptions" in config) {
    const options = config.compilerOptions;
    if (typeof options !== "object" || options === null) {
      throw new SvelteBunError(
        "SB_CONFIG_INVALID",
        `svelte-bun config: ${basename(file)}: compilerOptions is ${String(options)}: make it an object`,
      );
    }
    parsed.compilerOptions = Object.fromEntries(Object.entries(options));
  }
  // Where vite-plugin-svelte reads it, so one config serves both.
  const vitePlugin: unknown =
    "vitePlugin" in config ? config.vitePlugin : undefined;
  if (
    typeof vitePlugin === "object" &&
    vitePlugin !== null &&
    "dynamicCompileOptions" in vitePlugin
  ) {
    const hook = vitePlugin.dynamicCompileOptions;
    if (typeof hook !== "function") {
      throw new SvelteBunError(
        "SB_CONFIG_INVALID",
        `svelte-bun config: ${basename(file)}: vitePlugin.dynamicCompileOptions is ${String(hook)}: make it a function`,
      );
    }
    parsed.dynamicCompileOptions = (args) => {
      const result: unknown = Reflect.apply(hook, undefined, [args]);
      return isRecord(result) ? result : undefined;
    };
  }
  if ("onwarn" in config) {
    const onwarn = config.onwarn;
    if (typeof onwarn !== "function") {
      throw new SvelteBunError(
        "SB_CONFIG_INVALID",
        `svelte-bun config: ${basename(file)}: onwarn is ${String(onwarn)}: make it a function`,
      );
    }
    parsed.onwarn = (warning, defaultHandler) => {
      Reflect.apply(onwarn, undefined, [warning, defaultHandler]);
    };
  }
  // svelte-bun's own keys, under its name, as vite-plugin-svelte's are
  // under vitePlugin, so none clashes with a key Svelte reads.
  const own: unknown = "svelteBun" in config ? config.svelteBun : undefined;
  if (own !== undefined) Object.assign(parsed, parseOwnKeys(own, file));
  return parsed;
}

function parseOwnKeys(
  own: unknown,
  file: string,
): Pick<Config, "cache" | "a11y"> {
  const label = `svelte-bun config: ${basename(file)}: svelteBun`;
  if (!isRecord(own)) {
    throw new SvelteBunError(
      "SB_CONFIG_INVALID",
      `${label} is ${String(own)}: make it an object such as { cache: true }`,
    );
  }
  const unknownKeys = Object.keys(own).filter(
    (key) => !SVELTE_BUN_KEYS.has(key),
  );
  if (unknownKeys.length > 0) {
    throw new SvelteBunError(
      "SB_CONFIG_INVALID",
      `${label}: unknown key ${unknownKeys.map((key) => JSON.stringify(key)).join(", ")}: the keys are "cache" and "a11y"`,
    );
  }
  return {
    ...(own.cache === undefined
      ? {}
      : {
          cache: parseCacheOption(own.cache, `${label}.cache`, dirname(file)),
        }),
    ...(own.a11y === undefined
      ? {}
      : { a11y: parseA11yMode(own.a11y, `${label}.a11y`) }),
  };
}

// svelte.config.js's settings win over bunfig.toml's [svelte-bun], since
// a function can say more than TOML; only bunfig.toml has overrides.
function loadConfig(root: string): Config {
  const config = loadSvelteConfig(root);
  const bunfig = loadBunfigSettings(root);
  const cache = config.cache ?? bunfig.cache;
  const a11y = config.a11y ?? bunfig.a11y;
  return {
    ...config,
    ...(cache ? { cache } : {}),
    ...(a11y ? { a11y } : {}),
    overrides: bunfig.overrides,
  };
}

// Synchronous, since onResolve is: Bun's require loads ESM too.
function loadSvelteConfig(root: string): Omit<Config, "overrides"> {
  const file = CONFIG_FILES.map((name) => join(root, name)).find((path) =>
    existsSync(path),
  );
  if (!file) return {};
  let module: unknown;
  try {
    // Node has no import.meta.require; its require loads an ES module
    // config from 22.12.
    module =
      typeof import.meta.require === "function"
        ? import.meta.require(file)
        : createRequire(import.meta.url)(file);
  } catch (cause) {
    throw new SvelteBunError(
      "SB_CONFIG_UNREADABLE",
      `svelte-bun config: ${basename(file)} failed to load: fix the error it throws`,
      { cause },
    );
  }
  return parseConfig(module, file);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Svelte 5's compiler has compileModule; 3's and 4's don't.
function isCompiler(module: unknown): module is SvelteCompiler {
  if (
    typeof module !== "object" ||
    module === null ||
    !("compile" in module) ||
    typeof module.compile !== "function" ||
    !("preprocess" in module) ||
    typeof module.preprocess !== "function"
  ) {
    return false;
  }
  const major = toSvelteMajor({
    ...("VERSION" in module ? { VERSION: String(module.VERSION) } : {}),
  });
  if (major < 3) return false;
  return (
    major < 5 ||
    ("compileModule" in module && typeof module.compileModule === "function")
  );
}

function loadCompiler(root: string): SvelteCompiler {
  let module: unknown;
  try {
    module = import.meta.require(Bun.resolveSync("svelte/compiler", root));
  } catch (cause) {
    throw new SvelteBunError(
      "SB_SVELTE_MISSING",
      `svelte-bun: svelte isn't installed in ${root}: run \`bun add -d svelte\``,
      { cause },
    );
  }
  if (!isCompiler(module)) {
    throw new SvelteBunError(
      "SB_SVELTE_MISSING",
      `svelte-bun: the svelte in ${root} has no Svelte 3, 4 or 5 compiler: run \`bun add -d svelte@5\``,
    );
  }
  return module;
}

// Svelte refuses a relative customRenderer, which each component would
// resolve from its own directory; here it's relative to root.
function withRenderer(
  compilerOptions: Readonly<Record<string, unknown>> | undefined,
  root: string,
): Pick<Setup, "compilerOptions" | "renderer"> {
  const given = compilerOptions?.experimental;
  const experimental: object =
    typeof given === "object" && given !== null ? given : {};
  const renderer =
    "customRenderer" in experimental &&
    typeof experimental.customRenderer === "string"
      ? experimental.customRenderer
      : undefined;
  if (renderer === undefined || !RELATIVE.test(renderer)) {
    return { compilerOptions, renderer };
  }
  const absolute = resolve(root, renderer);
  return {
    compilerOptions: {
      ...compilerOptions,
      experimental: { ...experimental, customRenderer: absolute },
    },
    renderer: absolute,
  };
}

// Bun names the side for a build's target as well as the dev server's,
// so a server build compiles server output without being told.
function devServerSide(args: OnLoadArgs): Side | undefined {
  if (!("side" in args)) return undefined;
  return args.side === "server" ? "server" : "client";
}

function devServerHmr(args: OnLoadArgs): boolean {
  return "hmr" in args ? args.hmr !== false : true;
}

// Svelte's client runtime as `from` resolves it, by real path, so a
// symlink to the same copy is the same; undefined where Svelte doesn't
// resolve at all.
function runtimeFrom(from: string): string | undefined {
  try {
    return realpathSync(Bun.resolveSync("svelte/internal/client", from));
  } catch {
    return undefined;
  }
}

// A person fixes a duplicate by its package folder, not by the file
// inside it, so the message names the folder.
const packageOf = (runtime: string): string =>
  runtime.slice(0, runtime.search(/[\\/]src[\\/]internal[\\/]/)) || runtime;

// JSON drops a function, so a custom cssHash's source stands in for it:
// a changed cssHash must miss the cache.
function compilerKey(
  options: Readonly<Record<string, unknown>> | undefined,
): string {
  return JSON.stringify(options ?? {}, (_, value: unknown) =>
    typeof value === "function" ? String(value) : value,
  );
}

function printWarning(warning: string, path: string): void {
  if (!NODE_MODULES.test(path)) warn(`svelte: ${warning}`);
}

// compat: Bun prints the frame of the plugin's throw, not the file's, so
// the message carries Svelte's position and frame of the source.
function compileFailure(path: string, cause: unknown): string {
  if (!(cause instanceof Error)) return `${path}: ${String(cause)}`;
  const start: unknown = Reflect.get(cause, "start");
  const frame: unknown = Reflect.get(cause, "frame");
  const at =
    isRecord(start) &&
    typeof start.line === "number" &&
    typeof start.column === "number"
      ? `:${String(start.line)}:${String(start.column)}`
      : "";
  const shown = typeof frame === "string" && frame !== "" ? `\n${frame}` : "";
  return `${path}${at}: ${cause.message}${shown}`;
}

// From the package, not the compiler, so reading it loads no compiler;
// undefined where Svelte doesn't resolve.
function readSvelteVersion(root: string): string | undefined {
  const svelteRoot = findSvelteRoot(root);
  if (svelteRoot === undefined) return undefined;
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(join(svelteRoot, "package.json"), "utf8"),
    );
    return isRecord(manifest) && typeof manifest.version === "string"
      ? manifest.version
      : undefined;
  } catch {
    return undefined;
  }
}

function majorOf(version: string | undefined): number | undefined {
  const major = Number.parseInt(version ?? "", 10);
  return Number.isNaN(major) ? undefined : major;
}

// Key by key, nested objects such as `experimental` too, so a file's
// `experimental.async` keeps the static `experimental.customRenderer`.
function mergeOptions(
  base: Readonly<Record<string, unknown>>,
  extra: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const current = merged[key];
    merged[key] =
      isRecord(current) && isRecord(value)
        ? mergeOptions(current, value)
        : value;
  }
  return merged;
}

const ENV_EXAMPLE = '{"experimental":{"async":true}}';

function parseEnvCompilerOptions(
  text: string | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (text === undefined || text.trim() === "") return undefined;
  const label = "svelte-bun config: SVELTE_BUN_COMPILER_OPTIONS";
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new SvelteBunError(
      "SB_CONFIG_INVALID",
      `${label} is ${JSON.stringify(text)}, not JSON: make it an object such as ${ENV_EXAMPLE}`,
      { cause },
    );
  }
  if (!isRecord(value)) {
    throw new SvelteBunError(
      "SB_CONFIG_INVALID",
      `${label} is ${text}: make it an object such as ${ENV_EXAMPLE}`,
    );
  }
  return value;
}

// The keys of `options` that `taken` doesn't set, nested objects too, so
// a compiler option passed to svelte() wins over the environment's.
function withoutKeys(
  options: Readonly<Record<string, unknown>>,
  taken: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (!Object.hasOwn(taken, key)) {
      kept[key] = value;
      continue;
    }
    const owned = taken[key];
    if (!isRecord(owned) || !isRecord(value)) continue;
    const rest = withoutKeys(value, owned);
    if (Object.keys(rest).length > 0) kept[key] = rest;
  }
  return kept;
}

// Svelte 3 and 4 also take a boolean, `true` to inject, so a config
// written for them keeps its meaning.
function parseFileCss(
  css: unknown,
  path: string,
  major: number,
): "external" | "injected" | undefined {
  if (css === undefined || css === "external" || css === "injected") {
    return css;
  }
  if (major < 5 && typeof css === "boolean") {
    return css ? "injected" : "external";
  }
  throw new SvelteBunError(
    "SB_CONFIG_INVALID",
    `svelte-bun: ${path}: compiler option css is ${JSON.stringify(css) ?? typeof css}: make it "external" or "injected"`,
  );
}

function declaresNodeEnvironment(file: string): boolean {
  try {
    return NODE_ENVIRONMENT.test(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
}

/** Svelte for `Bun.build`, Bun's dev server, and Bun's runtime. */
export function svelte(options: SvelteBunOptions = {}): SveltePlugin {
  const root = options.root ?? workingDirectory();
  const production = options.production ?? productionByEnv();
  // Checked here, so a bad value fails when the plugin is made, not on
  // the first file.
  const optionCache =
    options.cache === undefined
      ? undefined
      : parseCacheOption(options.cache, "svelte-bun: cache", root);
  const optionA11y =
    options.a11y === undefined
      ? undefined
      : parseA11yMode(options.a11y, "svelte-bun: a11y");
  const a11yOf = (): A11yMode => optionA11y ?? configOf().a11y ?? "svelte5";
  const { workers } = options;
  if (workers !== undefined && !(Number.isInteger(workers) && workers >= 0)) {
    throw new SvelteBunError(
      "SB_CONFIG_INVALID",
      `svelte-bun: workers is ${String(workers)}: make it a whole number, 0 for none`,
    );
  }
  const stylesheets = new Map<string, { css: string; from: string }>();
  const exportsCache: ExportsCache = new Map();
  const barrelCache: BarrelCache = new Map();
  const svelteRoots: SvelteRoots = new Map();
  // By `${side} ${kind} ${from} ${specifier}`, so each import of svelte
  // resolves once.
  const sveltePaths = new Map<string, string | undefined>();
  // By whether the cache is on by default where the plugin runs, so
  // each opens once.
  const diskCaches = new Map<
    boolean,
    { cache: CompileCache; salt: string } | undefined
  >();
  // On by default in the two dev loops: at runtime, since `bun test
  // --isolate` compiles each component again for every test file that
  // imports it, and in the dev server, which compiles every component
  // again on each start.
  const cacheOf = (onByDefault: boolean) => {
    if (!diskCaches.has(onByDefault)) {
      const { settings } =
        optionCache ??
        configOf().cache ??
        parseCacheOption(onByDefault, "svelte-bun: cache", root);
      const cache = settings && createCompileCache(settings);
      diskCaches.set(
        onByDefault,
        cache && { cache, salt: preprocessSalt(root) },
      );
    }
    return diskCaches.get(onByDefault);
  };
  // The option's handler takes a string and wins; the config's takes an
  // object, as vite-plugin-svelte gives it, so one config serves both.
  const report = (warning: CompileWarning, path: string) => {
    if (options.onwarn) {
      options.onwarn(formatWarning(warning), path);
      return;
    }
    const handler = configOf().onwarn;
    if (!handler) {
      printWarning(formatWarning(warning), path);
      return;
    }
    handler({ ...warning }, (given) => {
      const message =
        isRecord(given) && typeof given.message === "string"
          ? given.message
          : warning.message;
      printWarning(formatWarning({ ...warning, message }), path);
    });
  };
  // A component's directory → the Svelte runtime it resolves, so each
  // directory resolves once.
  const runtimes = new Map<string, string | undefined>();
  let rootRuntime: string | undefined | null = null;
  // Two copies of Svelte in one bundle render nothing, with a TypeError
  // that names neither; here the error names both. A resolve hook that
  // dedupes `svelte` instead would make every hot update in Bun's dev
  // server a full reload (docs/compared.md).
  const checkRuntime = (path: string) => {
    if (rootRuntime === null) rootRuntime = runtimeFrom(join(root, "x"));
    const dir = dirname(path);
    if (!runtimes.has(dir)) runtimes.set(dir, runtimeFrom(path));
    const runtime = runtimes.get(dir);
    if (runtime === undefined || rootRuntime === undefined) return;
    if (runtime === rootRuntime) return;
    throw new SvelteBunError(
      "SB_DUPLICATE_SVELTE",
      `svelte-bun: two copies of Svelte: ${path} loads ${packageOf(runtime)}, and ${root} loads ${packageOf(rootRuntime)}; a page with two runtimes renders nothing: install Svelte once`,
    );
  };
  // Read on first use, not when the module loads, because importing
  // `svelte` from svelte-bun creates the default export too.
  let setup: Setup | undefined;
  // The compiler's own imports reach onResolve while it loads, which would
  // load it again, half-made: they're Bun's to resolve.
  let loadingCompiler = false;
  let config: Config | undefined;
  const configOf = (): Config => (config ??= loadConfig(root));
  // Kept, since setup, the first resolve and the first load each ask, and
  // under `--isolate` every test file makes the plugin anew.
  let svelteVersion: { value: string | undefined } | undefined;
  const svelteVersionOf = () =>
    (svelteVersion ??= { value: readSvelteVersion(root) }).value;
  const dedupeOf = (): boolean =>
    options.dedupe ?? (majorOf(svelteVersionOf()) ?? 5) < 5;
  const ready = (): Setup => {
    if (setup) return setup;
    const config = configOf();
    const { compilerOptions, renderer } = withRenderer(
      options.compilerOptions ?? config.compilerOptions,
      root,
    );
    const conditions = options.conditions ?? ["svelte"];
    let compiler: SvelteCompiler | undefined;
    const compilerOf = (): SvelteCompiler => {
      if (compiler) return compiler;
      loadingCompiler = true;
      try {
        compiler = loadCompiler(root);
      } finally {
        loadingCompiler = false;
      }
      return compiler;
    };
    // Without a version to read, the compiler loads now, so a missing
    // Svelte fails here as it always has.
    const version = svelteVersionOf() ?? compilerOf().VERSION ?? "";
    setup = {
      compiler: compilerOf,
      version,
      major: toSvelteMajor({ VERSION: version }),
      preprocess: options.preprocess ?? config.preprocess,
      compilerOptions,
      renderer,
      conditions: renderer
        ? ["svelte-custom-renderer", ...conditions]
        : conditions,
      dedupe: dedupeOf(),
    };
    return setup;
  };
  const dynamicOf = (): DynamicCompileOptions | undefined =>
    options.dynamicCompileOptions ?? configOf().dynamicCompileOptions;
  let envOptions:
    { value: Readonly<Record<string, unknown>> | undefined } | undefined;
  const envOptionsOf = () =>
    (envOptions ??= {
      value: parseEnvCompilerOptions(compilerOptionsByEnv()),
    }).value;
  let realRoot: string | undefined;
  // Bun gives a file by its real path, which a root through a symlink,
  // as macOS's /var is, doesn't contain.
  const fromRoot = (path: string): string => {
    const direct = relative(root, path);
    if (direct !== ".." && !direct.startsWith(`..${sep}`)) return direct;
    if (realRoot === undefined) {
      try {
        realRoot = realpathSync(root);
      } catch {
        realRoot = root;
      }
    }
    return relative(realRoot, path);
  };
  // The more specific source merges over the static options, so
  // bunfig.toml's overrides go in order, then dynamicCompileOptions, then
  // SVELTE_BUN_COMPILER_OPTIONS, which only svelte()'s own keys outrank.
  // `fileSetsCss` says whether one of those set `css`, which then wins
  // over the `css` option, as the static options' doesn't.
  const fileOptionsOf = (
    filename: string,
    code: string,
  ): {
    merged: Readonly<Record<string, unknown>> | undefined;
    fileSetsCss: boolean;
  } => {
    const { compilerOptions } = ready();
    const envCompilerOptions = envOptionsOf();
    let merged = compilerOptions;
    let fileSetsCss = false;
    const { overrides } = configOf();
    if (overrides.length > 0) {
      const path = fromRoot(filename).split(sep).join("/");
      for (const override of overrides) {
        if (override.globs.some((glob) => glob.match(path))) {
          merged = mergeOptions(merged ?? {}, override.compilerOptions);
          fileSetsCss ||= Object.hasOwn(override.compilerOptions, "css");
        }
      }
    }
    const dynamic = dynamicOf()?.({
      filename,
      code,
      compileOptions: merged ?? {},
    });
    if (dynamic) {
      merged = mergeOptions(merged ?? {}, dynamic);
      fileSetsCss ||= Object.hasOwn(dynamic, "css");
    }
    if (!envCompilerOptions) return { merged, fileSetsCss };
    const own = mergeOptions(
      options.compilerOptions ?? {},
      options.dynamicCompileOptions ? (dynamic ?? {}) : {},
    );
    const fromEnv = withoutKeys(envCompilerOptions, own);
    return {
      merged: mergeOptions(merged ?? {}, fromEnv),
      fileSetsCss: fileSetsCss || Object.hasOwn(fromEnv, "css"),
    };
  };
  // By test file, so each file is read once; under `--isolate` each file
  // makes its own plugin, so this holds one entry.
  const nodeByEntry = new Map<string, boolean>();
  // At runtime the side follows the file's environment: a DOM means client
  // output, and a test file marked for Node, server output. Otherwise
  // undefined, so the default holds, as before the environment counted.
  const environmentSide = (): Side | undefined => {
    if (hasDom()) return "client";
    const entry = entryFile();
    if (!nodeByEntry.has(entry)) {
      nodeByEntry.set(entry, declaresNodeEnvironment(entry));
    }
    return nodeByEntry.get(entry) === true ? "server" : undefined;
  };

  const resolveEntry = (specifier: string, importer: string) => {
    const viaCondition = resolveCondition(
      specifier,
      importer,
      ready().conditions,
      exportsCache,
    );
    if (viaCondition !== undefined) return viaCondition;
    try {
      return Bun.resolveSync(specifier, dirname(importer));
    } catch {
      return undefined;
    }
  };

  // As vite-plugin-svelte gives its options, read when asked, so creating
  // the plugin loads no config.
  const api = {
    get options(): ResolvedSvelteOptions {
      const config = configOf();
      const compilerOptions = options.compilerOptions ?? config.compilerOptions;
      const compilerCss = compilerOptions?.css;
      return Object.freeze({
        root,
        extensions: options.extensions ?? config.extensions ?? [".svelte"],
        preprocess: options.preprocess ?? config.preprocess,
        compilerOptions,
        css:
          options.css ??
          // compat: Svelte 3 and 4 also take `true`, to inject.
          (compilerCss === "injected" || compilerCss === true
            ? "injected"
            : "external"),
        conditions: options.conditions ?? ["svelte"],
        cache: options.cache ?? config.cache?.value ?? false,
        cacheKey: options.cacheKey,
        dynamicCompileOptions: dynamicOf(),
        dedupe: dedupeOf(),
        a11y: a11yOf(),
      });
    },
  };

  return {
    name: "svelte-bun",
    api,
    setup(build) {
      // The extensions decide the hooks' filters, so they're read here,
      // when the plugin is used, not on import.
      const extensions = options.extensions ??
        configOf().extensions ?? [".svelte"];
      // Read here too, so a malformed value fails the build at once.
      envOptionsOf();
      const ends = extensions.map(escapeRegExp).join("|");
      const component = new RegExp(`(${ends})$`);
      const COMPONENT_OR_RUNES = new RegExp(`(${ends})$|${RUNE_MODULE.source}`);
      const COMPONENT_CSS = new RegExp(`(${ends})\\.css$`);
      const SIDE_COMPONENT = new RegExp(
        `((${ends})|${RUNE_MODULE.source.slice(0, -1)})(\\?(client|server))?$`,
      );
      // compat: Bun leaves process.env.NODE_ENV in a build's output, as
      // development unless the build defines it. Since Bun 1.5 the define
      // doesn't reach macros, which see the env the process started with.
      // Bun.plugin() at runtime has no config, though the type says
      // it does.
      const config:
        { define?: Record<string, string>; target?: string } | undefined =
        build.config;
      const define = config?.define ?? {};
      // compat: Bun passes each onLoad a side in Bun.build too, by target,
      // so only the config tells the dev server, which names no
      // entrypoints, from a build; at runtime there's no config.
      const inDevServer = config !== undefined && !("entrypoints" in config);
      const atRuntime = config === undefined;
      if (config && production && !("process.env.NODE_ENV" in define)) {
        config.define = {
          ...define,
          "process.env.NODE_ENV": JSON.stringify("production"),
        };
      }
      let compiledMs = 0;
      let pool: Pool.CompilePool | undefined;
      const poolOf = (): Pool.CompilePool | undefined => {
        if (pool || atRuntime || inDevServer) return pool;
        if (!workers || compiledMs < POOL_AFTER_MS) {
          return undefined;
        }
        // Loaded here, not on import, so only a long build loads it.
        // eslint-disable-next-line typescript/no-unsafe-assignment -- import.meta.require is untyped; the module is this package's own
        const module: typeof Pool = import.meta.require("./pool.ts");
        pool = module.createCompilePool(
          workers,
          Bun.resolveSync("svelte/compiler", root),
        );
        return pool;
      };
      if (config !== undefined && !inDevServer) {
        build.onEnd(() => {
          pool?.close();
          pool = undefined;
          compiledMs = 0;
        });
      }
      // onResolve gets no side, so a build's comes from its target.
      const buildSide: Side =
        config?.target === "bun" || config?.target === "node"
          ? "server"
          : "client";

      // `svelte` itself by the side's conditions: from root when deduped,
      // for a side copy, and at runtime when an option or the environment
      // picked the side, so a test needs no `--conditions`. Otherwise Bun
      // resolves it, as before.
      const resolveSvelteFor = (
        specifier: string,
        importer: string,
        kind: string,
        copy: Side | undefined,
      ): string | undefined => {
        const { dedupe, conditions } = ready();
        const picked =
          copy ?? (atRuntime ? (options.side ?? environmentSide()) : undefined);
        if (!dedupe && picked === undefined) return undefined;
        const side =
          copy ?? options.side ?? picked ?? (atRuntime ? "client" : buildSide);
        const from = dedupe ? root : dirname(importer);
        const module = kind === "require-call" ? "require" : "import";
        const key = `${side} ${module} ${from} ${specifier}`;
        if (!sveltePaths.has(key)) {
          const active = new Set([
            ...conditions,
            side === "client" ? "browser" : "node",
            module,
            "default",
          ]);
          sveltePaths.set(
            key,
            resolveSvelte(specifier, from, active, {
              roots: svelteRoots,
              exports: exportsCache,
            }),
          );
        }
        return sveltePaths.get(key);
      };

      // A side copy's components, and `Foo.svelte?client` anywhere,
      // into the side's namespace; other imports are left to the hooks
      // below and to Bun.
      build.onResolve({ filter: SIDE_COMPONENT }, (args) => {
        const side =
          sideOf(SIDE_SUFFIX.exec(args.path)) ??
          sideOf(SIDE_NAMESPACE.exec(args.namespace));
        if (side === undefined) return undefined;
        const specifier = args.path.replace(SIDE_SUFFIX, "");
        const from = dirname(importerPath(args.importer));
        const path = BARE.test(specifier)
          ? Bun.resolveSync(specifier, from)
          : resolve(from, specifier);
        return { path, namespace: namespaceOf(side) };
      });

      // Svelte 3's and 4's runtimes import no esm-env, so only 5's
      // needs its values.
      const svelte5 = (majorOf(svelteVersionOf()) ?? 5) >= 5;
      // A runtime file takes its components' side, so a client copy and
      // a server copy in one process each get the right `BROWSER`.
      const runtimeSide = (path: string, args?: OnLoadArgs): Side =>
        sideOf(RUNTIME_SIDE.exec(path)) ??
        options.side ??
        (args ? devServerSide(args) : undefined) ??
        (atRuntime ? environmentSide() : undefined) ??
        "client";
      // At runtime Svelte's esm-env import resolves to a module of the
      // plugin's values, so Bun loads Svelte's own files from disk and
      // its transpiler cache, unread by the plugin: under
      // `--isolate=modules` every test file loads them anew.
      if (svelte5 && atRuntime) {
        // Bun keeps a module by namespace and path across plugins, so
        // the namespace carries the mode.
        const namespace = `svelte-bun-esm-env-${production ? "prod" : "dev"}`;
        build.onResolve({ filter: ESM_ENV }, (args) => {
          const importer = importerPath(args.importer);
          if (!SVELTE_RUNTIME.test(importer)) return undefined;
          return { path: runtimeSide(importer), namespace };
        });
        build.onLoad({ filter: ANY, namespace }, (args) => ({
          contents: esmEnvModule({
            dev: !production,
            browser: args.path === "client",
          }),
          loader: "js",
        }));
      }

      build.onResolve({ filter: BARE }, (args) => {
        if (loadingCompiler) return undefined;
        const copy = sideOf(SIDE_NAMESPACE.exec(args.namespace));
        const importer = importerPath(args.importer);
        const suffix = SIDE_SUFFIX.exec(args.path);
        const specifier = args.path.replace(SIDE_SUFFIX, "");
        const isSvelte = SVELTE_SPECIFIER.test(specifier);
        // A suffix picks the side of `svelte` itself,
        // as `import { mount } from "svelte?client"`.
        if (suffix && !isSvelte) return undefined;
        const side = sideOf(suffix) ?? copy;
        const path =
          (isSvelte
            ? resolveSvelteFor(specifier, importer, args.kind, side)
            : undefined) ??
          resolveCondition(
            specifier,
            importer,
            ready().conditions,
            exportsCache,
          ) ??
          // From the importer's directory, as for its relative imports
          // below, not the working directory.
          (copy === undefined ? undefined : resolveEntry(specifier, importer));
        if (path === undefined) return undefined;
        // A package's component, as `fake-lib` through its `svelte`
        // condition, stays in the copy's side.
        return copy !== undefined && COMPONENT_OR_RUNES.test(path)
          ? { path, namespace: namespaceOf(copy) }
          : { path };
      });

      const loadComponent = async (args: OnLoadArgs, copy?: Side) => {
        const { compiler, version, major, preprocess, renderer, dedupe } =
          ready();
        // A dedupe resolves every file's Svelte from root, so there's no
        // second copy to report.
        if (!dedupe) checkRuntime(args.path);
        const side =
          copy ??
          options.side ??
          devServerSide(args) ??
          (atRuntime ? environmentSide() : undefined) ??
          "client";
        const loaded = options.load?.(args.path);
        const replaced = typeof loaded === "string" ? loaded : loaded?.code;
        let source = replaced ?? (await Bun.file(args.path).text());
        // A hot update reads the edited source, so it misses and writes
        // the new output: an edit never serves the old one.
        const disk = cacheOf(atRuntime || inDevServer);
        let out;
        let reported: readonly CompileWarning[];
        try {
          if (preprocess !== undefined && component.test(args.path)) {
            const filename = args.path;
            const key = [
              args.path,
              source,
              disk?.salt,
              options.cacheKey?.(args.path, source),
            ];
            const hit = disk?.cache.preprocessed(key);
            if (hit !== undefined) source = hit;
            else {
              source = (
                await compiler().preprocess(source, preprocess, { filename })
              ).code;
              disk?.cache.savePreprocessed(key, source);
            }
          }
          if (component.test(args.path)) {
            source = rewriteBarrelImports(
              source,
              args.path,
              resolveEntry,
              barrelCache,
            );
          }
          const { merged: fileOptions, fileSetsCss } = fileOptionsOf(
            args.path,
            source,
          );
          const css = parseFileCss(
            fileSetsCss || options.css === undefined
              ? fileOptions?.css
              : options.css,
            args.path,
            major,
          );
          const hmr = !production && inDevServer && devServerHmr(args);
          const a11y = a11yOf();
          const key = [
            ...pathKey(args.path, workingDirectory(), fileOptions, disk?.salt),
            source,
            version,
            side,
            !production,
            hmr,
            css,
            a11y,
            compilerKey(fileOptions),
          ];
          const hit = disk?.cache.compiled(key);
          if (hit && disk) {
            // Its warnings name the file of the checkout that wrote it.
            out = {
              ...hit,
              warnings: hit.warnings.map((warning) => ({
                ...warning,
                filename: args.path,
              })),
            };
            reported = disk.cache.markReported(out.warnings);
          } else {
            const compileOptions = {
              filename: args.path,
              side,
              dev: !production,
              // Only the dev server provides `import.meta.hot`.
              hmr,
              ...(css ? { css } : {}),
              ...(fileOptions ? { compilerOptions: fileOptions } : {}),
            };
            const inWorker = poolOf()?.compile(source, compileOptions, a11y);
            out = inWorker && (await inWorker);
            if (!out) {
              const svelteCompiler = compiler();
              const started = performance.now();
              out = compileComponent(
                svelteCompiler,
                source,
                compileOptions,
                a11y,
              );
              compiledMs += performance.now() - started;
            }
            disk?.cache.saveCompiled(key, out);
            disk?.cache.markReported(out.warnings);
            reported = out.warnings;
          }
        } catch (cause) {
          // A file's options are the setup's, not Svelte's, to fix.
          if (cause instanceof SvelteBunError && cause.kind === "setup") {
            throw cause;
          }
          throw new SvelteBunError(
            "SB_COMPILE_FAILED",
            `svelte-bun: ${compileFailure(args.path, cause)}`,
            { cause },
          );
        }
        for (const warning of reported) report(warning, args.path);
        let js = out.js;
        // A custom renderer has no DOM for CSS to style.
        if (side === "client" && out.css !== undefined && !renderer) {
          // Beside the component, so the CSS's relative `@import`s resolve.
          const id = `${args.path}.css`;
          stylesheets.set(id, { css: out.css, from: args.path });
          js += `\nimport ${JSON.stringify(`./${basename(id)}`)};`;
        }
        return { contents: js, loader: "js" as const };
      };
      build.onLoad({ filter: COMPONENT_OR_RUNES }, (args) =>
        loadComponent(args),
      );
      for (const side of ["client", "server"] as const) {
        build.onLoad(
          { filter: COMPONENT_OR_RUNES, namespace: namespaceOf(side) },
          (args) => loadComponent(args, side),
        );
      }

      build.onResolve({ filter: COMPONENT_CSS }, (args) => ({
        path: join(dirname(importerPath(args.importer)), args.path),
      }));
      // compat: Bun resolves a namespaced importer's relative imports
      // against the working directory, not the importer's, so a copy's
      // own imports resolve here, back in the file namespace they share.
      // The check is in the hook since Bun's runtime ignores an
      // onResolve `namespace`.
      build.onResolve({ filter: RELATIVE }, (args) =>
        SIDE_NAMESPACE.test(args.namespace)
          ? {
              path: Bun.resolveSync(
                args.path,
                dirname(importerPath(args.importer)),
              ),
            }
          : undefined,
      );
      build.onLoad({ filter: COMPONENT_CSS }, (args) => {
        const entry = stylesheets.get(args.path);
        if (!entry) {
          throw new SvelteBunError(
            "SB_INTERNAL",
            `svelte-bun: no CSS was compiled for ${args.path}`,
          );
        }
        return { contents: entry.css, loader: "css", watchFiles: [entry.from] };
      });

      if (svelte5 && !atRuntime) {
        // compat: Bun doesn't fold a constant imported from another
        // module, so Svelte's `if (DEV)` branches would ship; and without
        // the `development` condition esm-env's DEV reads NODE_ENV, not
        // the compile's `dev`.
        build.onLoad({ filter: SVELTE_RUNTIME }, (args) => ({
          contents: inlineEsmEnv(readFileSync(args.path, "utf8"), {
            dev: !production,
            browser: runtimeSide(args.path, args) === "client",
          }),
          loader: "js",
        }));
      }
    },
  };
}

const plugin: SveltePlugin = svelte();

// eslint-disable-next-line import/no-default-export -- bunfig's [serve.static] plugins loads a module's default export, and passes no options
export { plugin as default };
