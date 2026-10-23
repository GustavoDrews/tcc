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
    description: string;
}

// Mudança de firmware proposta pela distribuidora, aguardando a decisão do cliente (version 0 = nenhuma).
export interface FirmwareProposal {
    version: bigint;
    proposedAt: bigint;
    // 0 = exige aprovação; > 0 = atualização de segurança aplicável por qualquer conta a partir deste instante.
    enforceableAt: bigint;
}

// Mudança de intervalo de envio proposta pela distribuidora, aguardando a decisão do cliente.
// Troca de cliente proposta pela distribuidora: vale em `effectiveAt` ou antes, se o cliente atual aceitar.
// `customer` zero = nenhuma troca pendente.
export interface CustomerChange {
    customer: `0x${string}`;
    proposedAt: bigint;
    effectiveAt: bigint;
}

export interface IntervalProposal {
    intervalSeconds: bigint;
    proposedAt: bigint;
    exists: boolean;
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
