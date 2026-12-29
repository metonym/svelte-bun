# Options

The options `svelte()` takes set how svelte-bun compiles;
the bunfig entries take none, and read `svelte.config.js`
and bunfig.toml's [`[svelte-bun]`](#bunfigtoml) instead.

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
| `root`            | where `svelte.config.js`, `bunfig.toml` and `svelte` resolve from                                                          | the working directory                         |
| `production`      | no development checks or HMR, Svelte's dev-only runtime code dropped, and `process.env.NODE_ENV` defined as `"production"`; off, Svelte's runtime runs in dev mode, whatever `NODE_ENV` says | `NODE_ENV === "production"`                   |
| `side`            | `"client"` or `"server"` output                                                                                            | what the dev server asks for; at runtime, [the environment's](#the-side-at-runtime); else `"client"` |
| `preprocess`      | Svelte preprocessors                                                                                                       | `svelte.config.js`'s                          |
| `extensions`      | the file extensions compiled as components, such as `".md"` for pages a preprocessor turns into components                    | `svelte.config.js`'s, else `[".svelte"]`      |
| `compilerOptions` | passed to Svelte's `compile()`                                                                                             | `svelte.config.js`'s                          |
| `dynamicCompileOptions` | a function of the file that returns compiler options for it, merged over `compilerOptions` and `bunfig.toml`'s overrides | `svelte.config.js`'s `vitePlugin.dynamicCompileOptions` |
| `dedupe`          | `svelte` and `svelte/*` resolve from `root`, whoever imports them                                                         | `true` on Svelte 3 and 4, `false` on 5        |
| `css`             | `"external"`: a stylesheet beside the component; `"injected"`: in the JS; a file's [own `css`](#css) wins for it | `compilerOptions.css`, else `"external"`   |
| `conditions`      | export conditions packages resolve through, the first match winning                                                        | `["svelte"]`                                  |
| `onwarn`          | what to do with each Svelte warning, `file:line:column message`                                                            | `svelte.config.js`'s `onwarn`; else print it, except under `node_modules` |
| `load`            | the source to compile in place of a file's own                                                                             | none                                          |
| `a11y`            | on Svelte 3 and 4, `"svelte5"` drops the [a11y warnings Svelte 5 skips](#svelte-3-and-4) on an element with a spread attribute; `"legacy"` keeps them | `svelte.config.js`'s `svelteBun.a11y`, then `bunfig.toml`'s; else `"svelte5"` |
| `cache`           | keep each component's preprocessed and compiled output on disk: `true`, a directory, or `{ dir, maxAge }`                  | `svelte.config.js`'s `svelteBun.cache`, then `bunfig.toml`'s; else on in Bun's dev server and runtime, off in `Bun.build` |
| `cacheKey`        | inputs from outside a file that change its preprocessed output                                                             | none                                          |
| `workers`         | how many worker threads one `Bun.build` also [compiles on](#workers)                                                        | `0`                                                                          |

## `svelte.config.js`

svelte-bun reads the first of `svelte.config.js`,
`.mjs` and `.ts` in `root`, and takes its `preprocess`,
`compilerOptions`, `extensions`, `onwarn`
and `vitePlugin.dynamicCompileOptions`, as vite-plugin-svelte does,
and its own `svelteBun.cache` and `svelteBun.a11y`.
An option passed to `svelte()` wins over the file.
A config that fails to load fails the build with `SB_CONFIG_UNREADABLE`,
and a `compilerOptions` that isn't an object,
`extensions` that aren't a list such as `[".svelte", ".md"]`,
an `onwarn` that isn't a function, or a `svelteBun` key other than
`cache` and `a11y`, with `SB_CONFIG_INVALID`.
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

## `bunfig.toml`

A project with no `svelte.config.js` sets svelte-bun in the
`bunfig.toml` in `root`, under `[svelte-bun]`,
which Bun leaves to svelte-bun.
It takes what TOML can say: `cache` and `a11y`,
in the forms the options take, and `overrides`,
compiler options for the files a glob matches:

```toml
# bunfig.toml
[test]
preload = ["svelte-bun/register"]

[svelte-bun]
cache = { maxAge = "14d" }

[[svelte-bun.overrides]]
files = ["**/*.async.svelte"]
compilerOptions = { experimental = { async = true } }
```

`files` is a glob or a list of globs,
matched with `Bun.Glob` against the file's path relative to `root`.
`**` matches outside `root` too, as `../src/Button.svelte`,
so a harness's override reaches the components it compiles from
beside it.
Each override that matches merges over the static `compilerOptions` key
by key, in the order they're written, before `dynamicCompileOptions`,
and is part of the compile cache's key.
A key other than these, or a value they don't take,
fails with `SB_CONFIG_INVALID`, naming `bunfig.toml` and the key,
every problem at once; a `bunfig.toml` that isn't TOML,
with `SB_CONFIG_UNREADABLE`.
Node has no TOML parser, so a tool there reads no `[svelte-bun]`.

## `SVELTE_BUN_COMPILER_OPTIONS`

A JSON object of compiler options, merged key by key over every file's,
after its overrides and `dynamicCompileOptions`,
so one run compiles every component another way:

```sh
SVELTE_BUN_COMPILER_OPTIONS='{"experimental":{"async":true}}' bun test
```

A compiler option passed to `svelte()`,
in `compilerOptions` or `dynamicCompileOptions`, wins over it.
The merged options are part of the compile cache's key,
so the run misses rather than reading the other mode's entries.
A value that isn't a JSON object fails with `SB_CONFIG_INVALID`.

## Precedence

Where one setting is set twice, the first of these wins:

1. Options passed to `svelte()`.
2. `SVELTE_BUN_COMPILER_OPTIONS`, for compiler options only.
3. `svelte.config.js`.
4. `bunfig.toml`'s `[svelte-bun]`.

Compiler options also layer within a file:
an override and `dynamicCompileOptions` merge over the static
`compilerOptions`, wherever those come from.
`css` layers too: the `css` option wins over a static
`compilerOptions.css`, and a `css` from an override,
`dynamicCompileOptions` or `SVELTE_BUN_COMPILER_OPTIONS` wins over both,
for its file.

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

Svelte 5 skips some a11y checks on an element with a spread attribute,
such as a component's `<div {...$$restProps} on:mouseover>`,
since the spread may supply what each looks for;
Svelte 3 and 4 run them.
With `a11y: "svelte5"`, the default,
svelte-bun drops those warnings on 3 and 4
when the element the warning's position falls in has a spread,
found in the template Svelte returns.
On carbon-components-svelte 0.114.9's `src/`,
Svelte 4.2 gives 207 warnings and keeps 5;
Svelte 3.59 gives 119 and keeps 9.
Every other warning stays, and so does every warning on an element with
no spread.
`a11y: "legacy"` keeps them all; Svelte 5 compiles as it always does.
The codes, from Svelte 5's `check_element`:

| Svelte 5                                            | Svelte 3 and 4                                      |
| :-------------------------------------------------- | :-------------------------------------------------- |
| `a11y_aria_activedescendant_has_tabindex`           | `a11y-aria-activedescendant-has-tabindex`           |
| `a11y_click_events_have_key_events`                 | `a11y-click-events-have-key-events`                 |
| `a11y_img_redundant_alt`                            | `a11y-img-redundant-alt`                            |
| `a11y_interactive_supports_focus`                   | `a11y-interactive-supports-focus`                   |
| `a11y_label_has_associated_control`                 | `a11y-label-has-associated-control`                 |
| `a11y_media_has_caption`                            | `a11y-media-has-caption`                            |
| `a11y_missing_attribute`                            | `a11y-missing-attribute`                            |
| `a11y_missing_content`                              | `a11y-missing-content`                              |
| `a11y_mouse_events_have_key_events`                 | `a11y-mouse-events-have-key-events`                 |
| `a11y_no_interactive_element_to_noninteractive_role` | `a11y-no-interactive-element-to-noninteractive-role` |
| `a11y_no_noninteractive_element_interactions`       | `a11y-no-noninteractive-element-interactions`, 4 only |
| `a11y_no_noninteractive_element_to_interactive_role` | `a11y-no-noninteractive-element-to-interactive-role` |
| `a11y_no_static_element_interactions`               | `a11y-no-static-element-interactions`, 4 only       |
| `a11y_role_has_required_aria_props`                 | `a11y-role-has-required-aria-props`                 |
| `a11y_consider_explicit_label`                      | none                                                |

`compileFile` keeps every warning: only the plugin takes `a11y`.
A harness that wants none of what's left sets an `onwarn` in a
`svelte.config.js` of its own, beside its `bunfig.toml`,
since the harness directory is `root`:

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
and its compiler options so far: the static `compilerOptions` with any
`bunfig.toml` override merged in.
Its result merges over those key by key,
nested objects such as `experimental` included,
and is part of the compile cache's key.
A `css` it returns sets that file's [`css`](#css),
over the `css` option.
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

The `css` option wins over a static `compilerOptions.css`,
as `svelte.config.js`'s, and stands for every file.
A `css` from a `bunfig.toml` override,
`dynamicCompileOptions` or `SVELTE_BUN_COMPILER_OPTIONS` wins over both
for its file, so one build can inject some components' CSS
and write the others':

```ts
// build.ts
import { svelte } from "svelte-bun";

await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  plugins: [
    svelte({
      dynamicCompileOptions: ({ filename }) =>
        filename.includes("/widgets/") ? { css: "injected" } : undefined,
    }),
  ],
});
```

A file whose `css` is `"injected"` gets no `.css` import,
on Svelte 3 and 4 too.
On 3 and 4, a config's `css: true` means `"injected"`
and `false` means `"external"`, as those versions read them.
Any other `css` fails the build with `SB_CONFIG_INVALID`,
naming the file.

## Library barrels

A component library's `index.js` often only re-exports its components.
Bun drops the components an app doesn't use, but keeps their CSS,
so svelte-bun rewrites a component's named import from such a barrel,
`import { Highlight } from "svelte-highlight"`, to the file
it re-exports.
A default import, one beside named imports,
and inline `type` specifiers work too.
A barrel that does anything else is left alone.

Only a barrel installed in `node_modules` is rewritten.
A library imported from source, through a monorepo workspace
or a `paths` alias, keeps every component its barrel reaches,
since each compiled component imports `svelte/internal/disclose-version`
for its side effect.
A `package.json` in the library's own folder with `"sideEffects": false`
lets Bun drop the unused ones; the app's root `package.json` doesn't
reach them.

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
A hit keeps its CSS.

A compile reports each of the component's warnings,
and a hit reports those its process hasn't yet,
so under `bun test --isolate` a warning prints once a run,
not once per test file that imports the component,
and under `--parallel` once a worker.
A process notes what it reported in a `.reported-<pid>-<start>` file in
the cache directory.

In the two dev loops, the cache is on unless `cache`
or `svelteBun.cache` sets it off.
Bun's dev server compiles every component again on each start;
in Bun's runtime, as `svelte-bun/register` runs under `bun test`
and `bun run`, each test file under `bun test --isolate` compiles again
every component it imports.
A hit skips both.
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
- **Compiled**: the path, relative to the working directory as Svelte
  names it, the source after preprocessing,
  the Svelte and svelte-bun versions,
  `compilerOptions` with the file's overrides,
  `dynamicCompileOptions` and `SVELTE_BUN_COMPILER_OPTIONS` merged in,
  the side, production, hot updates, and `css`.

Checkouts of one repository, such as git worktrees,
can share a directory, so a component one compiled is a hit in the rest:

```toml
# bunfig.toml
[svelte-bun]
cache = { dir = "~/.cache/svelte-bun" }
```

A leading `~/` is the home directory.
Preprocessed entries aren't shared, since a preprocessor may read files
beside the component, nor is a compile of a file outside the working
directory, or one with a function in its `compilerOptions`,
such as `cssHash`: their keys keep the whole path.
A `warningFilter` is the exception: its compiles are shared by checkouts
whose salt files match.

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
and removes only files named as entries are,
and the `.reported-` files of processes that have exited.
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

In the dev server, a hot update compiles the edited source,
which misses, and writes its entry, so the next start reads the edit.
Its entries carry Svelte's hot-update code, so a build never reads them,
nor the dev server a build's.
On 300 components, the dev server's first page took 446 ms without a
cache, 575 ms filling an empty one, and 142 ms from a warm one,
medians of 15 on Bun 1.4.6.

A directory that can't be created, as on a read-only checkout,
means no cache, and no error.

## `workers`

```ts
svelte({ workers: 2 });
```

A `Bun.build` that has compiled for half a second on its own thread
shares the rest with this many worker threads,
and stops them when it ends.
A small build, or one the [cache](#cache) holds, starts none,
and neither do the dev server and Bun's runtime.
The output is the same either way.

It's off by default, because it costs CPU and memory
and doesn't always save time: each worker loads its own copy of Svelte's
compiler and runs it slowly until it warms up.
It can help a cold build that is mostly compiling,
on a machine with idle cores.
Time your own build with and without it.
On a busy 8-core M2 with Bun 1.5.0, the medians were:

| Cold build                                     | No workers |      2 |      4 |
| ---------------------------------------------- | ---------: | -----: | -----: |
| 400 large components and nothing else, 8 runs  |      9.2 s |  6.5 s |  8.5 s |
| Carbon's docs, 1,645 components, 9 runs        |     12.8 s | 14.7 s | 12.7 s |

The docs build used 14.0 s of CPU time with none and 23.5 s with four.

Preprocessors, `load`, `cacheKey`, `onwarn` and a `warningFilter` run on
the build's thread, since a function can't be sent to a worker.
A component whose compiler options hold another function,
such as `cssHash`, compiles there too, and so does one that fails,
so its error is Svelte's own.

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
the same field vite-plugin-svelte uses: its own over `svelte.config.*`
and `bunfig.toml`'s `cache`, with the defaults filled in,
read when first asked for and frozen.
`onwarn`, `load`, `production`, `side` and `workers` are left out:
they belong to a build, not to the project.
So are `bunfig.toml`'s overrides and `SVELTE_BUN_COMPILER_OPTIONS`,
which Vite reads neither of.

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
and `bun test` import, with the options in `svelte.config.js`
and `bunfig.toml`'s `[svelte-bun]`:

```toml
# bunfig.toml
preload = ["svelte-bun/register"]
```

It registers the same plugin with `Bun.plugin()`,
so `conditions` apply there too, with no `--conditions` flag,
and turns the compile [cache](#cache) on unless a config sets it off.
[Testing](testing.md) sets up `bun test` from scratch.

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
Svelte's own runtime follows the file's side too:
a node file gets the server build of the helpers its components call.
It follows `production` as well: with `production: false`,
the runtime runs in dev mode, as its components compile,
with `NODE_ENV` unset or `"production"`.
A `side` passed to `svelte()` in a preload of your own wins.

### Both sides in one run

Bun loads a module once per process,
so without `--isolate` the first side to load a component holds it.
A `?client` or `?server` suffix loads a copy compiled for that side,
beside the other one:

```ts
import { flushSync, mount } from "svelte?client";
import { render } from "svelte/server";

import Card from "./Card.svelte";
import ClientCard from "./Card.svelte?client";
```

The components and `.svelte.ts` modules a copy imports,
a package's included, compile for its side,
and `svelte` inside it resolves by that side's conditions;
`svelte?client` does the same for the test file's own import.
Other modules stay shared between the copies,
so a plain `.ts` file that imports `svelte` gets the run's side.
TypeScript needs the suffixed modules declared:

```ts
declare module "*.svelte?client" {
  import type { Component } from "svelte";
  const component: Component;
  export default component;
}
declare module "svelte?client" {
  export { flushSync, mount } from "svelte";
}
```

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

- [Testing](testing.md): components and runes under `bun test`
- [Compile API](compile.md): the same compile, without the plugin
- [Compared](compared.md): what the dev server breaks, and how
