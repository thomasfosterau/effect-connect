import { defineConfig } from "vite-plus";
import { recommended } from "@effect/tsgo/oxlint-presets";
import effect from "@enfect/oxlint";
import * as Arr from "effect/Array";
import * as R from "effect/Record";

type Preset = typeof recommended;

/** A preset with its `warn` rules raised to `error`: `vp check` passes on warnings, so one gates nothing. */
const atError = (preset: Preset): Preset => ({
  ...preset,
  rules: R.map(preset.rules ?? {}, (setting) =>
    setting === "warn"
      ? "error"
      : Arr.isArray(setting) && setting[0] === "warn"
        ? ["error", ...setting.slice(1)]
        : setting,
  ),
});

// Auto tracking minus node_modules churn, with the lockfile back so a
// dependency upgrade still invalidates cached tasks.
const cacheInputs = [{ auto: true }, "!node_modules/**", "pnpm-lock.yaml"];

export default defineConfig({
  staged: {
    "*.{js,ts,css,json,md}": "vp check --fix",
  },
  fmt: {
    // Written by Changesets.
    ignorePatterns: ["**/dist/**", "**/coverage/**", "**/CHANGELOG.md"],
    overrides: [
      {
        files: ["**/*.md"],
        options: {
          proseWrap: "never",
        },
      },
    ],
  },
  lint: {
    ignorePatterns: ["**/dist/**", "**/coverage/**", "**/node_modules/**"],
    extends: [atError(recommended), atError(effect.configs.recommended)],
    plugins: ["eslint", "typescript", "unicorn", "oxc", "import", "promise", "vitest", "jsdoc"],
    categories: {
      correctness: "error",
      suspicious: "error",
      perf: "error",
    },
    rules: {
      "eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
        },
      ],
      "eslint/prefer-const": "error",
      // The `Buffer` global is typed `any` wherever a consumer loads
      // @cloudflare/workers-types next to @types/node, so every call on it is
      // unchecked there. Use Uint8Array / TextEncoder / DataView instead.
      "eslint/no-restricted-globals": [
        "error",
        {
          name: "Buffer",
          message:
            "The `Buffer` global is typed `any` wherever @cloudflare/workers-types is loaded. Use Uint8Array / TextEncoder / DataView.",
        },
      ],
      "vite-plus/prefer-vite-plus-imports": "error",
      // `@category` is used on every export.
      "jsdoc/check-tag-names": ["error", { definedTags: ["category"] }],
      // `_tag` is Effect's discriminant (tagged errors, `Result`, `Option`),
      // so a leading or trailing underscore is the library's naming, not a
      // private marker.
      "eslint/no-underscore-dangle": "off",
      // The setters copy a Schema class instance's fields into its own
      // constructor (`new Event({ ...event, summary })`), and the tests spread
      // instances into plain records on purpose: the dropped prototype is the
      // point, and `new` restores it in `src/`.
      "typescript/no-misused-spread": "off",
    },
    overrides: [
      // `tests/helpers/effect.ts` IS the test harness boundary
      // `effect-run-in-body` names as the place to run an Effect, and each
      // example script is an entrypoint whose last line runs its program.
      {
        files: ["tests/helpers/effect.ts", "examples/*.ts"],
        rules: {
          "effect/effect-run-in-body": "off",
        },
      },
      // `fold` runs over every character the encoders write: a plain loop
      // folds a long line many times faster than the array version.
      {
        files: ["src/ContentLine.ts"],
        rules: {
          "effect/imperative-loops": "off",
        },
      },
      // The property tests generate values with `effect/Arbitrary`, which is
      // still marked unstable; only the tests depend on it.
      {
        files: ["tests/laws.test.ts", "tests/helpers/effect.ts"],
        rules: {
          "effecttsgo/unstable-api-usage": "off",
        },
      },
      // Sign-in is a transform of the `HttpClient` of `effect/http`, and Digest
      // needs `effect/crypto`; both are still marked unstable.
      {
        files: ["src/DavAuth.ts", "tests/dav-auth.test.ts"],
        rules: {
          "effecttsgo/unstable-api-usage": "off",
        },
      },
      // A feed answers a route of `effect/http`, and its ETag needs
      // `effect/crypto`.
      {
        files: ["src/CalendarFeed.ts", "tests/calendar-feed.test.ts"],
        rules: {
          "effecttsgo/unstable-api-usage": "off",
        },
      },
      // Discovery reads URLs with `effect/http/Url`, and its tests send
      // requests to a stub of its `HttpClient`.
      {
        files: ["src/DavDiscovery.ts", "tests/dav-discovery.test.ts"],
        rules: {
          "effecttsgo/unstable-api-usage": "off",
        },
      },
      // The server answers a route of `effect/http`, and its tests connect the
      // clients to it with a stub of the `HttpClient`.
      {
        files: ["src/DavServer.ts", "tests/dav-server.test.ts"],
        rules: {
          "effecttsgo/unstable-api-usage": "off",
        },
      },
      // The integration tests send real requests.
      {
        files: ["tests/integration/*.ts"],
        rules: {
          "effecttsgo/unstable-api-usage": "off",
        },
      },
      // The tests of sync play the server with a stub `HttpClient`.
      {
        files: ["tests/dav-sync.test.ts"],
        rules: {
          "effecttsgo/unstable-api-usage": "off",
        },
      },
      // The CalDAV and CardDAV clients read URLs with `effect/http/Url`, and
      // their tests share a stub of the `HttpClient`.
      {
        files: ["src/davObjects.ts", "tests/helpers/dav.ts"],
        rules: {
          "effecttsgo/unstable-api-usage": "off",
        },
      },
      // The WebDAV client is built on `effect/http`, which is still marked
      // unstable. Its tests run it against a `node:http` server, because only a
      // real transport shows that WebDAV's methods and the redirects work.
      {
        files: [
          "src/DavLock.ts",
          "src/WebDav.ts",
          "tests/dav-lock.test.ts",
          "tests/web-dav.test.ts",
        ],
        rules: {
          "effect/use-http-client-service": "off",
          "effecttsgo/unstable-api-usage": "off",
        },
      },
    ],
    // `typeCheck` is off: the `check` task (Effect-patched native tsc) is the
    // type gate, and would only be run twice.
    options: {
      typeAware: true,
      typeCheck: false,
    },
    jsPlugins: [
      {
        name: "vite-plus",
        specifier: "vite-plus/oxlint-plugin",
      },
    ],
  },
  run: {
    tasks: {
      // The API reference the Pages workflow publishes. Examples are
      // rendered but not compiled (`tscExecutable: "true"` in docgen.json).
      docgen: { command: "docgen", cache: false },
      // Everything CI runs, in order. `vp run ci` locally is the same run.
      ci: {
        command:
          "vp check && vp run check && vp run test:coverage && vp run build && pnpm audit --audit-level high",
        cache: false,
      },
      // The `latest` CI leg: only what runs on Node, so the Node-independent
      // gates run once (create's docs/testing.md).
      "ci:node": {
        command: "vp run test:coverage && vp run build",
        cache: false,
      },
      // Run by the pre-commit hook; reads the coverage map.
      "fallow:audit": {
        command: "vp exec fallow audit --base origin/trunk --quiet",
        dependsOn: ["test:coverage"],
        cache: false,
      },
      "changeset:version": {
        command: "changeset version && vp fmt",
        cache: false,
      },
      // The release job's publish script (.github/workflows/release.yml): pnpm
      // publishes the package if its version is not on npm yet (`-r` is what
      // checks the registry, so a re-run or a publish-mode run with nothing new
      // is a no-op), under OIDC trusted publishing; then `changeset git-tag`
      // tags the version if it is not tagged yet and reports the tag to
      // `changesets/action` through `CHANGESETS_OUTPUT`, which pushes it and
      // creates the GitHub release. A failed publish stops before tagging.
      release: {
        command: [
          "vp pm publish -r --access public --no-git-checks -- --ignore-scripts",
          "changeset git-tag",
        ],
        dependsOn: ["build"],
        cache: false,
      },
      // What `release` would publish, without publishing or tagging.
      "release:dry-run": {
        command: "vp pm publish -r --access public --dry-run --no-git-checks -- --ignore-scripts",
        dependsOn: ["build"],
        cache: false,
      },
      // Effect-patched native tsc over `src`, then `src` + `tests` + `examples`.
      check: {
        command: "tsc -p tsconfig.json && tsc -p tsconfig.test.json",
        cache: { input: cacheInputs, output: [] },
      },
      build: {
        command: "vp pack",
        cache: { input: cacheInputs, output: ["dist/**"] },
      },
      "test:unit": {
        command: "vp test run",
        cache: { env: ["VITEST_MAX_WORKERS", "NODE_OPTIONS"], input: cacheInputs, output: [] },
      },
      // Starts the servers it needs; not part of `ci`.
      "test:integration": { command: "bash tests/integration/run.sh", cache: false },
      // Also writes coverage/coverage-final.json, which `fallow audit` reads.
      "test:coverage": {
        command: "vp test run --coverage",
        cache: {
          env: ["VITEST_MAX_WORKERS", "NODE_OPTIONS"],
          input: cacheInputs,
          output: ["coverage/**"],
        },
      },
    },
  },
  pack: {
    entry: {
      index: "src/index.ts",
      Calendar: "src/Calendar.ts",
      CalDav: "src/CalDav.ts",
      CalendarFeed: "src/CalendarFeed.ts",
      CardDav: "src/CardDav.ts",
      Conformance: "src/Conformance.ts",
      ContentLine: "src/ContentLine.ts",
      DavAuth: "src/DavAuth.ts",
      DavDiscovery: "src/DavDiscovery.ts",
      DavLock: "src/DavLock.ts",
      DavServer: "src/DavServer.ts",
      DavStorage: "src/DavStorage.ts",
      DavSync: "src/DavSync.ts",
      DavXml: "src/DavXml.ts",
      Event: "src/Event.ts",
      FreeBusy: "src/FreeBusy.ts",
      Itip: "src/Itip.ts",
      JCal: "src/JCal.ts",
      JCard: "src/JCard.ts",
      Recurrence: "src/Recurrence.ts",
      TimeZone: "src/TimeZone.ts",
      Todo: "src/Todo.ts",
      Value: "src/Value.ts",
      VCard: "src/VCard.ts",
      WebDav: "src/WebDav.ts",
    },
    format: "esm",
    platform: "neutral",
    target: "esnext",
    dts: true,
    outDir: "dist",
    clean: true,
    deps: {
      // tsdown <0.23 compatibility: resolve external dependency subpaths.
      // Remove to preserve subpath imports as written (the new default).
      // https://tsdown.dev/options/dependencies#deps-resolvedepsubpath
      resolveDepSubpath: true,
      neverBundle: [/^effect(\/|$)/],
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["**/node_modules/**", "tests/integration/sabre/**"],
    coverage: {
      provider: "istanbul",
      reporter: ["text-summary", "json-summary", "json"],
      reportsDirectory: "./coverage",
      include: ["src/**/*.ts", "examples/**/*.ts"],
      exclude: ["**/*.d.ts"],
      thresholds: {
        "src/**": {
          lines: 90,
          branches: 85,
          functions: 90,
          statements: 90,
        },
      },
    },
  },
});
