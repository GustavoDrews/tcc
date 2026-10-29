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
    // Informativa (major * 10000 + minor * 100 + patch); não condiciona leituras.
    firmwareVersion: bigint;
    tamperDetected: boolean;
    lastSequence: bigint;
    lastTimestamp: bigint;
    lastEnergyWh: bigint;
}

// Troca de cliente proposta pela distribuidora: vale em `effectiveAt` ou antes, se o cliente atual aceitar.
// `customer` zero = nenhuma troca pendente.
export interface CustomerChange {
    customer: `0x${string}`;
    proposedAt: bigint;
    effectiveAt: bigint;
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
    cancelled: boolean;
}
