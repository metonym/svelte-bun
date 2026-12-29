import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  futimesSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

import pkg from "../package.json" with { type: "json" };
import {
  type CompiledComponent,
  type CompileWarning,
  formatWarning,
} from "./component.ts";
import { nowMs, processStartMs } from "./env.ts";
import { SvelteBunError } from "./errors.ts";

// A preprocessed source, or a compiled one, on disk under a hash of
// everything it was made from, so a warm build or test run skips
// the work.

type Part = string | number | boolean | undefined;

/** Where the compile cache lives, and how long an unread entry stays. */
export type CacheOptions = {
  /**
   * The directory, relative to `root`; a leading `~/` is the home
   * directory. Checkouts that name one directory share its entries.
   * @default "node_modules/.cache/svelte-bun"
   */
  dir?: string;
  /**
   * How long an entry stays unread before a run removes it: a number,
   * then `s`, `m`, `h` or `d`.
   * @default "7d"
   */
  maxAge?: `${number}${"s" | "m" | "h" | "d"}`;
};

type CacheValue = boolean | string | CacheOptions;

type CacheSettings = { dir: string; maxAgeMs: number };

export type CompileCache = {
  preprocessed(key: readonly Part[]): string | undefined;
  savePreprocessed(key: readonly Part[], code: string): void;
  compiled(key: readonly Part[]): CompiledComponent | undefined;
  saveCompiled(key: readonly Part[], file: CompiledComponent): void;
  // Those not marked before, so a hit reports only them.
  markReported(warnings: readonly CompileWarning[]): CompileWarning[];
};

const DEFAULT_DIR = "node_modules/.cache/svelte-bun";
const DAY_MS = 24 * 60 * 60 * 1000;
// GitHub Actions evicts a cache unread for 7 days; an entry here lasts as
// long, so a CI cache that's saved after every run stays the size of a
// week's components.
const DEFAULT_MAX_AGE_MS = 7 * DAY_MS;
const DURATION = /^(\d+(?:\.\d+)?)([smhd])$/;
const UNIT_MS = new Map([
  ["s", 1000],
  ["m", 60 * 1000],
  ["h", 60 * 60 * 1000],
  ["d", DAY_MS],
]);
// Bumped when an entry's shape changes, so an older entry misses instead
// of reading as the new shape.
const ENTRY_FORMAT = 2;
// Only the cache's own files are pruned, so a `cache` that names a
// shared directory loses nothing else: entries, and the temporary files
// of writes a crash left.
const ENTRY_FILE = /^[0-9a-f]{64}\.json(?:\.\d+\.tmp)?$/;
// Its mtime is when the last scan for unread entries ran. Under
// `bun test --isolate` every test file opens the cache, so a scan runs
// at most once a day, or once each maxAge if that's shorter.
const PRUNED_MARKER = ".svelte-bun-pruned";
// The warnings a process has reported, one hash a line. Under `bun test
// --isolate` each test file starts with fresh globals in the same
// process, so a hit reports a warning once a run, not once a test file.
// The process's start in the name means a reused process ID starts
// empty.
const REPORTED_MARKER = /^\.reported-(\d+)-\d+$/;

function isCacheOptions(value: unknown): value is CacheOptions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.entries(value).every(
    ([key, field]) =>
      (key === "dir" || key === "maxAge") &&
      (field === undefined || typeof field === "string"),
  );
}

function parseDuration(value: string, label: string): number {
  const match = DURATION.exec(value);
  const unitMs = UNIT_MS.get(match?.[2] ?? "");
  if (!match || unitMs === undefined) {
    throw new SvelteBunError(
      "SB_CONFIG_INVALID",
      `${label}.maxAge is ${JSON.stringify(value)}: make it a duration such as "7d" or "12h"`,
    );
  }
  return Number(match[1]) * unitMs;
}

function resolveDir(root: string, dir: string): string {
  return dir.startsWith("~/")
    ? join(homedir(), dir.slice(2))
    : resolve(root, dir);
}

// The value as given, once it's checked, so api.options can report it,
// and what it sets: undefined settings for a cache that's off. `label`
// names where the value came from, for the error.
export function parseCacheOption(
  value: unknown,
  label: string,
  root: string,
): { value: CacheValue; settings: CacheSettings | undefined } {
  if (value === false) return { value, settings: undefined };
  if (value === true) {
    const settings = {
      dir: join(root, DEFAULT_DIR),
      maxAgeMs: DEFAULT_MAX_AGE_MS,
    };
    return { value, settings };
  }
  if (typeof value === "string") {
    const settings = {
      dir: resolveDir(root, value),
      maxAgeMs: DEFAULT_MAX_AGE_MS,
    };
    return { value, settings };
  }
  if (!isCacheOptions(value)) {
    throw new SvelteBunError(
      "SB_CONFIG_INVALID",
      `${label} is ${JSON.stringify(value) ?? String(value)}: make it true, false, a directory, or { dir, maxAge }`,
    );
  }
  const maxAgeMs =
    value.maxAge === undefined
      ? DEFAULT_MAX_AGE_MS
      : parseDuration(value.maxAge, label);
  return {
    value,
    settings: { dir: resolveDir(root, value.dir ?? DEFAULT_DIR), maxAgeMs },
  };
}

// What decides a preprocessor's output beyond the file: the config that
// names the preprocessors, the TypeScript config a TypeScript
// preprocessor reads, and the lockfile that pins their versions, since
// the functions themselves can't be hashed.
const SALT_FILES = [
  "svelte.config.js",
  "svelte.config.mjs",
  "svelte.config.ts",
  "tsconfig.json",
  "jsconfig.json",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
];

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it runs, as another user.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

function hashOf(parts: readonly Part[]): string {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const part of parts) {
    // A separator no part contains, so ["ab", "c"] and ["a",
    // "bc"] differ.
    hasher.update(`${part === undefined ? "\u0001" : String(part)}\u0000`);
  }
  return hasher.digest("hex");
}

// Only what exists counts, so adding a lockfile later misses once.
export function preprocessSalt(root: string): string {
  return hashOf(
    SALT_FILES.map((name) => {
      const path = join(root, name);
      return existsSync(path) ? readFileSync(path, "utf8") : undefined;
    }),
  );
}

// The path a compile's key holds. Svelte names a file under the working
// directory relative to it, in a dev compile and in the hash of its scoped
// CSS classes, so two checkouts' compiles of one source are the same.
// The whole path for a file outside it, as Svelte names that one, and when
// an option is a function that may read it, such as `cssHash`. A
// `warningFilter` only picks warnings, but its source doesn't show what it
// closes over, so the salt, which holds the config that has it, joins it.
export function pathKey(
  path: string,
  cwd: string,
  options: Readonly<Record<string, unknown>> | undefined,
  salt: string | undefined,
): string[] {
  const name = relative(cwd, path);
  let own = name.startsWith("..") || isAbsolute(name);
  let filtered = false;
  JSON.stringify(options, (option, value: unknown) => {
    if (typeof value === "function") {
      if (option === "warningFilter") filtered = true;
      else own = true;
    }
    return value;
  });
  if (own) return [path, cwd];
  return filtered ? [name, salt ?? ""] : [name];
}

function isWarning(value: unknown): value is CompileWarning {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string" &&
    "message" in value &&
    typeof value.message === "string" &&
    "filename" in value &&
    typeof value.filename === "string"
  );
}

function isCompiled(value: unknown): value is CompiledComponent {
  return (
    typeof value === "object" &&
    value !== null &&
    "js" in value &&
    typeof value.js === "string" &&
    "warnings" in value &&
    Array.isArray(value.warnings) &&
    value.warnings.every(isWarning)
  );
}

// A failure to stat or remove a file is another process's prune or
// write, so it's skipped: it costs at most a miss.
function pruneUnread(dir: string, maxAgeMs: number): void {
  const now = nowMs();
  const marker = join(dir, PRUNED_MARKER);
  try {
    const sinceMs = now - statSync(marker).mtimeMs;
    if (sinceMs < Math.min(maxAgeMs, DAY_MS)) return;
  } catch {
    // Never pruned.
  }
  try {
    writeFileSync(marker, "");
    for (const name of readdirSync(dir)) {
      const reporter = REPORTED_MARKER.exec(name)?.[1];
      if (!ENTRY_FILE.test(name) && reporter === undefined) continue;
      const path = join(dir, name);
      try {
        const stale =
          reporter === undefined
            ? now - statSync(path).mtimeMs > maxAgeMs
            : !isRunning(Number(reporter));
        if (stale) unlinkSync(path);
      } catch {
        // Gone already.
      }
    }
  } catch {
    // A cache that can't be pruned only grows.
  }
}

// One file per entry, so builds can share the folder; a broken entry is
// a miss. undefined where the directory can't be made, as on a read-only
// checkout: there's no cache then, and no error.
export function createCompileCache({
  dir,
  maxAgeMs,
}: CacheSettings): CompileCache | undefined {
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return undefined;
  }
  pruneUnread(dir, maxAgeMs);
  // A hit sets the entry's mtime, so a prune keeps what runs still read.
  // perf[compile cache]: only once the mtime is a day old, or a seventh
  // of maxAge if that's shorter, since the write adds 40% to a hit:
  // 6.6 µs on a 17 µs hit, Bun 1.4.6, Apple M2.
  const refreshAfterMs = Math.min(maxAgeMs / 7, DAY_MS);
  const refresh = (fd: number) => {
    try {
      const now = nowMs();
      if (now - fstatSync(fd).mtimeMs > refreshAfterMs) {
        futimesSync(fd, now / 1000, now / 1000);
      }
    } catch {
      // Read-only, as a checked-out cache can be: it ages out sooner.
    }
  };
  const read = <T>(
    name: string,
    isValid: (value: unknown) => value is T,
  ): T | undefined => {
    let fd: number;
    try {
      fd = openSync(join(dir, name), "r");
    } catch {
      return undefined;
    }
    try {
      const value: unknown = JSON.parse(readFileSync(fd, "utf8"));
      if (!isValid(value)) return undefined;
      refresh(fd);
      return value;
    } catch {
      return undefined;
    } finally {
      closeSync(fd);
    }
  };
  // Written beside its name and renamed into place, so a build that
  // reads the entry never sees half of it.
  const write = (name: string, value: unknown) => {
    const path = join(dir, name);
    const temporary = `${path}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(value));
      renameSync(temporary, path);
    } catch {
      // A cache that can't be written only costs the next build time.
    }
  };
  const named = (level: string, key: readonly Part[]) =>
    `${hashOf([ENTRY_FORMAT, pkg.version, level, ...key])}.json`;
  const isString = (value: unknown): value is string =>
    typeof value === "string";
  const reportedPath = join(
    dir,
    `.reported-${process.pid}-${Math.trunc(processStartMs())}`,
  );
  let reported: Set<string> | undefined;
  const reportedSoFar = (): Set<string> => {
    if (reported) return reported;
    try {
      reported = new Set(readFileSync(reportedPath, "utf8").split("\n"));
    } catch {
      reported = new Set();
    }
    return reported;
  };
  return {
    preprocessed(key) {
      return read(named("preprocess", key), isString);
    },
    savePreprocessed(key, code) {
      write(named("preprocess", key), code);
    },
    compiled(key) {
      return read(named("compile", key), isCompiled);
    },
    saveCompiled(key, file) {
      write(named("compile", key), file);
    },
    markReported(warnings) {
      if (warnings.length === 0) return [];
      const seen = reportedSoFar();
      const fresh: CompileWarning[] = [];
      let lines = "";
      for (const warning of warnings) {
        const id = Bun.hash(
          `${warning.code} ${formatWarning(warning)}`,
        ).toString(36);
        if (seen.has(id)) continue;
        seen.add(id);
        fresh.push(warning);
        lines += `${id}\n`;
      }
      if (lines !== "") {
        try {
          appendFileSync(reportedPath, lines);
        } catch {
          // Unwritten, a later test file reports the warning again.
        }
      }
      return fresh;
    },
  };
}
