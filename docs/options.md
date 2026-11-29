# Options

The options `svelte()` takes set how svelte-bun compiles;
the bunfig entry takes none, and reads `svelte.config.js` instead.

```ts
// build.ts
import { svelte } from "svelte-bun";

await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  plugins: [svelte({ production: true, css: "injected" })],
});
```

| Option            | Sets                                                                                                                       | Default                                       |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------- |
| `root`            | where `svelte.config.js` and `svelte` resolve from                                                                         | the working directory                         |
| `production`      | no development checks or HMR, Svelte's dev-only runtime code dropped, and `process.env.NODE_ENV` defined as `"production"` | `NODE_ENV === "production"`                   |
| `side`            | `"client"` or `"server"` output                                                                                            | what the dev server asks for; at runtime, [the environment's](#the-side-at-runtime); else `"client"` |
| `preprocess`      | Svelte preprocessors                                                                                                       | `svelte.config.js`'s                          |
| `extensions`      | the file extensions compiled as components, such as `".md"` for pages a preprocessor turns into components                    | `svelte.config.js`'s, else `[".svelte"]`      |
| `compilerOptions` | passed to Svelte's `compile()`                                                                                             | `svelte.config.js`'s                          |
| `dynamicCompileOptions` | a function of the file that returns compiler options for it, merged over `compilerOptions`                         | `svelte.config.js`'s `vitePlugin.dynamicCompileOptions` |
| `dedupe`          | `svelte` and `svelte/*` resolve from `root`, whoever imports them                                                         | `true` on Svelte 3 and 4, `false` on 5        |
| `css`             | `"external"`: a stylesheet beside the component; `"injected"`: in the JS                                                   | `"external"`                                  |
| `conditions`      | export conditions packages resolve through, the first match winning                                                        | `["svelte"]`                                  |
| `onwarn`          | what to do with each Svelte warning, `file:line:column message`                                                            | `svelte.config.js`'s `onwarn`; else print it, except under `node_modules` |
| `load`            | the source to compile in place of a file's own                                                                             | none                                          |
| `cache`           | keep each component's preprocessed and compiled output on disk: `true`, a directory, or `{ dir, maxAge }`                  | `svelte.config.js`'s `svelteBun.cache`; else on in Bun's runtime, off in `Bun.build` |
| `cacheKey`        | inputs from outside a file that change its preprocessed output                                                             | none                                          |

## `svelte.config.js`

svelte-bun reads the first of `svelte.config.js`,
`.mjs` and `.ts` in `root`, and takes its `preprocess`,
`compilerOptions`, `extensions`, `onwarn`
and `vitePlugin.dynamicCompileOptions`, as vite-plugin-svelte does,
and its own `svelteBun.cache`.
An option passed to `svelte()` wins over the file.
A config that fails to load fails the build with `SB_CONFIG_UNREADABLE`,
and a `compilerOptions` that isn't an object,
`extensions` that aren't a list such as `[".svelte", ".md"]`,
an `onwarn` that isn't a function, or a `svelteBun` key other than
`cache`, with `SB_CONFIG_INVALID`.
A component that resolves another copy of Svelte than `root` does fails
with `SB_DUPLICATE_SVELTE`, naming both:
two runtimes on a page render nothing.

One config serves Vite and svelte-bun,
so `svelte-bun/register` runs a project's tests with no preload of
its own:

```js
// svelte.config.js
export default {
  onwarn: (warning, defaultHandler) => {
    if (warning.code === "a11y_autofocus") return;
    defaultHandler(warning);
  },
  svelteBun: { cache: { maxAge: "14d" } },
};
```

The config's `onwarn` is called as vite-plugin-svelte calls it:
with each warning as an object, its `code`, `message`, `filename`,
and the `start`, `end` and `frame` Svelte gives,
and a `defaultHandler` that prints it.
`code` is Svelte's own, for the major that compiled the file,
as vite-plugin-svelte gives it: `a11y_autofocus` on Svelte 5,
`a11y-autofocus` on 3 and 4.
An `onwarn` passed to `svelte()` takes the warning as one string,
`file:line:column message`, and wins over the config's.

## `extensions`

A file ending in one of them is a component: preprocessed, compiled,
and its CSS written beside it as `<file>.css`,
in builds and in the dev server.
A Markdown page a preprocessor turns into a component
takes `extensions: [".svelte", ".md"]`.
`.svelte.js` and `.svelte.ts` rune modules compile as before.

## Svelte 3 and 4

svelte-bun compiles with the Svelte that `root` resolves, 3, 4 or 5,
read from its `VERSION`.
On 3 and 4, `side` becomes `generate: "dom"` or `"ssr"`,
`css` becomes the boolean or string that version takes,
and there's no HMR.
A `<script lang="ts">` has its types stripped by Bun's transpiler,
as Svelte 5 does itself; an import only the markup uses stays.
There are no rune modules before Svelte 5,
so a `.svelte.js` file is plain script.

A `<!-- svelte-ignore -->` comment can spell its codes as Svelte 5 does:
before compiling, svelte-bun respells each in the hyphens 3 and 4 use,
so `a11y_click_events_have_key_events` silences
`a11y-click-events-have-key-events`, and a comma between codes becomes
a space.
The codes Svelte 5 renamed map to their older names,
from Svelte 5's own table: `block_empty` to `empty-block`,
`attribute_avoid_is` to `avoid-is`, `attribute_invalid_property_name` to
`invalid-html-attribute`, `a11y_figcaption_parent`
and `a11y_figcaption_index` to `a11y-structure`,
`export_let_unused` to `unused-export-let`,
and the two reactive declaration codes.
The source keeps its length, so every warning keeps its position.
`attribute_illegal_colon` and `bind_invalid_each_rest` stay as they are:
their older names are longer.
Only comments in the markup are respelled,
not `// svelte-ignore` in a `<script>`.

Svelte 3 and 4 also raise warnings that 5 doesn't,
on markup with no `svelte-ignore` comment, and svelte-bun prints them,
as it does every warning.
A harness that runs a Svelte 5 project's tests on 3
or 4 silences them with a `svelte.config.js` of its own,
beside its `bunfig.toml`, since the harness directory is `root`:

```js
// tests-svelte4/svelte.config.js
export default { onwarn: () => {} };
```

A test harness with its own Svelte, beside a project on another major,
compiles components from outside it.
Those import `svelte` from the project's copy,
so on 3 and 4 `dedupe` is on, and `svelte` and `svelte/*` resolve from
`root` for every file, as Vite's `dedupe: ["svelte"]` does:

```toml
# tests-svelte4/bunfig.toml
[test]
preload = ["svelte-bun/register"]
```

Run `bun test` from the harness directory, so it's `root`.
On Svelte 5, `dedupe` stays off unless set: in Bun's dev server,
a plugin that resolves `svelte/*` turns every hot update into a
full reload.

## `dynamicCompileOptions`

A function of each file that returns compiler options for it,
or `undefined` for none, as vite-plugin-svelte's hook of the same name.
It's given `{ filename, code, compileOptions }`:
the path, the source after preprocessing,
and the static `compilerOptions`.
Its result merges over `compilerOptions` key by key,
nested objects such as `experimental` included,
and is part of the compile cache's key.
In `svelte.config.js` it goes where vite-plugin-svelte reads it,
so one config serves both:

```js
// svelte.config.js
export default {
  vitePlugin: {
    dynamicCompileOptions: ({ filename }) =>
      filename.endsWith(".async.svelte")
        ? { experimental: { async: true } }
        : undefined,
  },
};
```

## `conditions`

Bun's dev server ignores a plugin's export conditions,
and Bun's runtime takes them only from `--conditions`,
so svelte-bun resolves these itself:
a component library that ships its components under `svelte`,
as Carbon and svelte-highlight do, resolves to them, in a build,
the dev server, and `bun run`.

## `css`

With `"external"`, a component's CSS becomes a stylesheet next to it,
`App.svelte.css`, which Bun bundles like any CSS file:
a relative `@import` in the component's `<style>` resolves from the
component's directory.
`"injected"` puts the CSS in the component's JavaScript instead.

## Library barrels

A component library's `index.js` often only re-exports its components.
Bun drops the components an app doesn't use, but keeps their CSS,
so svelte-bun rewrites a component's named import from such a barrel,
`import { Highlight } from "svelte-highlight"`, to the file
it re-exports.
A barrel that does anything else is left alone.

## `load`

`load(path)` returns the source to compile for a `.svelte` file,
or `undefined` to read the file.
It runs before preprocessing, for a source rewriter such
as carbon-preprocess-svelte's:

```ts
// build.ts
import { optimizeCarbonBun } from "carbon-preprocess-svelte";
import { svelte } from "svelte-bun";

const carbon = optimizeCarbonBun();
const result = await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  metafile: true,
  plugins: [
    carbon,
    svelte({ production: true, load: (path) => carbon.load(path) }),
  ],
});
await carbon.pruneBuild(result);
```

## `cache`

`cache: true` keeps each component's preprocessed source
and compiled output in `node_modules/.cache/svelte-bun` under `root`,
or in the directory `cache` names, so a warm build skips both:

```ts
// build.ts
await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  plugins: [svelte({ production: true, cache: true })],
});
```

On 132 carbon-components-svelte components built with `minify: true`,
the build took 708 ms without a cache, 757 ms filling an empty one,
and 122 ms from a warm one, medians of 7 on Bun 1.4.6.
A hit reports the component's warnings again and keeps its CSS.

In Bun's runtime, as `svelte-bun/register` runs under `bun test`
and `bun run`, the cache is on unless `cache` or `svelteBun.cache` sets
it off: under `bun test --isolate`, each test file compiles again every
component it imports, and a hit skips that.
`Bun.build` keeps it off unless asked.
No environment variable decides it, `NODE_ENV` and `CI` included.

An entry is keyed by everything svelte-bun can see that makes it,
so an edit to a component or to a salt file misses,
rather than reading a stale entry:

- **Preprocessed**: the path, the source after `load`,
  what `cacheKey` returns, and the salt files in `root`:
  `svelte.config.js`, `.mjs` and `.ts`, `tsconfig.json`,
  `jsconfig.json`, `bun.lock`, `bun.lockb`, `package-lock.json`,
  `pnpm-lock.yaml` and `yarn.lock`, since the preprocessors are
  functions svelte-bun can't read.
- **Compiled**: the path, the source after preprocessing,
  the Svelte and svelte-bun versions,
  `compilerOptions` with the file's `dynamicCompileOptions` merged in,
  the side, production, and `css`.

A preprocessor whose output depends on any other file,
as one that inlines another file's source does,
or one that reads a `tsconfig.json` that `extends` another,
a PostCSS or a Tailwind config, names those files in `cacheKey`,
or an edit to them serves the old output:

```ts
import { readFileSync } from "node:fs";

svelte({
  cache: true,
  // Each file a <FileSource src="…"> inlines, by its content.
  cacheKey: (path, source) =>
    [...source.matchAll(/<FileSource src="([^"]+)"/g)]
      .map(([, file]) => readFileSync(file, "utf8"))
      .join("\0"),
});
```

A hit marks its entry as read, by its mtime,
and an entry unread for longer than `maxAge`, 7 days unless set,
is removed, so a cache a CI run restores and saves again holds the
components of the last week, not every version since the first run.
The scan runs when the cache opens, at most once a day,
or once each `maxAge` if that's shorter,
and removes only files named as entries are.
`maxAge` is a number and a unit, `s`, `m`, `h` or `d`:

```ts
// build.ts
import { svelte } from "svelte-bun";

await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  plugins: [svelte({ cache: { dir: ".cache/svelte", maxAge: "30d" } })],
});
```

The dev server doesn't use the cache:
it keeps compiled modules in memory, and its output has HMR.
A directory that can't be created, as on a read-only checkout,
means no cache, and no error.

## One place for the options

The plugin can be the config, as `sveltekit()` is in SvelteKit 3:
a module exports the options and the plugin, and the dev server,
the build and other tools all read that module.

```ts
// scripts/svelte.ts
import { svelte, type SvelteBunOptions } from "svelte-bun";

export const options = {
  extensions: [".svelte", ".md"],
  preprocess: [pages()],
  cache: true,
} satisfies SvelteBunOptions;

// The dev server's, from bunfig.toml.
export default svelte(options);
```

```toml
# bunfig.toml
[serve.static]
plugins = ["./scripts/svelte.ts"]
```

```ts
// scripts/build.ts
import { svelte } from "svelte-bun";
import { options } from "./svelte.ts";

await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  plugins: [svelte({ ...options, production: true })],
});
```

A build spreads `options` rather than reusing the plugin,
since the dev server and the build differ in `production`.

### `api.options`

Each plugin gives the options it compiles with as `plugin.api.options`,
the same field vite-plugin-svelte uses: its own over `svelte.config.*`,
with the defaults filled in, read when first asked for and frozen.
`onwarn`, `load`, `production` and `side` are left out:
they belong to a build, not to the project.

```ts
import svelte from "./scripts/svelte.ts";

svelte.api.options;
// { root, extensions, preprocess, compilerOptions, css, conditions, cache, cacheKey,
//   dynamicCompileOptions, dedupe }
```

svelte-bun imports on Node too, from 22.12,
so a tool there can read the options; building needs Bun.
An editor that reads only `svelte.config.*`
can take them from the plugin, when the preprocessors run on Node:

```js
// svelte.config.js
import svelte from "./scripts/svelte.ts";
export default svelte.api.options;
```

## At runtime

`svelte-bun/register` compiles the `.svelte` files that `bun run`
and `bun test` import, with the options in `svelte.config.js`:

```toml
# bunfig.toml
preload = ["svelte-bun/register"]
```

It registers the same plugin with `Bun.plugin()`,
so `conditions` apply there too, with no `--conditions` flag,
and turns the compile [cache](#cache) on unless the config sets it off.

### The side at runtime

Without `side`, each file compiles for the environment it runs in:

| The file has                                                                  | Output   | `svelte` resolves to                  |
| :---------------------------------------------------------------------------- | :------- | :------------------------------------ |
| a DOM: `--environment jsdom` or `happy-dom`, or one a preload installed       | client   | its `browser` entry                   |
| no DOM, and a `@vitest-environment node` or `@jest-environment node` comment | server   | its default entry, for `svelte/server` |
| neither                                                                       | client   | what Bun resolves                     |

So one run passes both kinds of test file, with no `--conditions`:

```sh
bun test --isolate --environment jsdom
```

Under `--isolate` or `--parallel`, Bun runs the preload again for each
test file, so each file compiles on its own; without either,
the first file's environment holds for the run.
With `production` on, as `NODE_ENV=production bun test` sets it,
Svelte's own runtime follows the file's side too:
a node file gets the server build of the helpers its components call.
A `side` passed to `svelte()` in a preload of your own wins.

## Custom renderers

A custom renderer renders Svelte components to something other than the
DOM, such as a terminal.
Name its module in `svelte.config.js`:

```js
// svelte.config.js
export default {
  compilerOptions: {
    experimental: { customRenderer: "./src/terminal-renderer.js" },
  },
};
```

A relative path is relative to `root`; Svelte itself refuses one,
since each component would resolve it from its own directory.
With a renderer set, svelte-bun puts `svelte-custom-renderer` first in
`conditions`, so `svelte` resolves to the runtime that output needs,
and emits no CSS, since there's no DOM to style.
Every `.svelte` file compiles with the renderer, library components too:
a component and the snippets it renders must share one.

## Errors

Every error svelte-bun throws is a `SvelteBunError`,
with a `code` from `SvelteBunErrorCode` and a `kind`:
`setup` for something the app is missing,
`compile` for a file Svelte rejected.
`SB_SVELTE_MISSING` means `svelte` doesn't resolve from `root`.

## Not supported

- Svelte 2 and earlier.
- HMR on Svelte 3 and 4, which have none.
- Building on Node: the plugin uses Bun's plugin API and transpiler.
  Node can import it and read `api.options`.
- A build pipeline: prerendering, hydration,
  and inlining CSS are the app's, or an SSG's.

## Related

- [Compile API](compile.md): the same compile, without the plugin
- [Compared](compared.md): what the dev server breaks, and how
