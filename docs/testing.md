# Testing

svelte-bun compiles the components and rune modules a test file imports,
so `bun test` mounts them in a DOM or renders them on the server,
with no Vite and no Vitest.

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

```svelte
<!-- src/Counter.svelte -->
<script lang="ts">
  let { label = "Clicks" }: { label?: string } = $props();
  let count = $state(0);
</script>

<button onclick={() => count++}>{label}: {count}</button>
```

## Set up

Install a DOM for Bun's test runner,
then preload svelte-bun and name the DOM in `bunfig.toml`:

```sh
bun add -d svelte-bun svelte happy-dom
```

```toml
# bunfig.toml
[test]
preload = ["svelte-bun/register"]
environment = "happy-dom"
```

```sh
bun test --isolate=modules
```

`--isolate=modules` loads each test file's modules afresh,
so each file compiles for its own side:
a DOM test and a server test pass in one run.
`environment` takes `"jsdom"` too, with `jsdom` installed.
The options in `svelte.config.js` apply, as in the dev server.
`environment` and `--isolate=modules` need Bun 1.5.0;
[On Bun 1.4.5](#on-bun-145) sets up the same tests without them.

## On the server

A test file marked for Node gets server output, for `svelte/server`,
while the rest of the run keeps its DOM:

```ts
// src/Counter.ssr.test.ts
// @vitest-environment node
import { expect, test } from "bun:test";
import { render } from "svelte/server";

import Counter from "./Counter.svelte";

test("renders on the server", () => {
  const { body } = render(Counter, { props: { label: "Likes" } });
  expect(body).toContain("Likes: 0");
});
```

`@jest-environment node` works too.
[The side at runtime](options.md#the-side-at-runtime) lists how each
file's side is picked, and
[Both sides in one run](options.md#both-sides-in-one-run) loads a client
copy and a server copy of a component in one test file.

## Runes in a test file

A test file named `*.svelte.test.ts` compiles as a rune module,
so it can hold state and run effects, as under Vite:

```ts
// src/counter.svelte.ts
export function createCounter() {
  let count = $state(0);
  const double = $derived(count * 2);
  return {
    get double() {
      return double;
    },
    increment() {
      count++;
    },
  };
}
```

```ts
// src/counter.svelte.test.ts
import { expect, test } from "bun:test";
import { flushSync } from "svelte";

import { createCounter } from "./counter.svelte.ts";

test("an effect sees each change", () => {
  const counter = createCounter();
  const seen: number[] = [];
  const cleanup = $effect.root(() => {
    $effect(() => {
      seen.push(counter.double);
    });
  });
  flushSync();
  counter.increment();
  flushSync();
  expect(seen).toEqual([0, 2]);
  cleanup();
});
```

Any name with `.svelte.`
before its `.ts` or `.js` compiles this way.

## Testing Library

`@testing-library/svelte` renders and queries a component as a
user would:

```sh
bun add -d @testing-library/svelte @testing-library/dom
```

```ts
// src/Counter.tl.test.ts
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";

import Counter from "./Counter.svelte";

afterEach(cleanup);

test("counts each click", async () => {
  render(Counter, { label: "Likes" });
  const button = screen.getByRole("button");
  await fireEvent.click(button);
  expect(button.textContent).toBe("Likes: 1");
});
```

## In a real browser

`svelte-bun/host` mounts components in a real browser for
[statius](https://github.com/metonym/statius)'s component tests:
a host page registers them by name, and a test mounts one with props,
clicks it, updates it and unmounts it.

```ts
// ct/host.ts
import { createHost } from "svelte-bun/host";

import Counter from "../src/Counter.svelte";

createHost({ Counter });
```

```ts
// ct/counter.e2e.ts
import { createComponentTest } from "statius/ct";
import { expect } from "statius";

const test = createComponentTest({ page: "/index.html" });

test("keeps its count when a prop changes", async ({ mount }) => {
  const counter = await mount("Counter", { props: { label: "Likes" } });
  const button = counter.getByRole("button");
  await button.click();
  await counter.update({ props: { label: "Total" } });
  await expect(button).toHaveText("Total: 1");
});
```

[Component tests with statius](recipes.md#component-tests-with-statius)
builds and serves the host page.
With many fixtures, `lazy(() => import("../src/Counter.svelte"))`
imports each only when a test mounts it,
so one test's chunks and module state don't load for the next.
`createHost` needs Svelte 5.

## Speed

svelte-bun keeps each compile in `node_modules/.cache/svelte-bun`,
so a component compiles once for the whole suite,
and again only when its source, its options or the lockfile change.
Bun loads Svelte's own runtime files itself, not through the plugin.

40 test files, each rendering one component, on an M2 with Bun 1.4.6,
medians of 10 runs:

| Environment | `bun test --isolate=modules` |
| :---------- | ---------------------------: |
| server      |                       141 ms |
| happy-dom   |                       591 ms |
| jsdom       |                       980 ms |

Most of a DOM file's time is the DOM starting up,
so happy-dom suits a large suite.
`--parallel` spreads the files over processes;
each process shares the same compile cache.

## On Bun 1.4.5

Bun 1.4.5's test runner has no `environment` and no `--isolate=modules`,
and its runtime skips the plugin when resolving `svelte`,
so a DOM test gets Svelte's server build
and `mount` throws `` `mount(...)` is not available on the server ``.
Install the DOM with a preload, and resolve Svelte's browser build
with `--conditions`:

```sh
bun add -d @happy-dom/global-registrator
```

```ts
// happydom.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
```

```toml
# bunfig.toml
[test]
preload = ["./happydom.ts", "svelte-bun/register"]
```

```sh
bun test --isolate --conditions browser
```

Server tests run apart, from a config without the DOM:

```toml
# bunfig.server.toml
[test]
preload = ["svelte-bun/register"]
```

```sh
bun --config=bunfig.server.toml test --isolate src/Counter.ssr.test.ts
```

## Not supported

- Vitest: a project on Vite keeps `vite-plugin-svelte`,
  and svelte-bun's cache and options serve `bun test` alone.
- A mixed run without isolation: Bun loads a module once per process,
  so the first test file's side holds for the run.
  Pass `--isolate=modules`, `--isolate` or `--parallel`.

## Related

- [Options](options.md#at-runtime): the preload,
  its cache and its options
- [Recipes](recipes.md): the statius host page,
  prerendering and hydrating
- [Compared](compared.md): what `bun-plugin-svelte` does in `bun test`
