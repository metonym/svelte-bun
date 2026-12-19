# svelte-bun

Svelte for Bun's dev server, Bun.build and bun test.

svelte-bun compiles Svelte components and rune modules wherever Bun
loads them: the dev server with hot updates, `Bun.build`,
`bun run` and `bun test`, each from one line of bunfig.
It reads `svelte.config.js`, so preprocessors and compiler options carry
over from a Vite project.
When Svelte rejects a file, the build or test fails with the file,
line and column, and Svelte's message.

| On Bun 1.4.6, Svelte 5.59.1                             | `bun-plugin-svelte` 0.0.6                                        | `svelte-bun`            |
| :------------------------------------------------------ | :--------------------------------------------------------------- | :---------------------- |
| `<svelte:head>` in the dev server                       | `undefined is not an object (evaluating '$.document.title = …')` | ✓                       |
| a library's `svelte` export condition                   | `Could not resolve: "fake-lib"`                                  | ✓                       |
| `@import "./card.css"` in a component in a subdirectory | `Could not resolve: "./card.css"`                                | ✓                       |
| preprocessors and `svelte.config.js`                    | ✗                                                                | ✓                       |
| components in `bun test`                                | a preload you write                                              | `svelte-bun/register`   |
| a minimal app, `minify: true`, production               | 21.2 kB gzip                                                     | 18.7 kB gzip            |

**Components test in `bun test`**, in a DOM or on the server,
with no Vite and no Vitest:

```ts
// src/Counter.test.ts
import { expect, test } from "bun:test";
import { flushSync, mount, unmount } from "svelte";

import Counter from "./Counter.svelte";

test("counts each click", () => {
  const counter = mount(Counter, {
    target: document.body,
    props: { label: "Likes" },
  });
  const button = document.querySelector("button");
  button?.click();
  flushSync();
  expect(button?.textContent).toBe("Likes: 1");
  unmount(counter);
});
```

```text
$ bun test src/Counter.test.ts
bun test v1.5.0 (9749a871a)

 1 pass
 0 fail
 1 expect() calls
Ran 1 test across 1 file. [161.00ms]
```

Each compile is cached on disk, so a suite compiles a component once,
not once per test file: 40 test files run in 141 ms on the server
and 591 ms in happy-dom, each file loading its own modules, on an M2.
For a real browser, `svelte-bun/host` mounts components for statius's
component tests.

## Quick start

```sh
bun add -d svelte-bun svelte happy-dom
```

```toml
# bunfig.toml
[serve.static]
plugins = ["svelte-bun"]

[test]
preload = ["svelte-bun/register"]
environment = "happy-dom"
```

```sh
bun index.html
```

Bun's dev server serves `index.html`,
compiling each `.svelte` file it reaches, with hot updates.
Options come from `svelte.config.js`, as under Vite,
or from `[svelte-bun]` in `bunfig.toml`.

```sh
# start the dev server, with hot updates
bun index.html
# run every test file, each with its own modules
bun test --isolate=modules
# run one test file
bun test src/Counter.test.ts
# build for production
bun build.ts
```

The dev server, the DOM environment and `--isolate=modules` need Bun
1.5.0;
[Testing](https://github.com/metonym/svelte-bun/blob/master/docs/testing.md)
covers `bun test` on Bun 1.4.5.

## From code

A production build:

```ts
// build.ts
import { svelte } from "svelte-bun";

await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  minify: true,
  plugins: [svelte({ production: true })],
});
```

`production` drops Svelte's development checks and the dev-only code in
its runtime; it defaults to `NODE_ENV === "production"`.
`side: "server"` builds components for `svelte/server`,
to prerender pages.

## Docs

- [Testing](https://github.com/metonym/svelte-bun/blob/master/docs/testing.md):
  DOM and server tests, runes in a test file,
  components in a real browser with `svelte-bun/host`, speed, Bun 1.4.5
- [Options](https://github.com/metonym/svelte-bun/blob/master/docs/options.md):
  every option, `svelte.config.js`, the cache, Svelte 3 and 4,
  custom renderers
- [Recipes](https://github.com/metonym/svelte-bun/blob/master/docs/recipes.md):
  prerendering, hydrating, build-time data, CSS types,
  and a host page for component tests
- [Compile API](https://github.com/metonym/svelte-bun/blob/master/docs/compile.md):
  `compileFile()` and `scanImports()`, for another host
- [Compared](https://github.com/metonym/svelte-bun/blob/master/docs/compared.md):
  what differs from `bun-plugin-svelte`, and how it was measured

These docs ship in the package, at `node_modules/svelte-bun/docs/`.
