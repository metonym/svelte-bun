import { SvelteBunError } from "./errors.ts";
import type * as Legacy from "./legacy.ts";

export type Side = "client" | "server";

// Which a11y warnings Svelte 3 and 4 report: those Svelte 5 would, or
// all of their own.
export type A11yMode = "svelte5" | "legacy";

export function parseA11yMode(value: unknown, label: string): A11yMode {
  if (value === "svelte5" || value === "legacy") return value;
  throw new SvelteBunError(
    "SB_CONFIG_INVALID",
    `${label} is ${JSON.stringify(value) ?? String(value)}: make it "svelte5" or "legacy"`,
  );
}

/** The parts of `svelte/compiler` svelte-bun calls, from Svelte 3 on. */
export type SvelteCompiler = {
  /** Svelte's version; its major decides how a file compiles. */
  VERSION?: string;
  compile(
    source: string,
    options: Record<string, unknown>,
  ): {
    js: { code: string };
    css: { code: string } | null;
    warnings: readonly SvelteWarning[];
    /** The parsed template, which Svelte 3 and 4 return. */
    ast?: unknown;
  };
  /** Svelte 5's, for rune modules; Svelte 3 and 4 have none. */
  compileModule?(
    source: string,
    options: Record<string, unknown>,
  ): { js: { code: string }; warnings: readonly SvelteWarning[] };
  preprocess(
    source: string,
    preprocessors: unknown,
    options: { filename: string },
  ): Promise<{ code: string }>;
};

export type CompileFileOptions = {
  /** The name Svelte's warnings and scoped-CSS hashes use. */
  filename: string;
  side: Side;
  dev?: boolean;
  /**
   * Whether to compile in Svelte's HMR, client side only; the host
   * provides `import.meta.hot`.
   */
  hmr?: boolean;
  /**
   * `"external"` returns the CSS for the host to bundle; `"injected"`
   * keeps it in the JS.
   * @default "external"
   */
  css?: "external" | "injected";
  /** Passed to Svelte's `compile()`; the options above win. */
  compilerOptions?: Readonly<Record<string, unknown>>;
};

export type SvelteWarning = {
  message: string;
  start?: { line: number; column: number };
};

export type CompiledFile = {
  js: string;
  /** Svelte's warnings, each as `file:line:column message`. */
  warnings: string[];
  /** Set with `css: "external"` when the component has a `<style>`. */
  css?: string;
};

type Position = { line: number; column: number; character?: number };

// A warning with the fields vite-plugin-svelte gives svelte.config.js's
// onwarn, as plain data, so a cache entry keeps them.
export type CompileWarning = {
  code: string;
  message: string;
  filename: string;
  start?: Position;
  end?: Position;
  frame?: string;
};

export type CompiledComponent = {
  js: string;
  warnings: CompileWarning[];
  css?: string;
};

// `.svelte.` anywhere in the name, as vite-plugin-svelte reads it, so a
// `counter.svelte.test.ts` can use runes as Svelte's testing docs show.
export const RUNE_MODULE: RegExp = /\.svelte\.(?:[^/\\]*\.)?[jt]s$/;

function isRuneModule(path: string): boolean {
  return RUNE_MODULE.test(path);
}

// A compiler without a version is taken for Svelte 5, as before Svelte 3
// and 4 compiled.
export function toSvelteMajor(compiler: { VERSION?: string }): number {
  const major = Number.parseInt(compiler.VERSION ?? "", 10);
  return Number.isNaN(major) ? 5 : major;
}

// The transpiler is made here, not on import, so the module imports where
// Bun isn't: a tool on Node reads a plugin's options without compiling.
function stripTypes(source: string, filename: string): string {
  return filename.endsWith(".ts")
    ? new Bun.Transpiler({ loader: "ts" }).transformSync(source)
    : source;
}

function toPosition(value: unknown): Position | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const line: unknown = Reflect.get(value, "line");
  const column: unknown = Reflect.get(value, "column");
  const character: unknown = Reflect.get(value, "character");
  if (typeof line !== "number" || typeof column !== "number") return undefined;
  return typeof character === "number"
    ? { line, column, character }
    : { line, column };
}

// Svelte's warnings carry more than the type above names, so the fields
// a handler reads are picked by name, on every major.
function toCompileWarning(
  warning: SvelteWarning,
  filename: string,
): CompileWarning {
  const code: unknown = Reflect.get(warning, "code");
  const frame: unknown = Reflect.get(warning, "frame");
  const start = toPosition(warning.start);
  const end = toPosition(Reflect.get(warning, "end"));
  return {
    code: typeof code === "string" ? code : "",
    message: warning.message,
    filename,
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
    ...(typeof frame === "string" ? { frame } : {}),
  };
}

function toCompiled(
  result: ReturnType<SvelteCompiler["compile"]>,
  filename: string,
): CompiledComponent {
  const warnings = result.warnings.map((w) => toCompileWarning(w, filename));
  const css = result.css?.code;
  return css
    ? { js: result.js.code, css, warnings }
    : { js: result.js.code, warnings };
}

// Before Svelte 5 there are no rune modules, so a `.svelte.js` file is
// plain script.
function compileLegacy(
  compiler: SvelteCompiler,
  major: number,
  source: string,
  options: CompileFileOptions,
  a11y: A11yMode,
): CompiledComponent {
  const { filename } = options;
  if (isRuneModule(filename)) {
    return { js: stripTypes(source, filename), warnings: [] };
  }
  // Loaded here, not on import, so a Svelte 5 app never loads it.
  // eslint-disable-next-line typescript/no-unsafe-assignment -- import.meta.require is untyped; the module is this package's own
  const legacy: typeof Legacy = import.meta.require("./legacy.ts");
  const prepared = legacy.toLegacyCompile(major, source, {
    filename,
    side: options.side,
    dev: options.dev ?? false,
    css: options.css ?? "external",
    compilerOptions: options.compilerOptions,
  });
  const result = compiler.compile(prepared.source, prepared.compileOptions);
  // Svelte 3 and 4 return the CSS they injected too, which a host would
  // then bundle twice.
  const { js, warnings, css } = toCompiled(result, filename);
  const compiled: CompiledComponent =
    css === undefined || options.css === "injected"
      ? { js, warnings }
      : { js, warnings, css };
  if (a11y === "legacy") return compiled;
  return {
    ...compiled,
    warnings: legacy.dropSkippedOnSpread(compiled.warnings, result.ast),
  };
}

// compileFile's work, with each warning as data, so the plugin can keep
// it in the cache and hand it to svelte.config.js's onwarn. compileFile
// keeps every Svelte 3 and 4 warning: only the plugin takes `a11y`.
export function compileComponent(
  compiler: SvelteCompiler,
  source: string,
  options: CompileFileOptions,
  a11y: A11yMode = "legacy",
): CompiledComponent {
  const major = toSvelteMajor(compiler);
  if (major < 5) return compileLegacy(compiler, major, source, options, a11y);
  const { filename, side, dev = false, hmr = false } = options;
  const shared = { ...options.compilerOptions, filename, generate: side, dev };
  if (isRuneModule(filename)) {
    if (!compiler.compileModule) {
      throw new SvelteBunError(
        "SB_SVELTE_MISSING",
        `svelte-bun: Svelte ${compiler.VERSION ?? "5"} has no compileModule: install Svelte 5's compiler`,
      );
    }
    // compileModule reads JavaScript only.
    const result = compiler.compileModule(stripTypes(source, filename), shared);
    return {
      js: result.js.code,
      warnings: result.warnings.map((w) => toCompileWarning(w, filename)),
    };
  }
  return toCompiled(
    compiler.compile(source, {
      ...shared,
      css: options.css ?? "external",
      hmr: hmr && side === "client",
    }),
    filename,
  );
}

/**
 * Compiles a component, or a `.svelte.ts` or `.svelte.js` rune module,
 * with Svelte 5, 4 or 3.
 */
export function compileFile(
  compiler: SvelteCompiler,
  source: string,
  options: CompileFileOptions,
): CompiledFile {
  const { warnings, ...compiled } = compileComponent(compiler, source, options);
  return { ...compiled, warnings: warnings.map(formatWarning) };
}

export function formatWarning(
  warning: Pick<CompileWarning, "filename" | "message" | "start">,
): string {
  const at = warning.start
    ? `:${warning.start.line}:${warning.start.column}`
    : "";
  return `${warning.filename}${at} ${warning.message}`;
}
