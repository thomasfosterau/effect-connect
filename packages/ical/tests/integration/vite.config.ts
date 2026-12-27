import { defineConfig } from "vite-plus";

/** The tests that need a server: `vp run test:integration`. */
export default defineConfig({
  test: { include: ["tests/integration/**/*.test.ts"], testTimeout: 30_000 },
});
