# Recipes

Recipes are complete setups for jobs svelte-bun leaves to the app:
prerendering, starting the client, build-time data, and types.

## Prerender a page

Build the app, build the component for the server, render it,
and put its `head` and `body` into the built page:

```ts
// build.ts
import { svelte } from "svelte-bun";

await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  minify: true,
  plugins: [svelte({ production: true })],
});

const server = await Bun.build({
  entrypoints: ["src/App.svelte"],
  outdir: "dist/.server",
  target: "bun",
  plugins: [svelte({ production: true, side: "server" })],
});
const { render } = await import("svelte/server");
const { default: App } = await import(server.outputs[0].path);
const { head, body } = render(App);

const page = Bun.file("dist/index.html");
const html = (await page.text())
  .replace("</head>", `${head}</head>`)
  .replace('<div id="app"></div>', `<div id="app">${body}</div>`);
await Bun.write(page, html);
```

`index.html` holds an empty `<div id="app"></div>` for the markup.

## Start the client

Hydrate the target when it holds prerendered markup,
and mount when it doesn't:

```ts
// src/main.ts
import { hydrate, mount } from "svelte";

import App from "./App.svelte";

const target = document.querySelector("#app") ?? document.body;
(target.firstChild ? hydrate : mount)(App, { target });
```

## Prerender many routes

A site with many pages keeps one route table that both builds read:
the server build renders each route into its own `index.html`,
and the client loads only the page it lands on.

```ts
// src/routes.ts
import type { Component } from "svelte";

export const routes: Record<string, () => Promise<{ default: Component }>> =
  {
    "/": () => import("./pages/Home.svelte"),
    "/about/": () => import("./pages/About.svelte"),
  };
```

```ts
// src/main.ts
import { hydrate, mount } from "svelte";

import { routes } from "./routes.ts";

const load = routes[location.pathname] ?? routes["/"];
const { default: Page } = await load();
const target = document.querySelector("#app") ?? document.body;
(target.firstChild ? hydrate : mount)(Page, { target });
```

```ts
// build.ts
import { svelte } from "svelte-bun";

await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  splitting: true,
  minify: true,
  // Absolute, so dist/about/index.html finds the same chunks.
  publicPath: "/",
  plugins: [svelte({ production: true })],
});

const server = await Bun.build({
  entrypoints: ["src/routes.ts"],
  outdir: "dist/.server",
  target: "bun",
  splitting: true,
  plugins: [svelte({ production: true, side: "server" })],
});
const entry = server.outputs.find((output) => output.kind === "entry-point");
const { routes }: typeof import("./src/routes.ts") = await import(
  entry!.path
);
const { render } = await import("svelte/server");

const shell = await Bun.file("dist/index.html").text();
for (const [path, load] of Object.entries(routes)) {
  const { default: Page } = await load();
  const { head, body } = render(Page);
  const html = shell
    .replace("</head>", `${head}</head>`)
    .replace('<div id="app"></div>', `<div id="app">${body}</div>`);
  await Bun.write(`dist${path}index.html`, html);
}
```

Each page's `<svelte:head>` lands in its own file,
and the scoped classes match, since both builds compile each component
from the same path.

## Build-time data with a macro

A Bun macro runs while the app builds,
and its return value is inlined into the output:

```ts
// src/data.ts
import { loadExamples } from "./examples.js" with { type: "macro" };

export const examples = loadExamples();
```

A macro sees the environment the build's process started with:
Bun 1.5 runs macros on their own thread,
and neither a `define` nor a later change to `process.env` reaches them.
So with `production: true`, the app's code sees `NODE_ENV` as
`"production"`, but a macro sees it only when the build starts that way:

```sh
NODE_ENV=production bun build.ts
```
Write the macro in JavaScript, with a `.d.ts` beside it:
a TypeScript macro brings its imports into the client's typecheck.

## Import CSS from TypeScript

Svelte's types declare `*.svelte` modules,
and Bun's don't declare `*.css`, so an app that imports a stylesheet
declares it once:

```ts
// src/env.d.ts
declare module "*.css";
```

## Component tests with statius

`svelte-bun/host` is the page side of statius's component testing:
a host page registers the components a test can mount,
and `mount("Counter", { props })` in a statius test renders one.

```ts
// ct/host.ts
import { createHost } from "svelte-bun/host";
import Counter from "../src/Counter.svelte";

createHost({ Counter });
```

```html
<!-- ct/index.html -->
<main id="root"></main>
<script type="module" src="./host.ts"></script>
```

Build it with the plugin, then serve the output to the test run:

```ts
await Bun.build({
  entrypoints: ["ct/index.html"],
  outdir: "dist-ct",
  plugins: [svelte({ side: "client" })],
});
```

With many fixtures, wrap each in `lazy` so the page imports one only
when a test mounts it, as Playwright's component testing does.
A page that imports them all up front loads every chunk they import,
so a test can't route one, and module state one fixture sets is there
for the next:

```ts
import { createHost, lazy } from "svelte-bun/host";

createHost({
  Counter: lazy(() => import("../src/Counter.svelte")),
  Tabs: lazy(() => import("../src/Tabs.svelte")),
});
```

Build with `splitting: true` to give each its own chunk.

`createHost` mounts through `svelte/legacy`'s class API,
as Playwright's Svelte component testing does:
`update` sets props in place, so the component keeps its state,
and `on` adds a listener for a component event.
It needs Svelte 5.

Two things differ from a Vite-built host page:

- `Bun.build` leaves a template-literal `import()`,
  such as ``import(`./languages/${name}.js`)``, unbundled,
  where Vite expands it into a glob.
  Write the imports out as a map
  instead: `{ js: () => import("./languages/js.js"), … }`.
- Bun names chunks `chunk-[hash].js`.
  A test that routes a chunk by its name sets
  `naming: { chunk: "[name]-[hash].[ext]" }`, Vite's pattern.

## Not supported

- Source maps: Bun drops a plugin's source map,
  so an error in a component points at its compiled line.

## Related

- [Testing](testing.md): the components these pages render,
  under `bun test`
- [Options](options.md): what `production` and the other options do
