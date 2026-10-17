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
    lastEnergyWh: bigint;
}

export interface Firmware {
    version: bigint;
    firmwareHash: `0x${string}`;
    securityVersion: bigint;
    registeredAt: bigint;
    authorized: boolean;
}

export interface Bill {
    id: bigint;
    meterId: bigint;
    customer: `0x${string}`;
    periodStart: bigint;
    periodEnd: bigint;
    startReadingIndex: bigint;
    endReadingIndex: bigint;
    consumptionWh: bigint;
    tariffWeiPerWh: bigint;
    amountWei: bigint;
    dueDate: bigint;
    paid: boolean;
    createdAt: bigint;
    paidAt: bigint;
}
