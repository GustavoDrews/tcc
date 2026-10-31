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
import type { BlockchainConfig } from "./config";
import type { InjectedProvider } from "../types/window";

export const energyRegistryAbi = energyRegistryAbiJson as Abi;

/** Cliente de leitura (JSON-RPC direto no Anvil local ou via RPC Gateway na VPS). */
export function createRegistryPublicClient(config: BlockchainConfig) {
  return createPublicClient({
    chain: anvil,
    // O Anvil minera na hora: o padrão de 4 s por consulta de receipt só atrasaria a confirmação exibida.
    pollingInterval: 500,
    transport: http(config.rpcUrl)
  });
}

/** Cliente de escrita sobre a carteira injetada; a assinatura das transações fica na carteira. */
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
