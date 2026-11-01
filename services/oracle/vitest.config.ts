import { configDefaults, defineConfig } from "vitest/config";

// `npm test` nunca carrega a suíte do Anvil, então ela não aparece como pulada em silêncio.
// `npm run test:integracao` carrega só ela e falha se o Anvil não responder.
const integracao = process.env.ORACLE_INTEGRACAO === "1";

export default defineConfig({
    test: {
        include: integracao ? ["test/integracao.test.ts"] : ["test/**/*.test.ts"],
        exclude: integracao ? configDefaults.exclude : [...configDefaults.exclude, "test/integracao.test.ts"],
        testTimeout: integracao ? 60_000 : 5_000,
        hookTimeout: integracao ? 120_000 : 10_000,
    },
});
