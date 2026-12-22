// Worker threads that compile a cold build's components. A build loads
// this once its own thread has compiled for a while.

import { Worker } from "node:worker_threads";

import type {
  A11yMode,
  CompiledComponent,
  CompileFileOptions,
} from "./component.ts";

export type CompileRequest = {
  source: string;
  options: CompileFileOptions;
  a11y: A11yMode;
  /** Whether to return what a `warningFilter` would be given. */
  filtered: boolean;
};

// Svelte's warning, with what its class's methods return, since a
// message carries fields alone.
export type SeenWarning = { fields: object; text: string; json: string };

/** Undefined where the compile threw. */
export type CompileReply =
  { out: CompiledComponent; seen: SeenWarning[] } | undefined;

type Job = {
  request: CompileRequest;
  done: (reply: CompileReply) => void;
};

type Lane = {
  worker: Worker;
  ready: boolean;
  /** Sent and not yet answered, oldest first, as a worker answers. */
  sent: Job[];
};

export type CompilePool = {
  /**
   * Undefined when the caller must compile it: its turn came while every
   * worker was busy, its options hold a function, its worker died, or it
   * doesn't compile, so the error is Svelte's own.
   */
  compile: (
    source: string,
    options: CompileFileOptions,
    a11y: A11yMode,
  ) => Promise<CompiledComponent | undefined> | undefined;
  close: () => void;
};

// One to compile and one to wait, so a worker never idles for a reply's
// round trip, and one that starts late still finds work.
const IN_FLIGHT = 2;

function toWarning({ fields, text, json }: SeenWarning): object {
  const methods = {
    toString: () => text,
    toJSON: (): unknown => JSON.parse(json),
  };
  const warning = { ...fields };
  Object.setPrototypeOf(warning, methods);
  return warning;
}

function startWorker(compilerPath: string): Worker {
  // The built name is a literal, so the build finds the worker.
  return new Worker(
    import.meta.url.endsWith(".ts")
      ? new URL("./worker.ts", import.meta.url)
      : new URL("./worker.js", import.meta.url),
    { workerData: compilerPath },
  );
}

export function createCompilePool(
  size: number,
  compilerPath: string,
): CompilePool {
  const lanes: Lane[] = [];
  const queue: Job[] = [];

  const feed = (lane: Lane) => {
    while (lane.ready && lane.sent.length < IN_FLIGHT) {
      const job = queue.shift();
      if (!job) return;
      try {
        lane.worker.postMessage(job.request);
        lane.sent.push(job);
      } catch {
        // A function, such as a custom cssHash, can't be posted.
        job.done(undefined);
      }
    }
  };
  // The build's thread has warm code, so it compiles too, one job per turn
  // of its event loop, and answers the workers in between.
  let sharing = false;
  const share = () => {
    if (sharing || queue.length === 0 || !lanes.some((l) => l.ready)) return;
    sharing = true;
    setImmediate(() => {
      sharing = false;
      queue.shift()?.done(undefined);
      share();
    });
  };
  const drop = (lane: Lane) => {
    const at = lanes.indexOf(lane);
    if (at === -1) return;
    lanes.splice(at, 1);
    const left = lanes.length > 0 ? [] : queue.splice(0);
    for (const job of [...lane.sent.splice(0), ...left]) job.done(undefined);
  };

  for (let i = 0; i < size; i++) {
    const lane: Lane = {
      worker: startWorker(compilerPath),
      ready: false,
      sent: [],
    };
    const { worker } = lane;
    worker.unref();
    worker.on("message", (reply: CompileReply | "ready") => {
      if (reply === "ready") lane.ready = true;
      else lane.sent.shift()?.done(reply);
      feed(lane);
      share();
    });
    // A worker that can't start, or dies: what it had is the caller's.
    worker.on("error", () => drop(lane));
    worker.on("exit", () => drop(lane));
    lanes.push(lane);
  }

  return {
    compile(source, options, a11y) {
      if (lanes.length === 0) return undefined;
      const { warningFilter, ...compilerOptions } =
        options.compilerOptions ?? {};
      // Svelte's filter runs here, on what the worker's compile gave it,
      // since a function can't be posted.
      const filter =
        typeof warningFilter === "function" ? warningFilter : undefined;
      const request: CompileRequest = {
        source,
        options: filter ? { ...options, compilerOptions } : options,
        a11y,
        filtered: filter !== undefined,
      };
      return new Promise<CompileReply>((done) => {
        queue.push({ request, done });
        for (const lane of lanes) feed(lane);
        share();
      }).then((reply) => {
        if (!reply || !filter) return reply?.out;
        const { out, seen } = reply;
        if (seen.length !== out.warnings.length) return undefined;
        const kept = seen.map((warning) =>
          Boolean(Reflect.apply(filter, undefined, [toWarning(warning)])),
        );
        return { ...out, warnings: out.warnings.filter((_, i) => kept[i]) };
      });
    },
    close() {
      for (const lane of lanes.slice()) {
        drop(lane);
        void lane.worker.terminate();
      }
    },
  };
}
