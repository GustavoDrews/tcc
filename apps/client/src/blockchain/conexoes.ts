import energyRegistryAbiJson from "@tcc/abi/RegistroEnergia.json";
import {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  type Abi,
  type Address
} from "viem";
import { anvil } from "viem/chains";
import type { ConfigBlockchain } from "./config";
import type { ProvedorInjetado } from "../types/window";

export const abiRegistroEnergia = energyRegistryAbiJson as Abi;

/** Cliente de leitura (JSON-RPC direto no Anvil local ou via RPC Gateway na VPS). */
export function criarClientePublicoRegistro(config: ConfigBlockchain) {
  return createPublicClient({
    chain: anvil,
    // O Anvil minera na hora: o padrão de 4 s por consulta de receipt só atrasaria a confirmação exibida.
    pollingInterval: 500,
    transport: http(config.urlRpc)
  });
}

/** Cliente de escrita sobre a carteira injetada; a assinatura das transações fica na carteira. */
export function criarClienteCarteiraRegistro(
  conta: Address | undefined,
  provedor: ProvedorInjetado
) {
  return createWalletClient({
    account: conta,
    chain: anvil,
    transport: custom(provedor)
  });
}
