export interface EnergyReading {
    timestamp: bigint;
    voltageMv: bigint;
    currentMa: bigint;
    activePowerMw: bigint;
    energyWh: bigint;
    powerFactor: number;
    sequence: bigint;
    tamperDetected: boolean;
    dataHash: `0x${string}`;
}

export interface Meter {
    id: bigint;
    deviceId: `0x${string}`;
    deviceIdentity: `0x${string}`;
    publicKey: `0x${string}`;
    active: boolean;
    registeredAt: bigint;
    firmwareVersion: bigint;
    tamperDetected: boolean;
    lastSequence: bigint;
    lastTimestamp: bigint;
}

export interface Firmware {
    version: bigint;
    firmwareHash: `0x${string}`;
    securityVersion: bigint;
    registeredAt: bigint;
    authorized: boolean;
}
