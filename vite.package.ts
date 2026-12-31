/** The Vite+ config every published package instantiates: tasks, `vp pack` and vitest. */
import { defineConfig } from "vite-plus";
import { pureCalls } from "./scripts/pure-calls.ts";

/** Auto-tracked inputs minus node_modules churn, plus the lockfile. */
const cacheInputs = [
  { auto: true },
  "!node_modules/**",
  { pattern: "!node_modules/**", base: "workspace" as const },
  { pattern: "pnpm-lock.yaml", base: "workspace" as const },
];

/**
 * `modules` are the `src/<Module>.ts` files each published as a `./<Module>`
 * subpath; `tasks` are commands only this package has.
 */
export const packageConfig = (
  modules: ReadonlyArray<string>,
  tasks: Readonly<Record<string, { readonly command: string; readonly cache: false }>> = {},
) =>
  defineConfig({
    run: {
      tasks: {
        ...tasks,
        check: {
          command: "tsc -p tsconfig.json",
          dependsOn: [{ task: "check", from: "dependencies" }],
          cache: { input: cacheInputs, output: [] },
        },
        build: {
          command: "vp pack",
          dependsOn: [{ task: "build", from: "dependencies" }],
          cache: { input: cacheInputs, output: ["dist/**"] },
        },
        // Type-checks and runs every JSDoc `@example`; writes docs/ (gitignored).
        docgen: {
          command: 'PATH="$(cd ../../scripts/bin && pwd):$PATH" docgen',
          cache: false,
        },
        "test:unit": {
          command: "vp test run tests",
          cache: { env: ["VITEST_MAX_WORKERS", "NODE_OPTIONS"], input: cacheInputs, output: [] },
        },
      },
    },
    pack: {
      entry: ["src/index.ts", ...modules.map((module) => `src/${module}.ts`)],
      platform: "neutral",
      dts: true,
      sourcemap: true,
      // One file per source module: bundled, `export * as X` becomes an object
      // holding the whole module, which no bundler can drop parts of.
      unbundle: true,
      plugins: [pureCalls()],
    },
    test: {
      include: ["tests/**/*.test.ts"],
      testTimeout: 30_000,
      // CI's runners have two cores; `--maxWorkers` overrides it.
      maxWorkers: 2,
    },
  });
