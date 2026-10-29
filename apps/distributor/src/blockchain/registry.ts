import type { Bill, CustomerChange, EnergyReading, Meter } from "@tcc/types/src/index";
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
  // Horário do último bloco: prazos on-chain (aviso de troca de cliente) seguem o relógio da chain, não o do navegador.
  chainTimestamp: bigint;
}

export type RegistryWrite =
  | { functionName: "registerMeter"; args: readonly [Hex, Hex, bigint] }
  | { functionName: "setMeterFirmwareVersion"; args: readonly [bigint, bigint] }
  | { functionName: "activateMeter" | "deactivateMeter"; args: readonly [bigint] }
  | { functionName: "setMeterCustomer" | "proposeMeterCustomer"; args: readonly [bigint, Address] }
  | { functionName: "applyMeterCustomerChange" | "cancelMeterCustomerChange"; args: readonly [bigint] }
  | { functionName: "setTariff"; args: readonly [bigint] }
  | { functionName: "authorizeOperator" | "revokeOperator"; args: readonly [Address] }
  | { functionName: "cancelBill" | "clearTamper"; args: readonly [bigint, string] }
  | {
      functionName: "createBill";
      args: readonly [bigint, bigint, bigint, bigint];
    };

/**
 * Confere, antes da primeira leitura do portal, que o RPC configurado está na rede esperada, que há contrato no endereço
 * configurado e devolve o `owner()` atual. Quem autoriza de fato as escritas continua sendo o contrato.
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

/** Lê o estado administrativo do contrato (owner, tarifa, medidores, cobranças e horário do último bloco) para o painel. */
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
      const [meterValue, customerValue, readingCount, customerSince, customerChange] = await Promise.all([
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
          functionName: "customerSinceReadingIndex",
          args: [meterId]
        }),
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "getCustomerChange",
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

      return {
        meter,
        customer: customerAddress === "0x0000000000000000000000000000000000000000"
          ? null
          : customerAddress,
        readings,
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

  const latestBlock = await publicClient.getBlock();
  return { owner, tariffWeiPerWh, meters, bills, chainTimestamp: latestBlock.timestamp };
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
): Promise<{ customer: Address | null }> {
  const customer = await publicClient.readContract({ address: config.registryAddress, abi: energyRegistryAbi, functionName: "customerForMeter", args: [meterId] }) as Address;
  return { customer: /^0x0{40}$/i.test(customer) ? null : customer };
}
