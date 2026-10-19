import type { Bill, EnergyReading, Firmware, Meter } from "@tcc/types/src/index";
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
}

export interface RegistrySnapshot {
  owner: Address;
  tariffWeiPerWh: bigint;
  meters: MeterView[];
  bills: Bill[];
  firmwareCatalog: FirmwareCatalog;
}

export type RegistryWrite =
  | { functionName: "registerMeter"; args: readonly [Hex, Hex] }
  | { functionName: "activateMeter" | "deactivateMeter"; args: readonly [bigint] }
  | { functionName: "setMeterCustomer"; args: readonly [bigint, Address] }
  | { functionName: "setMeterFirmware"; args: readonly [bigint, bigint] }
  | { functionName: "setTariff"; args: readonly [bigint] }
  | {
      functionName: "createBill";
      args: readonly [bigint, bigint, bigint, bigint];
    };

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
      const [meterValue, customerValue, readingCount] = await Promise.all([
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

      return {
        meter,
        customer: customerAddress === "0x0000000000000000000000000000000000000000"
          ? null
          : customerAddress,
        readings,
        firmware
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

  const firmwareCatalog = await loadFirmwareCatalog(publicClient, config);
  return { owner, tariffWeiPerWh, meters, bills, firmwareCatalog };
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

export function registeredMeterId(receipt: TransactionReceipt): bigint {
  const [event] = parseEventLogs({ abi: energyRegistryAbi, eventName: "MeterRegistered", logs: receipt.logs });
  const meterId = (event?.args as { meterId?: bigint } | undefined)?.meterId;
  if (meterId === undefined) throw new Error("O receipt não contém o evento MeterRegistered.");
  return meterId;
}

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
