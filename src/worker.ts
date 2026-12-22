// A compile pool's worker: it answers its requests in order.

import { parentPort, workerData } from "node:worker_threads";

import { compileComponent, type SvelteCompiler } from "./component.ts";
import type { CompileReply, CompileRequest, SeenWarning } from "./pool.ts";

// eslint-disable-next-line typescript/no-unsafe-assignment -- import.meta.require is untyped; the plugin checked this module's shape
const compiler: SvelteCompiler = import.meta.require(String(workerData));

function compile(request: CompileRequest): CompileReply {
  const { source, options, a11y, filtered } = request;
  const seen: SeenWarning[] = [];
  // Svelte's own warning, not compileComponent's, because the filter a
  // project wrote reads the file name as Svelte writes it.
  const warningFilter = (warning: { toString(): string }) => {
    seen.push({
      fields: { ...warning },
      text: warning.toString(),
      json: JSON.stringify(warning),
    });
    return true;
  };
  const given = filtered
    ? {
        ...options,
        compilerOptions: { ...options.compilerOptions, warningFilter },
      }
    : options;
  try {
    return { out: compileComponent(compiler, source, given, a11y), seen };
  } catch {
    // The build's thread compiles it again and throws Svelte's own error,
    // which would lose its class and fields in a message.
    return undefined;
  }
}

parentPort?.on("message", (request: CompileRequest) => {
  parentPort?.postMessage(compile(request));
});
parentPort?.postMessage("ready");
