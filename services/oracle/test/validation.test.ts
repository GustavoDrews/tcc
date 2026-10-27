import { describe, expect, it } from "vitest";
import {
    validateDeviceConfigPayload,
    validateEnrollmentPayload,
    validateReadingPayload,
    ValidationError,
} from "../src/validation.js";

const validPayload = {
    meterId: 1,
    deviceId: "ESP-001",
    sequence: 15,
    timestamp: 1791234567,
    voltageMv: 220000,
    currentMa: 1250,
    activePowerMw: 270000,
    energyWh: 12543,
    powerFactor: 981,
    tamperDetected: false,
    signature: `0x${"00".repeat(64)}`,
};

describe("validateReadingPayload", () => {
    it("accepts valid safe JSON numbers and converts integers to bigint", () => {
        const reading = validateReadingPayload(validPayload);

        expect(reading.meterId).toBe(1n);
        expect(reading.sequence).toBe(15n);
        expect(reading.deviceIdBytes32).toBe(
            "0x4553502d30303100000000000000000000000000000000000000000000000000",
        );
    });

    it("accepts decimal strings for uint256 values", () => {
        const reading = validateReadingPayload({
            ...validPayload,
            meterId: "1",
            sequence: "9007199254740993",
        });

        expect(reading.sequence).toBe(9007199254740993n);
    });

    it("rejects unsafe JSON numbers", () => {
        expect(() =>
            validateReadingPayload({ ...validPayload, sequence: Number.MAX_SAFE_INTEGER + 1 }),
        ).toThrow("safe integer");
    });

    it("rejects invalid power factor and tamper types", () => {
        expect(() => validateReadingPayload({ ...validPayload, powerFactor: 1001 })).toThrow(
            "powerFactor",
        );
        expect(() => validateReadingPayload({ ...validPayload, tamperDetected: "false" })).toThrow(
            "tamperDetected",
        );
    });

    it("rejects missing and negative values", () => {
        const { sequence: _sequence, ...missingSequence } = validPayload;
        expect(() => validateReadingPayload(missingSequence)).toThrow("sequence");
        expect(() => validateReadingPayload({ ...validPayload, energyWh: -1 })).toThrow(
            "energyWh",
        );
    });

    it("rejects device IDs that do not fit bytes32", () => {
        expect(() =>
            validateReadingPayload({ ...validPayload, deviceId: "a".repeat(33) }),
        ).toThrow(ValidationError);
    });
});

describe("validateDeviceConfigPayload", () => {
    it("accepts a positive running firmware version", () => {
        const notInformed = `0x${"00".repeat(32)}`;
        expect(validateDeviceConfigPayload({ runningFirmwareVersion: 10100 })).toEqual({ runningFirmwareVersion: 10100n, runningFirmwareSha256: notInformed });
        expect(validateDeviceConfigPayload({ runningFirmwareVersion: "10100" })).toEqual({ runningFirmwareVersion: 10100n, runningFirmwareSha256: notInformed });
    });

    it("normalizes the measured image SHA-256 and rejects malformed values", () => {
        expect(validateDeviceConfigPayload({ runningFirmwareVersion: 1, runningFirmwareSha256: "AB".repeat(32) }).runningFirmwareSha256).toBe(`0x${"ab".repeat(32)}`);
        for (const sha256 of ["", "ab".repeat(31), "ab".repeat(33), `0x${"ab".repeat(32)}`, "zz".repeat(32), 42, null]) {
            expect(() => validateDeviceConfigPayload({ runningFirmwareVersion: 1, runningFirmwareSha256: sha256 })).toThrow(ValidationError);
        }
    });

    it("rejects a missing, zero, negative or non-integer version", () => {
        for (const payload of [{}, { runningFirmwareVersion: 0 }, { runningFirmwareVersion: -1 }, { runningFirmwareVersion: 1.5 }, { runningFirmwareVersion: "v1" }, [], null]) {
            expect(() => validateDeviceConfigPayload(payload)).toThrow(ValidationError);
        }
    });
});

// Mesma lista usada em apps/distributor/src/meters/meters.test.ts: Oracle e Distributor aplicam o mesmo formato.
const validDeviceIds = ["ESP32-001", "a.b_c-1", "A".repeat(32)];
const invalidDeviceIds = ["", "A".repeat(33), "ESP 001", "medidor-ç", "-ESP", ".ESP", "_ESP"];

const enrollmentPayload = {
    meterId: 1,
    publicKey: `0x${"11".repeat(32)}`,
    enrollmentToken: "ab".repeat(32),
    proof: `0x${"00".repeat(64)}`,
    tlsCsr: "-----BEGIN CERTIFICATE REQUEST-----\npublic csr bytes\n-----END CERTIFICATE REQUEST-----",
};

describe("deviceId format (B6)", () => {
    it.each(validDeviceIds)("accepts %s in readings and enrollment", (deviceId) => {
        expect(validateReadingPayload({ ...validPayload, deviceId }).deviceId).toBe(deviceId);
        expect(validateEnrollmentPayload({ ...enrollmentPayload, deviceId }).deviceId).toBe(deviceId);
    });

    it.each(invalidDeviceIds)("rejects %j in readings and enrollment", (deviceId) => {
        expect(() => validateReadingPayload({ ...validPayload, deviceId })).toThrow(ValidationError);
        expect(() => validateEnrollmentPayload({ ...enrollmentPayload, deviceId })).toThrow(ValidationError);
    });
});
