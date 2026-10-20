import type { Address, Hash, Hex } from "viem";

export interface ReadingRequest {
    meterId: string;
    deviceId: string;
    sequence: string;
    timestamp: string;
    voltageMv: string;
    currentMa: string;
    activePowerMw: string;
    energyWh: string;
    powerFactor: number;
    tamperDetected: boolean;
    signature: string;
}

export interface ValidatedReading {
    meterId: bigint;
    deviceId: string;
    deviceIdBytes32: Hex;
    sequence: bigint;
    timestamp: bigint;
    voltageMv: bigint;
    currentMa: bigint;
    activePowerMw: bigint;
    energyWh: bigint;
    powerFactor: number;
    tamperDetected: boolean;
    signature: string;
}

export interface ValidatedEnrollment {
    meterId: bigint;
    deviceId: string;
    deviceIdBytes32: Hex;
    publicKey: Hex;
    enrollmentToken: string;
    proof: string;
    tlsCsr: string;
}

export interface OracleConfig {
    rpcUrl: string;
    privateKey: Hex;
    registryAddress: Address;
    port: number;
    enrollmentPort: number;
    bindHost: string;
    tlsCertPath: string;
    tlsKeyPath: string;
    tlsClientCaPath: string;
    enrollmentCsrDirectory: string;
    enrollmentTokenPath: string;
    enrollmentTokenTtlSeconds: number;
    transactionTimeoutMs: number;
}

export interface ReadingResponse {
    success: true;
    status: "recorded" | "already-recorded";
    transactionHash: Hash | null;
    deviceId: string;
    sequence: string;
}

export interface DeviceConfigResponse {
    success: true;
    meterId: string;
    // Version the distributor assigned on-chain; sha256 is the registered firmwareHash without the 0x prefix.
    targetFirmware: { version: number; sha256: string; securityVersion: number } | null;
    // 0 = keep the report period compiled into the firmware.
    reportIntervalSeconds: number;
}

export interface ErrorResponse {
    success: false;
    error: string;
}
