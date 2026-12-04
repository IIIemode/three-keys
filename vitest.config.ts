import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: {
    "@three-keys/domain": fileURLToPath(new URL("./packages/domain/src/index.ts", import.meta.url)),
    "@three-keys/application": fileURLToPath(new URL("./packages/application/src/index.ts", import.meta.url)),
    "@three-keys/infrastructure": fileURLToPath(new URL("./packages/infrastructure/src/index.ts", import.meta.url)),
  } },
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts", "scripts/**/*.test.ts"],
    pool: "forks",
    // The default 5 s fails CPU-bound tests (proof of work, fake-timer polling) when the 4-core dev machine also records video.
    testTimeout: 30_000,
  },
});
