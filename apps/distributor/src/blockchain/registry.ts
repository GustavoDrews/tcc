import type { Bill, CustomerChange, EnergyReading, Firmware, FirmwareProposal, IntervalProposal, Meter } from "@tcc/types/src/index";
import {
  energyRegistryAbi,
  createRegistryPublicClient
} from "./clients";
import type { BlockchainConfig } from "./config";
import type { Address, Hash, Hex, TransactionReceipt } from "viem";
import type { InjectedProvider } from "../types/window";
import { createWalletClient, custom, parseEventLogs } from "viem";
import { anvil } from "viem/chains";
import { TransactionOutcomeUnknownError, TransactionRevertedError } from "./errors";

type PublicClient = ReturnType<typeof createRegistryPublicClient>;

export interface MeterView {
  meter: Meter;
  customer: Address | null;
  readings: EnergyReading[];
  firmware: Firmware | null;
  // Versão que o dispositivo declarou estar executando (0 = ainda não informou).
  runningFirmwareVersion: bigint;
  // SHA-256 da imagem informado pelo medidor (zero = não informado) e a decisão do contrato sobre divergência.
  runningFirmwareHash: Hex;
  runningFirmwareDivergent: boolean;
  // Registro on-chain da versão em execução (código publicado), para comparação.
  runningFirmware: Firmware | null;
  // Período de envio vigente (0 = padrão do firmware).
  reportIntervalSeconds: bigint;
  // Mudanças propostas aguardando a decisão do cliente.
  firmwareProposal: FirmwareProposal;
  intervalProposal: IntervalProposal;
  // Leitura de entrada do cliente atual: cobranças dele só começam neste índice ou depois.
  customerSinceReadingIndex: bigint;
  // Troca de cliente em aviso (customer zero = nenhuma).
  customerChange: CustomerChange;
}

export interface RegistrySnapshot {
  owner: Address;
  tariffWeiPerWh: bigint;
  meters: MeterView[];
  bills: Bill[];
  firmwareCatalog: FirmwareCatalog;
  // Horário do último bloco: prazos on-chain (aviso de segurança) seguem o relógio da chain, não o do navegador.
  chainTimestamp: bigint;
}

export type RegistryWrite =
  | { functionName: "registerMeter"; args: readonly [Hex, Hex] }
  | { functionName: "activateMeter" | "deactivateMeter"; args: readonly [bigint] }
  | { functionName: "setMeterCustomer" | "proposeMeterCustomer"; args: readonly [bigint, Address] }
  | { functionName: "applyMeterCustomerChange" | "cancelMeterCustomerChange"; args: readonly [bigint] }
  | { functionName: "setMeterFirmware"; args: readonly [bigint, bigint] }
  | { functionName: "setMeterReportInterval" | "proposeMeterFirmware" | "proposeMeterReportInterval"; args: readonly [bigint, bigint] }
  | { functionName: "registerFirmware"; args: readonly [bigint, Hex, bigint, string] }
  | { functionName: "authorizeFirmware" | "revokeFirmware"; args: readonly [bigint] }
  | { functionName: "enforceMeterFirmware" | "cancelMeterProposals"; args: readonly [bigint] }
  | { functionName: "setTariff"; args: readonly [bigint] }
  | { functionName: "cancelBill" | "clearTamper"; args: readonly [bigint, string] }
  | {
      functionName: "createBill";
      args: readonly [bigint, bigint, bigint, bigint];
    };

/**
 * Confere, antes de abrir o painel, que o RPC configurado está na rede esperada, que há contrato no endereço
 * configurado e devolve o `owner()` atual. Quem autoriza de fato as escritas continua sendo o contrato (`onlyOwner`).
 */
export async function verifyAdminAccess(publicClient: PublicClient, config: BlockchainConfig): Promise<Address> {
  const chainId = await publicClient.getChainId();
  if (chainId !== config.chainId) {
    throw new Error(`Serviço conectado à rede #${chainId}; esperada a rede #${config.chainId}.`);
  }
  const bytecode = await publicClient.getBytecode({ address: config.registryAddress });
  if (!bytecode) {
    throw new Error("Registro não encontrado no endereço configurado. Verifique a configuração do sistema.");
  }
  return (await publicClient.readContract({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    functionName: "owner"
  })) as Address;
}

/** Lê o estado administrativo do contrato (owner, tarifa, medidores com propostas, cobranças, catálogo de firmware e horário do último bloco) para o painel. */
export async function loadRegistrySnapshot(
  publicClient: PublicClient,
  config: BlockchainConfig
): Promise<RegistrySnapshot> {
  const [ownerValue, nextMeterIdValue, tariffValue] = await Promise.all([
    publicClient.readContract({
      address: config.registryAddress,
      abi: energyRegistryAbi,
      functionName: "owner"
    }),
    publicClient.readContract({
      address: config.registryAddress,
      abi: energyRegistryAbi,
      functionName: "nextMeterId"
    }),
    publicClient.readContract({
      address: config.registryAddress,
      abi: energyRegistryAbi,
      functionName: "tariffWeiPerWh"
    })
  ]);
  const owner = ownerValue as Address;
  const nextMeterId = nextMeterIdValue as bigint;
  const tariffWeiPerWh = tariffValue as bigint;
  if (nextMeterId > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Há medidores demais para listar com segurança nesta interface local.");
  }

  const meterIds = Array.from({ length: Number(nextMeterId - 1n) }, (_, index) => BigInt(index + 1));
  const meters = await Promise.all(
    meterIds.map(async (meterId): Promise<MeterView> => {
      const [meterValue, customerValue, readingCount, runningValue, intervalValue, firmwareProposal, intervalProposal, customerSince, customerChange, runningHash, runningDivergent] = await Promise.all([
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "getMeter",
          args: [meterId]
        }),
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "customerForMeter",
          args: [meterId]
        }),
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "getReadingCount",
          args: [meterId]
        }),
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "runningFirmwareVersion",
          args: [meterId]
        }),
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "reportIntervalSeconds",
          args: [meterId]
        }),
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "getFirmwareProposal",
          args: [meterId]
        }),
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "getIntervalProposal",
          args: [meterId]
        }),
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "customerSinceReadingIndex",
          args: [meterId]
        }),
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "getCustomerChange",
          args: [meterId]
        }),
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "runningFirmwareHash",
          args: [meterId]
        }),
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "isRunningFirmwareDivergent",
          args: [meterId]
        })
      ]);
      const meter = meterValue as Meter;
      const customerAddress = customerValue as Address;
      const count = readingCount as bigint;
      if (count > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error(`O histórico do medidor ${meterId} é grande demais para esta interface local.`);
      }

      const readings = await Promise.all(
        Array.from({ length: Number(count) }, (_, index) =>
          publicClient.readContract({
            address: config.registryAddress,
            abi: energyRegistryAbi,
            functionName: "getReading",
            args: [meterId, BigInt(index)]
          }).then((reading) => reading as EnergyReading)
        )
      );

      let firmware: Firmware | null = null;
      if (meter.firmwareVersion > 0n) {
        const firmwareValue = await publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "getFirmware",
          args: [meter.firmwareVersion]
        });
        firmware = firmwareValue as Firmware;
      }

      const runningVersion = runningValue as bigint;
      const runningFirmware = runningVersion > 0n
        ? await publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "getFirmware",
          args: [runningVersion]
        }) as Firmware
        : null;

      return {
        meter,
        customer: customerAddress === "0x0000000000000000000000000000000000000000"
          ? null
          : customerAddress,
        readings,
        firmware,
        runningFirmwareVersion: runningVersion,
        runningFirmwareHash: runningHash as Hex,
        runningFirmwareDivergent: runningDivergent as boolean,
        runningFirmware,
        reportIntervalSeconds: intervalValue as bigint,
        firmwareProposal: firmwareProposal as FirmwareProposal,
        intervalProposal: intervalProposal as IntervalProposal,
        customerSinceReadingIndex: customerSince as bigint,
        customerChange: customerChange as CustomerChange
      };
    })
  );

  const billGroups = await Promise.all(
    meterIds.map((meterId) =>
      publicClient.readContract({
        address: config.registryAddress,
        abi: energyRegistryAbi,
        functionName: "getBillIdsForMeter",
        args: [meterId]
      }).then((ids) => ids as bigint[])
    )
  );
  const bills = await Promise.all(
    billGroups.flat().map((billId) =>
      publicClient.readContract({
        address: config.registryAddress,
        abi: energyRegistryAbi,
        functionName: "getBill",
        args: [billId]
      }).then((bill) => bill as Bill)
    )
  );

  const [firmwareCatalog, latestBlock] = await Promise.all([loadFirmwareCatalog(publicClient, config), publicClient.getBlock()]);
  return { owner, tariffWeiPerWh, meters, bills, firmwareCatalog, chainTimestamp: latestBlock.timestamp };
}

export interface FirmwareCatalog {
  all: Firmware[];
  authorized: Firmware[];
}

// getFirmwareVersions devolve também versões revogadas; só as autorizadas podem ser atribuídas.
export async function loadFirmwareCatalog(
  publicClient: Pick<PublicClient, "readContract">,
  config: BlockchainConfig
): Promise<FirmwareCatalog> {
  const versions = await publicClient.readContract({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    functionName: "getFirmwareVersions"
  }) as bigint[];
  const all = await Promise.all(versions.map((version) =>
    publicClient.readContract({
      address: config.registryAddress,
      abi: energyRegistryAbi,
      functionName: "getFirmware",
      args: [version]
    }) as Promise<Firmware>
  ));
  return { all, authorized: all.filter((firmware) => firmware.authorized) };
}

export interface WriteResult {
  hash: Hash;
  receipt: TransactionReceipt;
}

export type WritePhase =
  | { phase: "preparing" }
  | { phase: "awaiting-wallet" }
  | { phase: "submitted"; hash: Hash }
  | { phase: "confirming"; hash: Hash };

// Simula antes de pedir assinatura (erros do contrato chegam decodificados), envia e só retorna com receipt success.
export async function submitRegistryWrite(
  publicClient: PublicClient,
  config: BlockchainConfig,
  account: Address,
  provider: InjectedProvider,
  action: RegistryWrite,
  onPhase: (phase: WritePhase) => void = () => undefined
): Promise<WriteResult> {
  const walletClient = createWalletClient({
    account,
    chain: anvil,
    transport: custom(provider)
  });

  onPhase({ phase: "preparing" });
  const { request } = await publicClient.simulateContract({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    functionName: action.functionName,
    args: action.args,
    account
  });
  onPhase({ phase: "awaiting-wallet" });
  const hash = await walletClient.writeContract(request);
  onPhase({ phase: "submitted", hash });
  onPhase({ phase: "confirming", hash });

  let receipt: TransactionReceipt;
  try {
    receipt = await publicClient.waitForTransactionReceipt({ hash });
  } catch (error) {
    throw new TransactionOutcomeUnknownError(hash, error);
  }
  if (receipt.status !== "success") throw new TransactionRevertedError(hash);
  return { hash, receipt };
}

// Usado antes de repetir uma operação de resultado desconhecido: nunca reenviar sem saber se a anterior entrou.
export async function findReceipt(publicClient: PublicClient, hash: Hash): Promise<TransactionReceipt | null> {
  try {
    return await publicClient.getTransactionReceipt({ hash });
  } catch {
    return null;
  }
}

/** Extrai o `meterId` do evento `MeterRegistered` no receipt de `registerMeter`. */
export function registeredMeterId(receipt: TransactionReceipt): bigint {
  const [event] = parseEventLogs({ abi: energyRegistryAbi, eventName: "MeterRegistered", logs: receipt.logs });
  const meterId = (event?.args as { meterId?: bigint } | undefined)?.meterId;
  if (meterId === undefined) throw new Error("O receipt não contém o evento MeterRegistered.");
  return meterId;
}

/** Extrai o `billId` do evento `BillCreated` no receipt de `createBill`. */
export function createdBillId(receipt: TransactionReceipt): bigint {
  const [event] = parseEventLogs({ abi: energyRegistryAbi, eventName: "BillCreated", logs: receipt.logs });
  const billId = (event?.args as { billId?: bigint } | undefined)?.billId;
  if (billId === undefined) throw new Error("O receipt não contém o evento BillCreated.");
  return billId;
}

// Estado mínimo usado para retomar o cadastro sem repetir etapas já aplicadas on-chain.
export async function readMeterState(
  publicClient: Pick<PublicClient, "readContract">,
  config: BlockchainConfig,
  meterId: bigint
): Promise<{ firmwareVersion: bigint; customer: Address | null }> {
  const [meter, customer] = await Promise.all([
    publicClient.readContract({ address: config.registryAddress, abi: energyRegistryAbi, functionName: "getMeter", args: [meterId] }) as Promise<Meter>,
    publicClient.readContract({ address: config.registryAddress, abi: energyRegistryAbi, functionName: "customerForMeter", args: [meterId] }) as Promise<Address>
  ]);
  return { firmwareVersion: meter.firmwareVersion, customer: /^0x0{40}$/i.test(customer) ? null : customer };
}

export type MeterEventKind =
  | "firmware-proposed"
  | "firmware-approved"
  | "firmware-rejected"
  | "firmware-enforced"
  | "firmware-applied"
  | "interval-proposed"
  | "interval-approved"
  | "interval-rejected"
  | "interval-applied"
  | "proposals-cancelled"
  | "running-reported";

export interface MeterEvent {
  kind: MeterEventKind;
  blockNumber: bigint;
  timestamp: bigint;
  hash: Hash;
  // Versão de firmware ou intervalo (s), conforme o tipo; enforceableAt nas propostas de segurança.
  value: bigint;
  enforceableAt?: bigint;
  // Só em running-reported: resultado da comparação feita pelo contrato; ausente quando o código não foi informado.
  codeMatches?: boolean;
}

const eventKinds: Record<string, { kind: MeterEventKind; value: "version" | "intervalSeconds" }> = {
  FirmwareUpdateProposed: { kind: "firmware-proposed", value: "version" },
  FirmwareUpdateApproved: { kind: "firmware-approved", value: "version" },
  FirmwareUpdateRejected: { kind: "firmware-rejected", value: "version" },
  FirmwareUpdateEnforced: { kind: "firmware-enforced", value: "version" },
  MeterFirmwareUpdated: { kind: "firmware-applied", value: "version" },
  ReportIntervalProposed: { kind: "interval-proposed", value: "intervalSeconds" },
  ReportIntervalApproved: { kind: "interval-approved", value: "intervalSeconds" },
  ReportIntervalRejected: { kind: "interval-rejected", value: "intervalSeconds" },
  MeterReportIntervalUpdated: { kind: "interval-applied", value: "intervalSeconds" },
  MeterProposalsCancelled: { kind: "proposals-cancelled", value: "version" },
  RunningFirmwareReported: { kind: "running-reported", value: "version" }
};

// Histórico auditável de um medidor, montado só a partir de eventos on-chain (mais recente primeiro).
export async function loadMeterHistory(publicClient: PublicClient, config: BlockchainConfig, meterId: bigint): Promise<MeterEvent[]> {
  const logs = await publicClient.getContractEvents({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    fromBlock: 0n,
    args: { meterId }
  });
  const relevant = logs.filter((log) => log.eventName && log.eventName in eventKinds);
  const blocks = new Map<bigint, bigint>();
  await Promise.all([...new Set(relevant.map((log) => log.blockNumber))].map(async (blockNumber) => {
    blocks.set(blockNumber, (await publicClient.getBlock({ blockNumber })).timestamp);
  }));
  return relevant
    .map((log) => {
      const spec = eventKinds[log.eventName as string];
      const args = log.args as Record<string, bigint | undefined> & { imageHash?: Hex; matchesRegistered?: boolean };
      const codeInformed = args.imageHash !== undefined && !/^0x0+$/.test(args.imageHash);
      return {
        kind: spec.kind,
        blockNumber: log.blockNumber,
        timestamp: blocks.get(log.blockNumber) ?? 0n,
        hash: log.transactionHash,
        value: args[spec.value] ?? 0n,
        ...(args.enforceableAt ? { enforceableAt: args.enforceableAt } : {}),
        ...(codeInformed ? { codeMatches: args.matchesRegistered === true } : {})
      };
    })
    .reverse();
}
