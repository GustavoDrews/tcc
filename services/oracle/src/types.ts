import type { Address, Hash, Hex } from "viem";

/** Corpo JSON de `POST /readings` como enviado pelo ESP32 (inteiros grandes em texto decimal). */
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

/** Leitura após `validateReadingPayload`: inteiros on-chain como `bigint` e `deviceId` também em `bytes32`. */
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

/** Pedido de `POST /enrollment` validado (chave Ed25519, token de uso único, prova e CSR P-256). */
export interface ValidatedEnrollment {
    meterId: bigint;
    deviceId: string;
    deviceIdBytes32: Hex;
    publicKey: Hex;
    enrollmentToken: string;
    proof: string;
    tlsCsr: string;
}

/** Configuração do processo, lida de variáveis de ambiente por `loadConfig`. */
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

/** Resposta de sucesso de `POST /readings` (201 `recorded`, 200 `already-recorded`). */
export interface ReadingResponse {
    success: true;
    status: "recorded" | "already-recorded";
    transactionHash: Hash | null;
    deviceId: string;
    sequence: string;
}

/** Resposta de `POST /device-config`: firmware alvo e período de envio vigentes on-chain. */
export interface DeviceConfigResponse {
    success: true;
    meterId: string;
    // Versão atribuída on-chain pela distribuidora; sha256 é o firmwareHash registrado, sem o prefixo 0x.
    targetFirmware: { version: number; sha256: string; securityVersion: number } | null;
    // 0 = manter o período de envio compilado no firmware.
    reportIntervalSeconds: number;
    // Latch on-chain; false depois de uma violação = a distribuidora regularizou e o dispositivo pode limpar o seu.
    tamperDetected: boolean;
}

/** Corpo de qualquer resposta de erro; o ESP32 decide pelo código HTTP, não pelo texto. */
export interface ErrorResponse {
    success: false;
    error: string;
}
