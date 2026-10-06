import { describe, expect, it } from "vitest";
import { canonicalDigest, canonicalReading } from "../src/canonical.js";

function reading(tamperDetected: boolean) {
    return {
        meterId: 1n,
        deviceId: "ESP32-001",
        sequence: 1n,
        timestamp: 1791234567n,
        voltageMv: 220000n,
        currentMa: 1000n,
        activePowerMw: 220000000n,
        energyWh: 1n,
        powerFactor: 1000,
        tamperDetected,
    };
}

describe("tamper canonical integrity", () => {
    it("changes canonical serialization and SHA-256 when tamper changes", () => {
        const normal = reading(false);
        const detected = reading(true);

        expect(canonicalReading(normal)).not.toBe(canonicalReading(detected));
        expect(canonicalDigest(normal)).not.toEqual(canonicalDigest(detected));
    });
});
