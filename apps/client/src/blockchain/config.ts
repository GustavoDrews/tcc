import { getAddress, isAddress, type Address } from "viem";
import networks from "@tcc/config/networks.json";

export interface BlockchainConfig {
  rpcUrl: string;
  chainId: 31337;
  registryAddress: Address;
}

export function resolveBlockchainConfig(
  rpcUrl: string | undefined,
  registryAddress: string | undefined
): BlockchainConfig {
  const configuredAddress = registryAddress?.trim();
  if (!configuredAddress || !isAddress(configuredAddress)) {
    throw new Error("Configure VITE_ENERGY_REGISTRY_ADDRESS com o endereço implantado no Anvil.");
  }

  const configuredRpcUrl = rpcUrl?.trim() || networks.anvil.rpcUrl;
  let parsedRpcUrl: URL;
  try {
    parsedRpcUrl = new URL(configuredRpcUrl);
  } catch {
    throw new Error("VITE_ANVIL_RPC_URL precisa ser uma URL válida.");
  }
  if (parsedRpcUrl.protocol !== "http:" && parsedRpcUrl.protocol !== "https:") {
    throw new Error("VITE_ANVIL_RPC_URL precisa usar HTTP ou HTTPS.");
  }

  return {
    rpcUrl: configuredRpcUrl,
    chainId: 31337,
    registryAddress: getAddress(configuredAddress)
  };
}

export function getConsumptionWh(startEnergyWh: bigint, endEnergyWh: bigint): bigint {
  if (endEnergyWh < startEnergyWh) {
    throw new Error("O contador de energia diminuiu neste período; não é possível gerar cobrança.");
  }
  return endEnergyWh - startEnergyWh;
}
