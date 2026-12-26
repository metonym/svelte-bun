// Svelte 3 and 4 compile with `generate: "dom" | "ssr"`, take no `hmr`,
// leave a script's TypeScript to a preprocessor, and spell warning codes
// with hyphens. Only they load this.

// spec: a quoted attribute can hold a `>`, as `generics` does.
const SCRIPT =
  /<!--([\s\S]*?)-->|<script(\s(?:"[^"]*"|'[^']*'|[^>"'])*)?>([\s\S]*?)<\/script>/g;
const TS_LANG = /\blang=(["']?)(?:ts|typescript)\1(?![\w-])/;
const SVELTE_IGNORE = /^(\s*svelte-ignore\s)([\s\S]*)$/;
const IGNORE_CODE = /[\w$-]+|,/g;
// Svelte 5's codes that 3 and 4 spell otherwise than with hyphens, from
// the table of old codes in Svelte 5's extract_svelte_ignore.js. Two are
// longer in 3 and 4, so they'd move every position after them, and stay
// out: attribute_illegal_colon and bind_invalid_each_rest.
const LEGACY_CODES = new Map([
  [
    "reactive_declaration_invalid_placement",
    "non-top-level-reactive-declaration",
  ],
  ["reactive_declaration_module_script", "module-script-reactive-declaration"],
  ["block_empty", "empty-block"],
  ["attribute_avoid_is", "avoid-is"],
  ["attribute_invalid_property_name", "invalid-html-attribute"],
  // Svelte 4 has one code for both of 5's.
  ["a11y_figcaption_parent", "a11y-structure"],
  ["a11y_figcaption_index", "a11y-structure"],
  ["export_let_unused", "unused-export-let"],
]);

// Svelte 3 and 4 split the codes on whitespace, so a comma becomes a
// space, and a shorter code is padded to the length it replaces, so
// every warning after it keeps its position.
function toLegacyIgnore(comment: string): string {
  const match = SVELTE_IGNORE.exec(comment);
  if (!match) return comment;
  const [, directive = "", codes = ""] = match;
  return (
    directive +
    codes.replace(IGNORE_CODE, (code) => {
      if (code === ",") return " ";
      const legacy = LEGACY_CODES.get(code) ?? code.replaceAll("_", "-");
      return legacy.padEnd(code.length);
    })
  );
}

// As vitePreprocess() does under Vite, an import only the markup uses
// stays: the transpiler can't see the markup.
function toLegacySource(source: string): string {
  let transpiler: Bun.Transpiler | undefined;
  return source.replace(
    SCRIPT,
    (
      block,
      comment: string | undefined,
      attributes: string | undefined,
      code: string | undefined,
    ) => {
      if (comment !== undefined) return `<!--${toLegacyIgnore(comment)}-->`;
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
    source: toLegacySource(source),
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

// spec: Svelte 5's check_element skips these on an element with a spread
// attribute, whose props may supply what each looks for; 3 and 4 run
// them, so a component that forwards `$$restProps` warns there alone.
// Two are 4's only, and 5's a11y_consider_explicit_label has no
// older code.
const SKIPPED_ON_SPREAD = new Set([
  "a11y-aria-activedescendant-has-tabindex",
  "a11y-click-events-have-key-events",
  "a11y-img-redundant-alt",
  "a11y-interactive-supports-focus",
  "a11y-label-has-associated-control",
  "a11y-media-has-caption",
  "a11y-missing-attribute",
  "a11y-missing-content",
  "a11y-mouse-events-have-key-events",
  "a11y-no-interactive-element-to-noninteractive-role",
  "a11y-no-noninteractive-element-interactions",
  "a11y-no-noninteractive-element-to-interactive-role",
  "a11y-no-static-element-interactions",
  "a11y-role-has-required-aria-props",
]);
// Only where 3's and 4's template nodes keep child nodes, so a search
// never walks into a script's or an attribute's expressions.
const CHILD_KEYS = ["children", "else", "pending", "then", "catch"];

function containsOffset(node: unknown, offset: number): node is object {
  if (typeof node !== "object" || node === null) return false;
  const start: unknown = Reflect.get(node, "start");
  const end: unknown = Reflect.get(node, "end");
  return (
    typeof start === "number" &&
    typeof end === "number" &&
    start <= offset &&
    offset < end
  );
}

function childAt(node: object, offset: number): object | undefined {
  for (const key of CHILD_KEYS) {
    const value: unknown = Reflect.get(node, key);
    const children: unknown[] = Array.isArray(value) ? value : [value];
    const child = children.find((c) => containsOffset(c, offset));
    if (child) return child;
  }
  return undefined;
}

// The innermost node at the offset, since a warning on an attribute
// starts inside its element's tag, not at the element.
function isSpreadElementAt(html: unknown, offset: number): boolean {
  if (typeof html !== "object" || html === null) return false;
  let node: object = html;
  for (
    let child = childAt(node, offset);
    child;
    child = childAt(node, offset)
  ) {
    node = child;
  }
  const attributes: unknown = Reflect.get(node, "attributes");
  return (
    Reflect.get(node, "type") === "Element" &&
    Array.isArray(attributes) &&
    attributes.some(
      (attribute: unknown) =>
        typeof attribute === "object" &&
        attribute !== null &&
        Reflect.get(attribute, "type") === "Spread",
    )
  );
}

export function dropSkippedOnSpread<
  W extends { code: string; start?: { character?: number } },
>(warnings: readonly W[], ast: unknown): W[] {
  const html: unknown =
    typeof ast === "object" && ast !== null
      ? Reflect.get(ast, "html")
      : undefined;
  return warnings.filter((warning) => {
    const offset = warning.start?.character;
    return (
      offset === undefined ||
      !SKIPPED_ON_SPREAD.has(warning.code) ||
      !isSpreadElementAt(html, offset)
    );
  });
}
