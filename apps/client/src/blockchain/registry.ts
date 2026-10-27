import type { Bill, CustomerChange, EnergyReading, Firmware, FirmwareProposal, IntervalProposal, Meter } from "@tcc/types/src/index";
import {
  createWalletClient,
  custom,
  parseEventLogs,
  type Address,
  type Hash,
  type Hex
} from "viem";
import { anvil } from "viem/chains";
import { createRegistryPublicClient, energyRegistryAbi } from "./clients";
import type { BlockchainConfig } from "./config";
import { sameAddress, selectBillsForCustomer, selectMeterIdsForCustomer } from "./customer";
import type { InjectedProvider } from "../types/window";
import { TransactionRevertedError } from "./errors";
import type { ChainReadingEvent, ChainReadingLog } from "../records/records";

type PublicClient = ReturnType<typeof createRegistryPublicClient>;

export interface CustomerMeterView {
  meter: Meter;
  readings: EnergyReading[];
  // Versão vigente (autorizada no registro) e a que o próprio medidor informou estar executando.
  firmware: Firmware | null;
  runningFirmwareVersion: bigint;
  // Código (SHA-256 da imagem) que o medidor mediu e informou; zero = não informado. Autodeclarado, não atestado.
  runningFirmwareHash: Hex;
  // Decisão do contrato (isRunningFirmwareDivergent): código diferente do registrado para a versão bloqueia leituras.
  runningFirmwareDivergent: boolean;
  // Registro on-chain da versão em execução, com o código publicado para comparação.
  runningFirmware: Firmware | null;
  reportIntervalSeconds: bigint;
  // Mudanças propostas pela distribuidora aguardando a decisão do cliente.
  firmwareProposal: FirmwareProposal;
  proposedFirmware: Firmware | null;
  intervalProposal: IntervalProposal;
  // Transferência do medidor para outra carteira, em aviso público (customer zero = nenhuma).
  customerChange: CustomerChange;
}

export interface CustomerContext {
  account: Address;
  meters: CustomerMeterView[];
  bills: Bill[];
  // Horário do último bloco: o prazo de uma atualização de segurança segue o relógio do registro.
  chainTimestamp: bigint;
}

export interface PaymentResult {
  hash: Hash;
  billPaidEventFound: boolean;
}

/** Confere a rede (chain ID) e a existência de bytecode no endereço configurado antes de ler o contrato. */
export async function assertRegistryDeployed(publicClient: PublicClient, config: BlockchainConfig): Promise<void> {
  const chainId = await publicClient.getChainId();
  if (chainId !== config.chainId) {
    throw new Error(`Serviço conectado à rede #${chainId}; esperada a rede #${config.chainId}.`);
  }
  const bytecode = await publicClient.getBytecode({ address: config.registryAddress });
  if (!bytecode) {
    throw new Error("Registro não encontrado no endereço configurado. Contate o suporte.");
  }
}

async function readBill(publicClient: PublicClient, config: BlockchainConfig, billId: bigint): Promise<Bill> {
  return await publicClient.readContract({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    functionName: "getBill",
    args: [billId]
  }) as Bill;
}

// Medidores: o contrato só expõe customerForMeter(meterId); varre-se 1..nextMeterId-1 e filtra pela carteira.
// Cobranças: getBillIdsForCustomer(address) + getBill(id).
export async function loadCustomerContext(
  publicClient: PublicClient,
  config: BlockchainConfig,
  account: Address
): Promise<CustomerContext> {
  const nextMeterId = await publicClient.readContract({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    functionName: "nextMeterId"
  }) as bigint;
  if (nextMeterId > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Há medidores demais para listar com segurança nesta interface local.");
  }

  const meterIds = Array.from({ length: Number(nextMeterId - 1n) }, (_, index) => BigInt(index + 1));
  const assignments = await Promise.all(
    meterIds.map(async (meterId) => ({
      meterId,
      customer: await publicClient.readContract({
        address: config.registryAddress,
        abi: energyRegistryAbi,
        functionName: "customerForMeter",
        args: [meterId]
      }) as Address
    }))
  );

  const meters = await Promise.all(
    selectMeterIdsForCustomer(assignments, account).map(async (meterId): Promise<CustomerMeterView> => {
      const read = <T,>(functionName: string, args: readonly unknown[]) =>
        publicClient.readContract({ address: config.registryAddress, abi: energyRegistryAbi, functionName, args }) as Promise<T>;
      const [meter, readingCount, runningFirmwareVersion, reportIntervalSeconds, firmwareProposal, intervalProposal, customerChange, runningFirmwareHash, runningFirmwareDivergent] = await Promise.all([
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "getMeter",
          args: [meterId]
        }) as Promise<Meter>,
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "getReadingCount",
          args: [meterId]
        }) as Promise<bigint>,
        read<bigint>("runningFirmwareVersion", [meterId]),
        read<bigint>("reportIntervalSeconds", [meterId]),
        read<FirmwareProposal>("getFirmwareProposal", [meterId]),
        read<IntervalProposal>("getIntervalProposal", [meterId]),
        read<CustomerChange>("getCustomerChange", [meterId]),
        read<Hex>("runningFirmwareHash", [meterId]),
        read<boolean>("isRunningFirmwareDivergent", [meterId])
      ]);
      if (readingCount > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error(`O histórico do medidor ${meterId} é grande demais para esta interface local.`);
      }
      const readings = await Promise.all(
        Array.from({ length: Number(readingCount) }, (_, index) =>
          publicClient.readContract({
            address: config.registryAddress,
            abi: energyRegistryAbi,
            functionName: "getReading",
            args: [meterId, BigInt(index)]
          }) as Promise<EnergyReading>
        )
      );
      const [firmware, proposedFirmware, runningFirmware] = await Promise.all([
        meter.firmwareVersion > 0n ? read<Firmware>("getFirmware", [meter.firmwareVersion]) : null,
        firmwareProposal.version > 0n ? read<Firmware>("getFirmware", [firmwareProposal.version]) : null,
        runningFirmwareVersion > 0n ? read<Firmware>("getFirmware", [runningFirmwareVersion]) : null
      ]);
      return { meter, readings, firmware, runningFirmwareVersion, runningFirmwareHash, runningFirmwareDivergent, runningFirmware, reportIntervalSeconds, firmwareProposal, proposedFirmware, intervalProposal, customerChange };
    })
  );

  const billIds = await publicClient.readContract({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    functionName: "getBillIdsForCustomer",
    args: [account]
  }) as bigint[];
  const bills = await Promise.all(billIds.map((billId) => readBill(publicClient, config, billId)));

  const latestBlock = await publicClient.getBlock();
  return { account, meters, bills: selectBillsForCustomer(bills, account), chainTimestamp: latestBlock.timestamp };
}

// payBill(uint256 billId) payable: valor exato da Bill em ETH nativo.
export async function submitBillPayment(
  publicClient: PublicClient,
  config: BlockchainConfig,
  account: Address,
  provider: InjectedProvider,
  billId: bigint,
  onSubmitted: (hash: Hash) => void,
  onConfirming: () => void,
  onAwaitingWallet: () => void = () => undefined
): Promise<PaymentResult> {
  const bill = await readBill(publicClient, config, billId);
  if (bill.cancelled) throw new Error("Esta cobrança foi cancelada pela distribuidora e não pode ser paga.");
  if (bill.paid) throw new Error("Esta cobrança já está paga.");
  if (!sameAddress(bill.customer, account)) {
    throw new Error("Esta cobrança não pertence à carteira conectada.");
  }

  const { request } = await publicClient.simulateContract({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    functionName: "payBill",
    args: [billId],
    value: bill.amountWei,
    account
  });
  const walletClient = createWalletClient({ account, chain: anvil, transport: custom(provider) });
  onAwaitingWallet();
  const hash = await walletClient.writeContract(request);
  onSubmitted(hash);
  onConfirming();

  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new TransactionRevertedError(hash);
  }
  const events = parseEventLogs({
    abi: energyRegistryAbi,
    eventName: "BillPaid",
    logs: receipt.logs
  });
  return { hash, billPaidEventFound: events.some((event) => (event.args as { billId?: bigint }).billId === billId) };
}

// Recibo: hash da transação payBill, obtido do evento BillPaid (billId é indexado).
export async function findBillPaymentTx(publicClient: PublicClient, config: BlockchainConfig, billId: bigint): Promise<Hash | null> {
  const logs = await publicClient.getContractEvents({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    eventName: "BillPaid",
    args: { billId },
    fromBlock: 0n
  });
  return logs[0]?.transactionHash ?? null;
}

export type MeterDecision = "approveMeterFirmware" | "rejectMeterFirmware" | "enforceMeterFirmware" | "approveMeterReportInterval" | "rejectMeterReportInterval" | "acceptMeterCustomerChange";

// Decisão do cliente sobre uma proposta (ou aplicação de atualização de segurança após o aviso). O contrato
// confere que a carteira é a cliente do medidor; a simulação traz o motivo de recusa antes de pedir assinatura.
// `proposed` é a versão, o intervalo ou a nova carteira exibida ao cliente: se a distribuidora trocou a proposta nesse meio-tempo,
// o contrato reverte com ProposalChanged em vez de aplicar algo que o cliente não viu. Ignorado em enforceMeterFirmware.
export async function submitMeterDecision(
  publicClient: PublicClient,
  config: BlockchainConfig,
  account: Address,
  provider: InjectedProvider,
  decision: MeterDecision,
  meterId: bigint,
  proposed: bigint | Address,
  onPhase: (phase: { phase: "awaiting-wallet" } | { phase: "submitted" | "confirming"; hash: Hash }) => void
): Promise<Hash> {
  const { request } = await publicClient.simulateContract({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    functionName: decision,
    args: decision === "enforceMeterFirmware" ? [meterId] : [meterId, proposed],
    account
  });
  const walletClient = createWalletClient({ account, chain: anvil, transport: custom(provider) });
  onPhase({ phase: "awaiting-wallet" });
  const hash = await walletClient.writeContract(request);
  onPhase({ phase: "submitted", hash });
  onPhase({ phase: "confirming", hash });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new TransactionRevertedError(hash);
  return hash;
}

export type UpdateEventKind = "proposed" | "approved" | "rejected" | "enforced" | "interval-proposed" | "interval-approved" | "interval-rejected" | "cancelled";

export interface UpdateEvent {
  kind: UpdateEventKind;
  timestamp: bigint;
  hash: Hash;
  // Versão de firmware ou intervalo (s), conforme o tipo.
  value: bigint;
  security: boolean;
}

const updateEvents: Record<string, { kind: UpdateEventKind; value: "version" | "intervalSeconds" }> = {
  FirmwareUpdateProposed: { kind: "proposed", value: "version" },
  FirmwareUpdateApproved: { kind: "approved", value: "version" },
  FirmwareUpdateRejected: { kind: "rejected", value: "version" },
  FirmwareUpdateEnforced: { kind: "enforced", value: "version" },
  ReportIntervalProposed: { kind: "interval-proposed", value: "intervalSeconds" },
  ReportIntervalApproved: { kind: "interval-approved", value: "intervalSeconds" },
  ReportIntervalRejected: { kind: "interval-rejected", value: "intervalSeconds" },
  MeterProposalsCancelled: { kind: "cancelled", value: "version" }
};

// Histórico de propostas e decisões de um medidor, só a partir de eventos on-chain (mais recente primeiro).
export async function loadUpdateHistory(publicClient: PublicClient, config: BlockchainConfig, meterId: bigint): Promise<UpdateEvent[]> {
  const logs = await publicClient.getContractEvents({ address: config.registryAddress, abi: energyRegistryAbi, fromBlock: 0n, args: { meterId } });
  const relevant = logs.filter((log) => log.eventName && log.eventName in updateEvents);
  const times = new Map<bigint, bigint>();
  await Promise.all([...new Set(relevant.map((log) => log.blockNumber))].map(async (blockNumber) => {
    times.set(blockNumber, (await publicClient.getBlock({ blockNumber })).timestamp);
  }));
  return relevant.map((log) => {
    const spec = updateEvents[log.eventName as string];
    const args = log.args as Record<string, bigint | undefined>;
    return {
      kind: spec.kind,
      timestamp: times.get(log.blockNumber) ?? 0n,
      hash: log.transactionHash,
      value: args[spec.value] ?? 0n,
      security: Boolean(args.enforceableAt)
    };
  }).reverse();
}

// Localização on-chain das leituras: eventos ReadingRecorded do medidor até o bloco capturado no início, com o
// horário de cada bloco distinto. Erros de RPC propagam: falha de consulta não pode virar "registro inexistente".
// shortcut: getLogs de 0 até latest numa chamada; paginar em faixas [from, to] contíguas se a rede impuser limite de faixa ou o histórico passar de alguns milhares de leituras.
export async function loadReadingRecords(publicClient: PublicClient, config: BlockchainConfig, meterId: bigint): Promise<ChainReadingLog> {
  const latestBlock = await publicClient.getBlockNumber();
  const logs = await publicClient.getContractEvents({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    eventName: "ReadingRecorded",
    args: { meterId },
    fromBlock: 0n,
    toBlock: latestBlock
  });
  for (const log of logs) {
    if (log.blockNumber === null || log.transactionHash === null || log.logIndex === null) {
      throw new Error("Resposta incompleta do serviço: evento sem bloco ou transação.");
    }
  }
  const times = new Map<bigint, bigint>();
  await Promise.all([...new Set(logs.map((log) => log.blockNumber))].map(async (blockNumber) => {
    times.set(blockNumber, (await publicClient.getBlock({ blockNumber })).timestamp);
  }));
  const events = logs.map((log): ChainReadingEvent => {
    const args = log.args as { sequence?: bigint; timestamp?: bigint; dataHash?: Hex; tamperDetected?: boolean };
    if (args.sequence === undefined || args.timestamp === undefined || args.dataHash === undefined || args.tamperDetected === undefined) {
      throw new Error("Resposta incompleta do serviço: evento sem os campos da leitura.");
    }
    return {
      sequence: args.sequence,
      timestamp: args.timestamp,
      dataHash: args.dataHash,
      tamperDetected: args.tamperDetected,
      blockNumber: log.blockNumber,
      blockTimestamp: times.get(log.blockNumber)!,
      transactionHash: log.transactionHash,
      logIndex: log.logIndex
    };
  });
  return { latestBlock, events };
}
