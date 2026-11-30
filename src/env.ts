export function productionByEnv(): boolean {
  // eslint-disable-next-line no-restricted-properties -- the one env reader
  return process.env.NODE_ENV === "production";
}

// The variable's text, parsed where it's used, so a malformed value
// fails with the config error the plugin's other settings give.
export function compilerOptionsByEnv(): string | undefined {
  // eslint-disable-next-line no-restricted-properties -- the one env reader
  return process.env.SVELTE_BUN_COMPILER_OPTIONS;
}

export function warn(message: string): void {
  // eslint-disable-next-line no-console -- a build's warnings are for the person running it
  console.warn(message);
}

export function workingDirectory(): string {
  return process.cwd();
}

// Read when a file compiles, not when the plugin is made, since a preload
// after svelte-bun's may install the DOM.
export function hasDom(): boolean {
  const document: unknown = Reflect.get(globalThis, "document");
  return typeof document === "object" && document !== null;
}

// Under `bun test --isolate`, the running test file, since Bun runs the
// preload again for each.
export function entryFile(): string {
  return Bun.main;
}

// The process's start, not the clock's now, so it stays the same in
// every test file under `bun test --isolate`; `--watch` reruns change it.
export function processStartMs(): number {
  return performance.timeOrigin;
}

export function nowMs(): number {
  // eslint-disable-next-line no-restricted-properties -- the one clock reader
  return Date.now();
}
