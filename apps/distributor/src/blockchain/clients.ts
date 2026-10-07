import energyRegistryAbiJson from "@tcc/abi/EnergyRegistry.json";
import {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  type Abi,
  type Address
} from "viem";
import { anvil } from "viem/chains";
import type { BlockchainConfig } from "./config";
import type { InjectedProvider } from "../types/window";

export const energyRegistryAbi = energyRegistryAbiJson as Abi;

export function createRegistryPublicClient(config: BlockchainConfig) {
  return createPublicClient({
    chain: anvil,
    transport: http(config.rpcUrl)
  });
}

export function createRegistryWalletClient(
  account: Address | undefined,
  provider: InjectedProvider
) {
  return createWalletClient({
    account,
    chain: anvil,
    transport: custom(provider)
  });
}
