import { configDefaults, defineConfig } from "vitest/config";

// Unit tests (`npm test`) never load the Anvil suite, so it cannot show up as silently skipped.
// `npm run test:integration` loads only that suite and fails if Anvil is unreachable.
const integration = process.env.ORACLE_INTEGRATION === "1";

export default defineConfig({
    test: {
        include: integration ? ["test/integration.test.ts"] : ["test/**/*.test.ts"],
        exclude: integration ? configDefaults.exclude : [...configDefaults.exclude, "test/integration.test.ts"],
        testTimeout: integration ? 60_000 : 5_000,
        hookTimeout: integration ? 120_000 : 10_000,
    },
});
