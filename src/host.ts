// A component-testing host page for Svelte 5, the page side of
// statius's `createComponentTest`: a bundle built with this plugin
// calls `createHost` with its components, and a test mounts any of them
// by name. Mounting goes through svelte/legacy's class API, as
// Playwright's Svelte CT does, since `$set` updates props in place and
// `$on` takes the listeners `on` names; a fixture URL's query string
// mounts with its values as string props. A `lazy` entry imports its
// component when a test first mounts it.

import type { Component } from "svelte";
import type { createClassComponent } from "svelte/legacy";

type Props = Readonly<Record<string, unknown>>;
type Listeners = Readonly<Record<string, (...args: unknown[]) => unknown>>;

// Svelte is a peer dependency, so the module loads it when it first
// mounts: importing svelte-bun/host doesn't need it installed.
async function loadSvelte(): Promise<{
  createClassComponent: typeof createClassComponent;
  tick: () => Promise<void>;
}> {
  const [{ tick }, legacy] = await Promise.all([
    import("svelte"),
    import("svelte/legacy"),
  ]);
  return { createClassComponent: legacy.createClassComponent, tick };
}

/** What `createHost` sets as `window.__host`: statius's ComponentHost. */
export interface SvelteHost {
  mount(name: string, search: string, keep: boolean): Promise<void>;
  clear(): void;
  mountComponent(name: string, props: Props, on: Listeners): Promise<void>;
  updateComponent(props: Props, on: Listeners): Promise<void>;
}

// eslint-disable-next-line typescript/no-explicit-any -- a registry holds components of any props, as Svelte's own types do
type AnyComponent = Component<any>;

/** A component `createHost` imports when a test first mounts it. */
export interface LazyComponent {
  readonly load: () => Promise<{ readonly default: AnyComponent }>;
}

// A component is a function too, so `lazy` marks the loaders it makes.
const loaders = new WeakSet<object>();

/**
 * Wraps a loader, `() => import("./Button.svelte")`, so `createHost`
 * imports the component only when a test mounts it: a page that loads
 * every fixture up front loads every chunk they import.
 */
export function lazy(
  load: () => Promise<{ readonly default: AnyComponent }>,
): LazyComponent {
  const entry: LazyComponent = { load };
  loaders.add(entry);
  return entry;
}

function isLazy(entry: AnyComponent | LazyComponent): entry is LazyComponent {
  return loaders.has(entry);
}

export interface HostOptions {
  /** Where components mount; the `#root` element by default. */
  readonly target?: Element;
}

/**
 * Sets `window.__host` to mount `components` by name, for statius's
 * `createComponentTest` and `hostMode`.
 */
export function createHost(
  components: Readonly<Record<string, AnyComponent | LazyComponent>>,
  options: HostOptions = {},
): SvelteHost {
  const target = options.target ?? document.getElementById("root");
  if (!target)
    throw new Error(
      "createHost: no #root element; pass the element components mount into as target",
    );
  let instance: ReturnType<typeof createClassComponent> | null = null;

  const listen = (on: Listeners): void => {
    for (const [event, callback] of Object.entries(on))
      instance?.$on(event, callback);
  };

  const host: SvelteHost = {
    async mount(name, search) {
      const props = Object.fromEntries(new URLSearchParams(search));
      await host.mountComponent(name, props, {});
    },
    clear() {
      instance?.$destroy();
      instance = null;
    },
    async mountComponent(name, props, on) {
      host.clear();
      const entry = components[name];
      if (!entry)
        throw new Error(
          `createHost: no component "${name}"; it has ${Object.keys(components).join(", ") || "none"}`,
        );
      const [component, svelte] = await Promise.all([
        isLazy(entry) ? entry.load().then((module) => module.default) : entry,
        loadSvelte(),
      ]);
      instance = svelte.createClassComponent({
        component,
        target,
        props: { ...props },
      });
      listen(on);
      await svelte.tick();
    },
    async updateComponent(props, on) {
      if (!instance) throw new Error("createHost: nothing is mounted");
      instance.$set({ ...props });
      listen(on);
      await (await loadSvelte()).tick();
    },
  };
  Reflect.set(window, "__host", host);
  return host;
}
