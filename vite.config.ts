/**
 * Root workspace config: the repo-wide format, lint and staged passes, and the
 * root tasks (`ci`, `check`, coverage, fallow, release).
 */

import { defineConfig } from "vite-plus";
import { recommended } from "@effect/tsgo/oxlint-presets";
import effect from "@enfect/oxlint";
import * as Record from "effect/Record";

type Preset = typeof recommended;

/** A preset with every rule it enables raised to `error` (both use bare severities). */
const atError = (preset: Preset): Preset => ({
  ...preset,
  rules: Record.map(preset.rules ?? {}, () => "error" as const),
});

export default defineConfig({
  // Staged-file checks run by `vp staged` (pre-commit).
  staged: {
    "*.{js,ts,css,json,md}": "vp check --fix",
  },
  fmt: {
    // docgen output is generated; Changesets writes each CHANGELOG.md.
    ignorePatterns: ["packages/*/docs/**", "**/coverage/**", "**/CHANGELOG.md"],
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
    ignorePatterns: ["packages/*/docs/**", "**/coverage/**"],
    // No warn tier: a finding always fails `vp check`.
    extends: [atError(recommended), atError(effect.configs.recommended)],
    plugins: ["typescript", "unicorn", "oxc", "import", "promise", "vitest", "jsdoc"],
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
      // `_tag` is Effect's discriminant on every tagged union and error.
      "eslint/no-underscore-dangle": ["error", { allow: ["_tag"] }],
      "vite-plus/prefer-vite-plus-imports": "error",
      // `@effect/vitest`'s `it.effect` / `it.layer` are test blocks.
      "vitest/no-standalone-expect": [
        "error",
        { additionalTestBlockFunctions: ["it.effect", "it.live", "it.scoped", "it.layer"] },
      ],
    },
    overrides: [
      // Run by Node and Vite themselves, outside any Effect runtime.
      {
        files: ["scripts/bundle-budgets.ts", "scripts/pure-calls.ts"],
        rules: {
          "effect/avoid-direct-json": "off",
          "effect/avoid-native-fetch": "off",
          "effect/avoid-native-object-helpers": "off",
          "effect/avoid-node-imports": "off",
          "effect/avoid-process-env": "off",
          "effect/avoid-sync-fs": "off",
          "effect/avoid-try-catch": "off",
          "effect/avoid-untagged-errors": "off",
          "effect/casting-awareness": "off",
          "effect/imperative-loops": "off",
          "effect/no-length-comparison": "off",
          "effect/no-runtime-typeof": "off",
          "effect/no-unsafe-dictionary-type": "off",
          "effect/prefer-array-match": "off",
          "effect/prefer-effect-is": "off",
          "effect/prefer-option-over-null": "off",
          "effect/use-command-executor-service": "off",
          "effect/use-console-service": "off",
          "effect/use-filesystem-service": "off",
          "effect/use-path-service": "off",
        },
      },
      // `Mime.make`, `FreeBusy.make`, `WorkerSocket.make` and
      // `ClientCredentials.make` build a message, a query, a socket and a token
      // source, and the WebDAV test helper builds the client it provides. The rule
      // matches the `make` name alone.
      {
        files: [
          "packages/cloudflare/src/CloudflareTcpConnector.ts",
          "packages/core/src/JmapMail.ts",
          "packages/core/src/Preview.ts",
          "packages/core/src/Smtp.ts",
          "packages/ical/src/CalDav.ts",
          "packages/ical/src/DavServer.ts",
          "packages/ical/tests/helpers/dav.ts",
          "packages/microsoft-graph/src/MicrosoftGraph.ts",
        ],
        rules: { "effect/no-service-constructor-imports": "off" },
      },
      // The Release workflow's script runs no Effect: the `tag` job runs it
      // under plain Node before any install, so it uses Node built-ins only.
      {
        files: ["scripts/release.ts"],
        rules: {
          "effect/avoid-direct-json": "off",
          "effect/avoid-native-fetch": "off",
          "effect/avoid-native-object-helpers": "off",
          "effect/avoid-node-imports": "off",
          "effect/avoid-process-env": "off",
          "effect/avoid-sync-fs": "off",
          "effect/avoid-try-catch": "off",
          "effect/avoid-untagged-errors": "off",
          "effect/casting-awareness": "off",
          "effect/imperative-loops": "off",
          "effect/no-length-comparison": "off",
          "effect/prefer-array-match": "off",
          "effect/prefer-option-over-null": "off",
          "effect/use-command-executor-service": "off",
          "effect/use-console-service": "off",
          "effect/use-filesystem-service": "off",
          "effect/use-path-service": "off",
          "typescript/no-unsafe-type-assertion": "off",
        },
      },
      // `effect/http`, `effect/crypto` and `@effect/vitest` are marked unstable
      // upstream but are this library's contract: off only where they must be
      // imported.
      {
        files: [
          "packages/core/src/Delivery.ts",
          "packages/core/src/Jmap.ts",
          "packages/core/src/WebDavClient.ts",
          "packages/core/src/WebDavServer.ts",
          "packages/core/src/internal/davMethod.ts",
          "packages/core/src/Unsubscribe.ts",
          "packages/core/src/Http.ts",
          "packages/core/src/Preview.ts",
          "packages/core/src/Transport.ts",
          "packages/core/src/Smtp.ts",
          "packages/core/src/Imap.ts",
          "packages/core/src/TcpConnector.ts",
          "packages/node/src/NodeTcpConnector.ts",
          "packages/cloudflare/src/CloudflareTcpConnector.ts",
          "packages/cloudflare/src/internal/workerSocket.ts",
          "packages/resend/src/Resend.ts",
          "packages/resend/src/index.ts",
          "packages/resend/src/Webhook.ts",
          "packages/twilio/src/Twilio.ts",
          "packages/twilio/src/index.ts",
          "packages/webpush/src/Encryption.ts",
          "packages/webpush/src/Vapid.ts",
          "packages/webpush/src/WebPush.ts",
          "packages/webpush/src/index.ts",
          "packages/cloudflare-email/src/CloudflareEmail.ts",
          "packages/cloudflare-email/src/Events.ts",
          "packages/cloudflare-email/src/index.ts",
          "packages/microsoft-graph/src/ClientCredentials.ts",
          "packages/microsoft-graph/src/MicrosoftGraph.ts",
          "packages/microsoft-graph/src/index.ts",
          "packages/microsoft-graph/src/internal/exchange.ts",
          "packages/twilio/src/Webhook.ts",
          "packages/ical/src/CalendarFeed.ts",
          "packages/ical/src/DavAuth.ts",
          "packages/ical/src/DavDiscovery.ts",
          "packages/ical/src/DavLock.ts",
          "packages/ical/src/DavServer.ts",
          "packages/ical/src/WebDav.ts",
          "packages/ical/src/internal/davObjects.ts",
          "tests/dist-consumer/src/consumer.ts",
          "**/tests/**/*.ts",
        ],
        rules: {
          "effecttsgo/unstable-api-usage": "off",
        },
      },
      // RFC 9610 names an address book's rights `mayRead`, `mayWrite`, ….
      {
        files: ["packages/core/src/JmapContacts.ts"],
        rules: {
          "effect/require-is-prefix-for-boolean-schema-field": "off",
        },
      },
      // The workerd test Worker's handlers are an entry point, which these
      // rules exempt but cannot recognise.
      {
        files: ["tests/workerd/src/worker.ts", "tests/workerd/src/smtp.ts"],
        rules: {
          "effect/effect-run-in-body": "off",
          "effecttsgo/strict-effect-provide": "off",
        },
      },
      // `cloudflare:sockets` exists only in the Workers runtime: its ambient
      // declaration has no module to import, and docgen reads the file alone.
      {
        files: ["packages/cloudflare/src/CloudflareTcpConnector.ts"],
        rules: {
          "typescript/triple-slash-reference": "off",
        },
      },
      // A plain Node script beside workerd: the TCP server a Worker can't be.
      {
        files: ["tests/workerd/smtpServer.js"],
        rules: {
          "effect/avoid-direct-json": "off",
          "effect/avoid-node-imports": "off",
          "effect/avoid-sync-fs": "off",
          "effect/imperative-loops": "off",
          "effect/use-console-service": "off",
          "effect/use-filesystem-service": "off",
          "effect/use-http-client-service": "off",
        },
      },
      // The exact type-equality idiom needs the phantom `T` this rule reports.
      {
        files: [
          "packages/alchemy-cloudflare/tests/alchemy.test.ts",
          "tests/dist-consumer/src/consumer.ts",
        ],
        rules: {
          "typescript/no-unnecessary-type-parameters": "off",
        },
      },
      // `fromHtml` is a single-pass tokenizer over a string: a mutable cursor,
      // tag and list stacks and constant lookup tables are its clearest form.
      {
        files: ["packages/core/src/EmailText.ts"],
        rules: {
          "effect/imperative-loops": "off",
          "effect/avoid-native-object-helpers": "off",
          "effect/no-length-comparison": "off",
          "effect/prefer-array-match": "off",
          "effect/prefer-match-over-switch": "off",
        },
      },
      // The content-line codec (iCalendar, vCard) scans text a character at a
      // time with a cursor and a component stack, like `EmailText`.
      {
        files: ["packages/core/src/internal/contentLine.ts"],
        rules: {
          "effect/imperative-loops": "off",
          "effect/no-length-comparison": "off",
          "effect/prefer-array-match": "off",
        },
      },
      // The IMAP response decoder scans bytes and text with a cursor and a list
      // stack; the text and UID set codecs build runs in one pass.
      {
        files: [
          "packages/core/src/internal/imapResponse.ts",
          "packages/core/src/internal/imapSearch.ts",
          "packages/core/src/internal/imapText.ts",
        ],
        rules: {
          "effect/imperative-loops": "off",
        },
      },
      // Each `decode<Channel>Message(input: unknown)` is a boundary decoder:
      // its parameter is unparsed input by definition. So is a Cloudflare
      // queue message's body (`Events.decodeEvent`).
      {
        files: [
          "packages/cloudflare-email/src/Events.ts",
          "packages/core/src/Email.ts",
          "packages/core/src/Sms.ts",
          "packages/core/src/WhatsApp.ts",
          "packages/core/src/Push.ts",
          "packages/core/src/Chat.ts",
        ],
        rules: {
          "effect/no-unknown-parameters": "off",
        },
      },
      // `EnvBinding` / `EnvSecretBinding` describe a Worker `env` value as it
      // arrives (`| null | undefined`); the same module adapts them onto `Option`.
      {
        files: ["packages/core/src/Transport.ts"],
        rules: {
          "effect/prefer-option-over-null": "off",
        },
      },
      // Effect's `HttpMethod` names only RFC 9110's methods; WebDAV's are sent
      // through `fetch` as given, so this one helper widens the type.
      {
        files: ["packages/core/src/internal/davMethod.ts"],
        rules: {
          "effect/avoid-any": "off",
          "effect/casting-awareness": "off",
          "effect/no-chained-type-assertions": "off",
          "typescript/no-unsafe-type-assertion": "off",
        },
      },
      // A forged message stands in for one built without its checks, so the
      // tests can prove the boundary decode still refuses it.
      {
        files: ["packages/core/tests/support/messages.ts"],
        rules: {
          "effect/avoid-any": "off",
          "effect/casting-awareness": "off",
          "effect/no-chained-type-assertions": "off",
          "typescript/no-unsafe-type-assertion": "off",
        },
      },
      // The declaration assertions must spell the `T | undefined` the
      // emitted wire and Worker-binding types contain.
      {
        files: ["tests/dist-consumer/src/consumer.ts"],
        rules: {
          "effect/prefer-option-over-null": "off",
        },
      },
      // effect-ical's setters copy a Schema class instance's fields into its own
      // constructor (`new Event({ ...event, summary })`), and its tests spread
      // instances into plain records on purpose: the dropped prototype is the
      // point, and `new` restores it in `src/`.
      {
        files: [
          "packages/ical/src/Calendar.ts",
          "packages/ical/src/Event.ts",
          "packages/ical/src/Todo.ts",
          "packages/ical/tests/**/*.ts",
        ],
        rules: {
          "typescript/no-misused-spread": "off",
        },
      },
      // The test harness is where effect-ical's tests run an Effect, and each
      // example script is an entry point whose last line runs its program.
      {
        files: ["packages/ical/tests/helpers/effect.ts", "packages/ical/examples/*.ts"],
        rules: {
          "effect/effect-run-in-body": "off",
        },
      },
      // `fold` runs over every character the encoders write: a plain loop
      // folds a long line many times faster than the array version.
      {
        files: ["packages/ical/src/ContentLine.ts"],
        rules: {
          "effect/imperative-loops": "off",
        },
      },
      // Runs the WebDAV client against a `node:http` server, because only a real
      // transport shows that WebDAV's methods and the redirects work.
      {
        files: ["packages/ical/tests/web-dav.test.ts"],
        rules: {
          "effect/use-http-client-service": "off",
        },
      },
      // effect-connect-node is the Node adapter: it reads `node:net`, and its
      // test stands up a real SMTP server on loopback with it.
      {
        files: ["packages/node/**/*.ts"],
        rules: {
          "effect/avoid-node-imports": "off",
        },
      },
    ],
    // tsrs, patched by `effect-tsgo patch --tsrs`. `typeCheck` stays off: it
    // reports every Effect language-service warning as an error, which
    // `ignoreEffectWarningsInTscExitCode` can't relax and no override can
    // scope. `vp run check` is the type gate.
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
      // What CI runs, in order, stopping at the first failure. `pnpm audit`
      // needs the network.
      ci: {
        command:
          "vp check && vp run --concurrency-limit 2 check && vp run test:coverage && vp run --filter ./tests/workerd test:unit && vp run -r build && vp run bundle:budgets && pnpm audit --audit-level high",
        cache: false,
      },
      // The `latest` CI leg: only what runs on Node, so the Node-independent
      // gates run once (create's docs/testing.md).
      "ci:node": {
        command: "vp run -r test:unit && vp run -r build",
        cache: false,
      },
      // What each public entry costs an app, against bundle-budgets.json:
      // fails when one outgrows its budget or stops tree-shaking. `-- --write`
      // resets the budgets to today's sizes plus 10%.
      "bundle:budgets": {
        command: "node scripts/bundle-budgets.ts",
        dependsOn: [
          "@thomasfosterau/effect-connect#build",
          "@thomasfosterau/effect-connect-resend#build",
          "@thomasfosterau/effect-connect-twilio#build",
          "@thomasfosterau/effect-connect-webpush#build",
          "@thomasfosterau/effect-connect-cloudflare-email#build",
          "@thomasfosterau/effect-connect-microsoft-graph#build",
          "@thomasfosterau/effect-connect-react-email#build",
          "@thomasfosterau/effect-connect-mjml#build",
          "@thomasfosterau/effect-connect-l10n#build",
          "@thomasfosterau/effect-ical#build",
          "@thomasfosterau/effect-connect-node#build",
          "@thomasfosterau/effect-connect-cloudflare#build",
          "@thomasfosterau/effect-connect-alchemy-cloudflare#build",
        ],
        cache: false,
      },
      // Every package's type check, the emitted-declaration check and docgen.
      // Then the root configs (tsconfig.config.json), which no package covers.
      check: {
        command: "tsc -p tsconfig.config.json",
        dependsOn: [
          "@thomasfosterau/effect-connect#check",
          "@thomasfosterau/effect-connect-resend#check",
          "@thomasfosterau/effect-connect-twilio#check",
          "@thomasfosterau/effect-connect-webpush#check",
          "@thomasfosterau/effect-connect-cloudflare-email#check",
          "@thomasfosterau/effect-connect-microsoft-graph#check",
          "@thomasfosterau/effect-connect-react-email#check",
          "@thomasfosterau/effect-connect-mjml#check",
          "@thomasfosterau/effect-connect-l10n#check",
          "@thomasfosterau/effect-ical#check",
          "@thomasfosterau/effect-connect-node#check",
          "@thomasfosterau/effect-connect-cloudflare#check",
          "@thomasfosterau/effect-connect-alchemy-cloudflare#check",
          "@effect-connect/dist-consumer#check",
          "@thomasfosterau/effect-connect#docgen",
          "@thomasfosterau/effect-connect-resend#docgen",
          "@thomasfosterau/effect-connect-twilio#docgen",
          "@thomasfosterau/effect-connect-webpush#docgen",
          "@thomasfosterau/effect-connect-cloudflare-email#docgen",
          "@thomasfosterau/effect-connect-microsoft-graph#docgen",
          "@thomasfosterau/effect-connect-react-email#docgen",
          "@thomasfosterau/effect-connect-mjml#docgen",
          "@thomasfosterau/effect-connect-l10n#docgen",
          "@thomasfosterau/effect-ical#docgen",
          "@thomasfosterau/effect-connect-node#docgen",
          "@thomasfosterau/effect-connect-cloudflare#docgen",
          "@thomasfosterau/effect-connect-alchemy-cloudflare#docgen",
        ],
        cache: false,
      },
      // One Istanbul map for every package, which `fallow audit` reads.
      "test:coverage": {
        command: "vp test run --coverage",
        cache: false,
      },
      fallow: {
        command: "vp exec fallow --summary",
        cache: false,
      },
      // Run by the pre-commit hook.
      "fallow:audit": {
        command: "vp exec fallow audit --base origin/trunk --quiet",
        dependsOn: ["test:coverage"],
        cache: false,
      },
      // alchemy.run.ts, the repository's GitHub settings. Owner-run: it needs
      // an admin GitHub token and the state store's Cloudflare credentials.
      "github:plan": { command: "alchemy plan alchemy.run.ts --stage github", cache: false },
      "github:deploy": { command: "alchemy deploy alchemy.run.ts --stage github", cache: false },
      // Run by .github/workflows/release.yml.
      "changeset:version": {
        command: "changeset version && vp fmt && pnpm install --lockfile-only",
        cache: false,
      },
      // The Release workflow's `build` job: packs each public package whose
      // version isn't on npm into `release/` (pnpm rewrites `catalog:` and
      // `workspace:` specifiers) beside its CycloneDX SBOM, with
      // `release/manifest.json` listing them in dependency order. It publishes
      // nothing, so it is also the dry run.
      "release:pack": {
        command: "vpx scripts/release.ts pack",
        dependsOn: [
          "@thomasfosterau/effect-connect#build",
          "@thomasfosterau/effect-connect-resend#build",
          "@thomasfosterau/effect-connect-twilio#build",
          "@thomasfosterau/effect-connect-webpush#build",
          "@thomasfosterau/effect-connect-cloudflare-email#build",
          "@thomasfosterau/effect-connect-microsoft-graph#build",
          "@thomasfosterau/effect-connect-react-email#build",
          "@thomasfosterau/effect-connect-mjml#build",
          "@thomasfosterau/effect-connect-l10n#build",
          "@thomasfosterau/effect-ical#build",
          "@thomasfosterau/effect-connect-node#build",
          "@thomasfosterau/effect-connect-cloudflare#build",
          "@thomasfosterau/effect-connect-alchemy-cloudflare#build",
        ],
        cache: false,
      },
    },
  },
  test: {
    // Each package's vite.config.ts is a vitest project.
    projects: ["packages/*/vite.config.ts"],
    coverage: {
      provider: "istanbul",
      reporter: ["text-summary", "json-summary", "json"],
      reportsDirectory: "./coverage",
      include: ["packages/*/src/**/*.ts"],
      exclude: ["**/*.d.ts"],
      // Floors just under each package's figures; raise them as coverage
      // grows, never lower one to pass.
      thresholds: {
        "packages/core/src/**": { lines: 97, statements: 96, functions: 93, branches: 91 },
        "packages/resend/src/**": { lines: 98, statements: 98, functions: 95, branches: 99 },
        "packages/twilio/src/**": { lines: 99, statements: 99, functions: 99, branches: 99 },
        "packages/webpush/src/**": { lines: 95, statements: 95, functions: 92, branches: 95 },
        "packages/cloudflare-email/src/**": {
          lines: 99,
          statements: 99,
          functions: 99,
          branches: 95,
        },
        "packages/microsoft-graph/src/**": {
          lines: 100,
          statements: 100,
          functions: 100,
          branches: 100,
        },
        "packages/mjml/src/**": { lines: 95, statements: 95, functions: 90, branches: 95 },
        "packages/l10n/src/**": { lines: 100, statements: 100, functions: 100, branches: 100 },
        "packages/ical/src/**": { lines: 98, statements: 98, functions: 97, branches: 95 },
        "packages/node/src/**": { lines: 100, statements: 100, functions: 100, branches: 100 },
        "packages/cloudflare/src/**": { lines: 98, statements: 96, functions: 95, branches: 100 },
        "packages/react-email/src/**": { lines: 93, statements: 94, functions: 88, branches: 94 },
        "packages/alchemy-cloudflare/src/**": { lines: 99, statements: 99, functions: 99 },
      },
    },
  },
});
