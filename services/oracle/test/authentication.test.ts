import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyDeviceSignature } from "../src/authentication.js";
import { canonicalDigest } from "../src/canonical.js";
import type { DeviceRegistration, ValidatedReading } from "../src/types.js";

const keys = generateKeyPairSync("ed25519");
const publicKeyDer = keys.publicKey.export({ format: "der", type: "spki" });
const publicKey = `0x${publicKeyDer.subarray(-32).toString("hex")}`;

function reading(): ValidatedReading {
    const value = {
        meterId: 1n,
        deviceId: "ESP32-001",
        deviceIdBytes32: "0x45535033322d3030310000000000000000000000000000000000000000000000" as `0x${string}`,
        sequence: 1n,
        timestamp: 1791234567n,
        voltageMv: 220000n,
        currentMa: 1000n,
        activePowerMw: 220000000n,
        energyWh: 1n,
        powerFactor: 1000,
        tamperDetected: false,
    };
    return {
        ...value,
        signature: `0x${sign(null, canonicalDigest(value), keys.privateKey).toString("hex")}`,
    };
}

describe("device authentication", () => {
    it("accepts a valid Ed25519 signature", () => {
        const registration: DeviceRegistration = { meterId: 1n, publicKey };
        expect(() => verifyDeviceSignature(reading(), registration)).not.toThrow();
    });

    it("rejects a changed signed field", () => {
        const changed = { ...reading(), currentMa: 1001n };
        const registration: DeviceRegistration = { meterId: 1n, publicKey };
        expect(() => verifyDeviceSignature(changed, registration)).toThrow("invalid device signature");
    });

    it("rejects tamper changes without a new signature", () => {
        const changed = { ...reading(), tamperDetected: true };
        const registration: DeviceRegistration = { meterId: 1n, publicKey };

        expect(() => verifyDeviceSignature(changed, registration)).toThrow("invalid device signature");
    });

    it("rejects a detected tamper payload changed back to normal", () => {
        const detected = reading();
        detected.tamperDetected = true;
        detected.signature = `0x${sign(null, canonicalDigest(detected), keys.privateKey).toString("hex")}`;
        const changed = { ...detected, tamperDetected: false };
        const registration: DeviceRegistration = { meterId: 1n, publicKey };

        expect(() => verifyDeviceSignature(changed, registration)).toThrow("invalid device signature");
    });

    it("produces different signatures for normal and detected tamper states", () => {
        const normal = reading();
        const detected = { ...normal, tamperDetected: true };

        const normalSignature = sign(null, canonicalDigest(normal), keys.privateKey);
        const detectedSignature = sign(null, canonicalDigest(detected), keys.privateKey);

        expect(normalSignature).not.toEqual(detectedSignature);
    });
});
