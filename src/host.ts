// A component-testing host page for Svelte 5, the page side of
// statius's `createComponentTest`: a bundle built with this plugin
// calls `createHost` with its components, and a test mounts any of them
// by name. Mounting goes through svelte/legacy's class API, as
// Playwright's Svelte CT does, since `$set` updates props in place and
// `$on` takes the listeners `on` names; a fixture URL's query string
// mounts with its values as string props.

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

export interface HostOptions {
  /** Where components mount; the `#root` element by default. */
  readonly target?: Element;
}

/**
 * Sets `window.__host` to mount `components` by name, for statius's
 * `createComponentTest` and `hostMode`.
 */
export function createHost(
  // eslint-disable-next-line typescript/no-explicit-any -- a registry holds components of any props, as Svelte's own types do
  components: Readonly<Record<string, Component<any>>>,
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
      const component = components[name];
      if (!component)
        throw new Error(
          `createHost: no component "${name}"; it has ${Object.keys(components).join(", ") || "none"}`,
        );
      const svelte = await loadSvelte();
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
