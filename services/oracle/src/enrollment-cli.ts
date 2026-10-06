import "dotenv/config";
import {
    assertOracleAuthorized,
    assertRegistryAvailable,
    createBlockchain,
    getDeviceIdentity,
    loadConfig,
} from "./blockchain.js";
import { EnrollmentTokenStore } from "./enrollment-tokens.js";

async function main(): Promise<void> {
    const argumentsList = process.argv.slice(2);
    const meterFlagIndex = argumentsList.indexOf("--meter-id");
    const meterIdText = meterFlagIndex >= 0 ? argumentsList[meterFlagIndex + 1] : undefined;
    if (!meterIdText || !/^\d+$/.test(meterIdText) || BigInt(meterIdText) === 0n) {
        throw new Error("Usage: npm run enrollment:create -- --meter-id <positive integer>");
    }

    const meterId = BigInt(meterIdText);
    const config = loadConfig();
    const blockchain = createBlockchain(config);
    await assertRegistryAvailable(blockchain);
    await assertOracleAuthorized(blockchain);

    const identity = await getDeviceIdentity(blockchain, meterId);
    if (!identity.active) throw new Error(`Meter ${meterId} is inactive`);
    if (identity.publicKey !== `0x${"00".repeat(32)}`) {
        throw new Error(`Meter ${meterId} is already provisioned`);
    }

    const token = new EnrollmentTokenStore(config.enrollmentTokenPath)
        .create(meterId, config.enrollmentTokenTtlSeconds);
    const expiresAt = new Date(Date.now() + config.enrollmentTokenTtlSeconds * 1000).toISOString();
    console.log(`Enrollment token: ${token}`);
    console.log(`Meter: ${meterId}`);
    console.log(`Expires at: ${expiresAt}`);
}

main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Enrollment] ${message}`);
    process.exitCode = 1;
});