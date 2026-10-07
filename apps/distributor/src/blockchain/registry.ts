import type { Bill, EnergyReading, Firmware, Meter } from "@tcc/types/src/index";
import {
  energyRegistryAbi,
  createRegistryPublicClient
} from "./clients";
import type { BlockchainConfig } from "./config";
import type { Address, Hash, Hex } from "viem";
import type { InjectedProvider } from "../types/window";
import { createWalletClient, custom } from "viem";
import { anvil } from "viem/chains";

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
}

export type RegistryWrite =
  | { functionName: "registerMeter"; args: readonly [Hex, Hex] }
  | { functionName: "activateMeter" | "deactivateMeter"; args: readonly [bigint] }
  | { functionName: "setMeterCustomer"; args: readonly [bigint, Address] }
  | { functionName: "setTariff"; args: readonly [bigint] }
  | {
      functionName: "createBill";
      args: readonly [bigint, bigint, bigint, bigint];
    };

export async function loadRegistrySnapshot(
  publicClient: ReturnType<typeof createRegistryPublicClient>,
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

  return { owner, tariffWeiPerWh: tariffWeiPerWh as bigint, meters, bills };
}

export async function submitRegistryWrite(
  publicClient: ReturnType<typeof createRegistryPublicClient>,
  config: BlockchainConfig,
  account: Address,
  provider: InjectedProvider,
  action: RegistryWrite,
  onSubmitted: (hash: Hash) => void,
  onConfirming: () => void
): Promise<Hash> {
  const walletClient = createWalletClient({
    account,
    chain: anvil,
    transport: custom(provider)
  });
  let hash: Hash;

  switch (action.functionName) {
    case "registerMeter": {
      const { request } = await publicClient.simulateContract({
        address: config.registryAddress,
        abi: energyRegistryAbi,
        functionName: action.functionName,
        args: action.args,
        account
      });
      hash = await walletClient.writeContract(request);
      break;
    }
    case "activateMeter":
    case "deactivateMeter": {
      const { request } = await publicClient.simulateContract({
        address: config.registryAddress,
        abi: energyRegistryAbi,
        functionName: action.functionName,
        args: action.args,
        account
      });
      hash = await walletClient.writeContract(request);
      break;
    }
    case "setMeterCustomer": {
      const { request } = await publicClient.simulateContract({
        address: config.registryAddress,
        abi: energyRegistryAbi,
        functionName: action.functionName,
        args: action.args,
        account
      });
      hash = await walletClient.writeContract(request);
      break;
    }
    case "setTariff": {
      const { request } = await publicClient.simulateContract({
        address: config.registryAddress,
        abi: energyRegistryAbi,
        functionName: action.functionName,
        args: action.args,
        account
      });
      hash = await walletClient.writeContract(request);
      break;
    }
    case "createBill": {
      const { request } = await publicClient.simulateContract({
        address: config.registryAddress,
        abi: energyRegistryAbi,
        functionName: action.functionName,
        args: action.args,
        account
      });
      hash = await walletClient.writeContract(request);
      break;
    }
  }
  onSubmitted(hash);
  onConfirming();
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new Error(`A transação foi revertida: ${hash}`);
  }
  return hash;
}
