import type { Bill, EnergyReading, Firmware, CustomerChange, FirmwareProposal, IntervalProposal, Meter } from "@tcc/types/src/index";
import { BaseError, ContractFunctionRevertedError, encodeAbiParameters, encodeErrorResult, encodeEventTopics, stringToHex, type Address, type Hash, type Hex, type TransactionReceipt } from "viem";
import { energyRegistryAbi } from "../blockchain/clients";
import type { MeterView } from "../blockchain/registry";

export const CUSTOMER: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
export const HASH = (n: number): Hash => `0x${n.toString(16).padStart(64, "0")}`;
const KEY = `0x${"11".repeat(32)}` as const;
const ZERO = `0x${"00".repeat(32)}` as const;

export function firmware(version: bigint, authorized = true, securityVersion = 1n): Firmware {
  return { version, firmwareHash: `0x${"ab".repeat(32)}`, securityVersion, registeredAt: 1n, authorized, description: `Notas da versão ${version}` };
}

export function reading(index: number, energyWh: bigint, timestamp = 1_700_000_000n + BigInt(index) * 86_400n): EnergyReading {
  return {
    timestamp,
    voltageMv: 220000n,
    currentMa: 1000n,
    activePowerMw: 220000n,
    energyWh,
    powerFactor: 950,
    sequence: BigInt(index + 1),
    tamperDetected: false,
    dataHash: `0x${(index + 1).toString(16).padStart(64, "0")}`
  };
}

export function meterView(options: {
  id: bigint;
  energies?: bigint[];
  customer?: Address | null;
  firmware?: Firmware | null;
  provisioned?: boolean;
  active?: boolean;
  tamper?: boolean;
  runningFirmwareVersion?: bigint;
  runningFirmwareHash?: Hex;
  runningFirmwareDivergent?: boolean;
  reportIntervalSeconds?: bigint;
  firmwareProposal?: Partial<FirmwareProposal>;
  intervalProposal?: Partial<IntervalProposal>;
  customerSinceReadingIndex?: bigint;
  customerChange?: Partial<CustomerChange>;
}): MeterView {
  const fw = options.firmware === undefined ? firmware(1n) : options.firmware;
  const meter: Meter = {
    id: options.id,
    deviceId: stringToHex(`DEV-${options.id}`, { size: 32 }),
    deviceIdentity: stringToHex(`identity-${options.id}`, { size: 32 }),
    publicKey: options.provisioned === false ? ZERO : KEY,
    active: options.active ?? true,
    registeredAt: 1n,
    firmwareVersion: fw?.version ?? 0n,
    tamperDetected: options.tamper ?? false,
    lastSequence: 0n,
    lastTimestamp: 0n,
    lastEnergyWh: 0n
  };
  return {
    meter,
    customer: options.customer === undefined ? CUSTOMER : options.customer,
    readings: (options.energies ?? []).map((energy, index) => reading(index, energy)),
    firmware: fw,
    runningFirmwareVersion: options.runningFirmwareVersion ?? 0n,
    runningFirmwareHash: options.runningFirmwareHash ?? ZERO,
    runningFirmwareDivergent: options.runningFirmwareDivergent ?? false,
    runningFirmware: options.runningFirmwareVersion ? firmware(options.runningFirmwareVersion) : null,
    reportIntervalSeconds: options.reportIntervalSeconds ?? 0n,
    firmwareProposal: { version: 0n, proposedAt: 0n, enforceableAt: 0n, ...options.firmwareProposal },
    intervalProposal: { intervalSeconds: 0n, proposedAt: 0n, exists: false, ...options.intervalProposal },
    customerSinceReadingIndex: options.customerSinceReadingIndex ?? 0n,
    customerChange: { customer: "0x0000000000000000000000000000000000000000", proposedAt: 0n, effectiveAt: 0n, ...options.customerChange }
  };
}

export function bill(id: bigint, meterId: bigint, start: bigint, end: bigint, paid = false, cancelled = false): Bill {
  return {
    id,
    meterId,
    customer: CUSTOMER,
    periodStart: 1n,
    periodEnd: 2n,
    startReadingIndex: start,
    endReadingIndex: end,
    consumptionWh: 100n,
    tariffWeiPerWh: 100n,
    amountWei: 10_000n,
    dueDate: 2_000_000_000n,
    paid,
    createdAt: 1n,
    paidAt: 0n,
    cancelled
  };
}

// Erro igual ao que o viem lança quando a simulação reverte com um custom error do contrato.
export function contractRevert(errorName: string): BaseError {
  const data = encodeErrorResult({ abi: energyRegistryAbi, errorName });
  return new BaseError("Simulação revertida", {
    cause: new ContractFunctionRevertedError({ abi: energyRegistryAbi, data, functionName: "createBill" })
  });
}

export function userRejection(): Error {
  return Object.assign(new Error("User rejected the request."), { code: 4001 });
}

export function receipt(logs: TransactionReceipt["logs"] = [], status: TransactionReceipt["status"] = "success"): TransactionReceipt {
  return { status, logs } as unknown as TransactionReceipt;
}

export function meterRegisteredLog(meterId: bigint): TransactionReceipt["logs"][number] {
  const topics = encodeEventTopics({
    abi: energyRegistryAbi,
    eventName: "MeterRegistered",
    args: { meterId, deviceId: stringToHex("DEV", { size: 32 }) }
  });
  const data = encodeAbiParameters([{ type: "bytes32" }], [stringToHex("identity", { size: 32 })]);
  return { topics, data } as unknown as TransactionReceipt["logs"][number];
}

export function billCreatedLog(billId: bigint, meterId: bigint): TransactionReceipt["logs"][number] {
  const topics = encodeEventTopics({ abi: energyRegistryAbi, eventName: "BillCreated", args: { billId, meterId, customer: CUSTOMER } });
  const data = encodeAbiParameters(
    [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
    [1n, 2n, 100n, 100n, 10_000n, 2_000_000_000n]
  );
  return { topics, data } as unknown as TransactionReceipt["logs"][number];
}
