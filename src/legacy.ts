// Svelte 3 and 4 compile with `generate: "dom" | "ssr"`, take no `hmr`,
// and leave a script's TypeScript to a preprocessor. Only they load this.

const SCRIPT = /<!--[\s\S]*?-->|<script(\s[^>]*)?>([\s\S]*?)<\/script>/g;
const TS_LANG = /\blang=(["']?)(?:ts|typescript)\1(?![\w-])/;

// As vitePreprocess() does under Vite, an import only the markup uses
// stays: the transpiler can't see the markup.
function stripScriptTypes(source: string): string {
  let transpiler: Bun.Transpiler | undefined;
  return source.replace(
    SCRIPT,
    (block, attributes: string | undefined, code: string | undefined) => {
      if (code === undefined || !TS_LANG.test(attributes ?? "")) return block;
      transpiler ??= new Bun.Transpiler({
        loader: "ts",
        trimUnusedImports: false,
      });
      return `<script${attributes ?? ""}>${transpiler.transformSync(code)}</script>`;
    },
  );
}

export function toLegacyCompile(
  major: number,
  source: string,
  options: {
    filename: string;
    side: "client" | "server";
    dev: boolean;
    css: "external" | "injected";
    compilerOptions: Readonly<Record<string, unknown>> | undefined;
  },
): { source: string; compileOptions: Record<string, unknown> } {
  const { filename, side, dev, css } = options;
  return {
    source: stripScriptTypes(source),
    compileOptions: {
      ...options.compilerOptions,
      filename,
      dev,
      generate: side === "server" ? "ssr" : "dom",
      // Svelte 3 takes a boolean, `true` to inject.
      css: major === 3 ? css === "injected" : css,
    },
  };
}
