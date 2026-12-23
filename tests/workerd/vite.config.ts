/** Bundles each Worker under test into one module, resolved the way a Workers bundler resolves it. */
import { defineConfig } from "vite-plus";

/** One module per Worker: `output.codeSplitting` off takes a single entry. */
const worker = (name: string) => ({
  entry: [`src/${name}.ts`],
  platform: "neutral" as const,
  format: "esm" as const,
  outDir: ".build",
  // run.sh empties it; one pack must not remove the other's.
  clean: false,
  logLevel: "warn" as const,
  // workerd resolves no node_modules: everything is inlined but its own modules.
  deps: { alwaysBundle: [/^(?!cloudflare:)/], neverBundle: [/^cloudflare:/] },
  inputOptions: {
    resolve: {
      conditionNames: ["workerd", "worker", "browser", "import", "default"],
      mainFields: ["module", "main"],
    },
  },
  outputOptions: { codeSplitting: false },
});

export default defineConfig({ pack: [worker("worker"), worker("smtp")] });
