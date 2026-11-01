import { getAddress, isAddress, type Address } from "viem";
import redes from "@tcc/config/redes.json";

export interface ConfigBlockchain {
  urlRpc: string;
  chainId: 31337;
  enderecoRegistro: Address;
}

/**
 * Valida a configuração de build (`VITE_URL_RPC_ANVIL`, `VITE_ENDERECO_REGISTRO_ENERGIA`).
 * Sem RPC informado, usa `redes.anvil.urlRpc` de `@tcc/config`; a rede é sempre a do Anvil (31337).
 * @throws Error com mensagem para o operador se o endereço ou a URL forem inválidos.
 */
export function resolverConfigBlockchain(
  urlRpc: string | undefined,
  enderecoRegistro: string | undefined
): ConfigBlockchain {
  const enderecoConfigurado = enderecoRegistro?.trim();
  if (!enderecoConfigurado || !isAddress(enderecoConfigurado)) {
    throw new Error("Configure VITE_ENDERECO_REGISTRO_ENERGIA com o endereço implantado no Anvil.");
  }

  const urlRpcConfigurada = urlRpc?.trim() || redes.anvil.urlRpc;
  let urlRpcLida: URL;
  try {
    urlRpcLida = new URL(urlRpcConfigurada);
  } catch {
    throw new Error("VITE_URL_RPC_ANVIL precisa ser uma URL válida.");
  }
  if (urlRpcLida.protocol !== "http:" && urlRpcLida.protocol !== "https:") {
    throw new Error("VITE_URL_RPC_ANVIL precisa usar HTTP ou HTTPS.");
  }

  return {
    urlRpc: urlRpcConfigurada,
    chainId: 31337,
    enderecoRegistro: getAddress(enderecoConfigurado)
  };
}

/**
 * Consumo entre duas leituras do contador cumulativo (`fim − início`), a mesma regra de `RegistroEnergia`.
 * @throws Error se o contador diminuiu (o contrato também rejeitaria a cobrança).
 */
export function getConsumoWh(energiaInicialWh: bigint, energiaFinalWh: bigint): bigint {
  if (energiaFinalWh < energiaInicialWh) {
    throw new Error("O contador de energia diminuiu neste período; não é possível gerar cobrança.");
  }
  return energiaFinalWh - energiaInicialWh;
}
