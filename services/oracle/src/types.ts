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

export interface ErrorResponse {
    success: false;
    error: string;
}
