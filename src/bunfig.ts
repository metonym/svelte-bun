import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parseCacheOption } from "./cache.ts";
import { type A11yMode, parseA11yMode } from "./component.ts";
import { SvelteBunError } from "./errors.ts";

export type Override = {
  readonly globs: readonly Bun.Glob[];
  readonly compilerOptions: Readonly<Record<string, unknown>>;
};

type BunfigSettings = {
  cache?: ReturnType<typeof parseCacheOption>;
  a11y?: A11yMode;
  overrides: readonly Override[];
};

const SECTION = "svelte-bun";
const KEYS = ["cache", "a11y", "overrides"];
const OVERRIDE_KEYS = ["files", "compilerOptions"];
const NO_SETTINGS: BunfigSettings = { overrides: [] };

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution =
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(
        Math.min(
          (previous[j] ?? 0) + 1,
          (current[j - 1] ?? 0) + 1,
          substitution,
        ),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

function unknownKeys(
  table: Record<string, unknown>,
  known: readonly string[],
  path: string,
): string[] {
  return Object.keys(table)
    .filter((key) => !known.includes(key))
    .map((key) => {
      const near = known.find((name) => editDistance(name, key) <= 2);
      const hint = near === undefined ? "" : ` (did you mean "${near}"?)`;
      return `${path}: unknown key ${JSON.stringify(key)}${hint}`;
    });
}

function parseOverride(
  value: unknown,
  path: string,
  problems: string[],
): Override | undefined {
  if (!isTable(value)) {
    problems.push(
      `${path} is ${JSON.stringify(value)}: make it a table of files and compilerOptions`,
    );
    return undefined;
  }
  problems.push(...unknownKeys(value, OVERRIDE_KEYS, path));
  const files = typeof value.files === "string" ? [value.files] : value.files;
  const globs =
    Array.isArray(files) &&
    files.length > 0 &&
    files.every((file) => typeof file === "string")
      ? files.map((file) => new Bun.Glob(String(file)))
      : undefined;
  if (!globs) {
    problems.push(
      `${path}.files is ${JSON.stringify(value.files) ?? "missing"}: make it a glob or a list of globs`,
    );
  }
  const compilerOptions = value.compilerOptions;
  if (!isTable(compilerOptions)) {
    problems.push(
      `${path}.compilerOptions is ${JSON.stringify(compilerOptions) ?? "missing"}: make it a table such as { experimental = { async = true } }`,
    );
  }
  return globs && isTable(compilerOptions)
    ? { globs, compilerOptions }
    : undefined;
}

// Every problem at once, so a section with three typos fails once.
function parseSection(section: unknown, root: string): BunfigSettings {
  const problems: string[] = [];
  if (!isTable(section)) {
    problems.push(
      `${SECTION} is ${JSON.stringify(section)}: make it a table, [${SECTION}]`,
    );
  }
  const table = isTable(section) ? section : {};
  problems.push(...unknownKeys(table, KEYS, SECTION));
  const settings: BunfigSettings = { overrides: [] };
  if (table.cache !== undefined) {
    try {
      settings.cache = parseCacheOption(table.cache, `${SECTION}.cache`, root);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (table.a11y !== undefined) {
    try {
      settings.a11y = parseA11yMode(table.a11y, `${SECTION}.a11y`);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  const overrides = table.overrides;
  if (overrides !== undefined && !Array.isArray(overrides)) {
    problems.push(
      `${SECTION}.overrides is ${JSON.stringify(overrides)}: make it a list of tables, [[${SECTION}.overrides]]`,
    );
  }
  if (Array.isArray(overrides)) {
    settings.overrides = overrides.flatMap((value: unknown, i) => {
      const override = parseOverride(
        value,
        `${SECTION}.overrides[${i}]`,
        problems,
      );
      return override ? [override] : [];
    });
  }
  if (problems.length > 0) {
    throw new SvelteBunError(
      "SB_CONFIG_INVALID",
      `svelte-bun config: bunfig.toml: ${problems.join("; ")}`,
    );
  }
  return settings;
}

// Bun takes a section it doesn't know without a warning, so svelte-bun's
// settings live in the bunfig.toml a project has already. Node has no
// TOML parser, so a tool there reads none.
export function loadBunfigSettings(root: string): BunfigSettings {
  const file = join(root, "bunfig.toml");
  if (!("Bun" in globalThis) || !existsSync(file)) return NO_SETTINGS;
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(readFileSync(file, "utf8"));
  } catch (cause) {
    throw new SvelteBunError(
      "SB_CONFIG_UNREADABLE",
      "svelte-bun config: bunfig.toml failed to parse: fix the error Bun gives",
      { cause },
    );
  }
  const section = isTable(parsed) ? parsed[SECTION] : undefined;
  return section === undefined ? NO_SETTINGS : parseSection(section, root);
}
