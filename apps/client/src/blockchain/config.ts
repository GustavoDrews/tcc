import { getAddress, isAddress, type Address } from "viem";
import networks from "@tcc/config/networks.json";

export interface BlockchainConfig {
  rpcUrl: string;
  chainId: 31337;
  registryAddress: Address;
}

/**
 * Valida a configuração de build (`VITE_ANVIL_RPC_URL`, `VITE_ENERGY_REGISTRY_ADDRESS`).
 * Sem RPC informado, usa `networks.anvil.rpcUrl` de `@tcc/config`; a rede é sempre a do Anvil (31337).
 * @throws Error com mensagem para o operador se o endereço ou a URL forem inválidos.
 */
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

/**
 * Consumo entre duas leituras do contador cumulativo (`fim − início`), a mesma regra de `EnergyRegistry`.
 * @throws Error se o contador diminuiu (o contrato também rejeitaria a cobrança).
 */
export function getConsumptionWh(startEnergyWh: bigint, endEnergyWh: bigint): bigint {
  if (endEnergyWh < startEnergyWh) {
    throw new Error("O contador de energia diminuiu neste período; não é possível gerar cobrança.");
  }
  return endEnergyWh - startEnergyWh;
}
