import { getAddress, type Address } from "viem";
import { createRegistryWalletClient } from "./clients";
import type { InjectedProvider } from "../types/window";

export interface ConnectedWallet {
  address: Address;
  chainId: number;
}

// wallet_requestPermissions reabre o seletor de contas da MetaMask mesmo com autorização prévia;
// eth_requestAccounts apenas devolveria as contas já autorizadas.
export async function connectWalletWithAccountPicker(provider: InjectedProvider): Promise<ConnectedWallet> {
  const client = createRegistryWalletClient(undefined, provider);
  let addresses: readonly Address[];
  try {
    await client.requestPermissions({ eth_accounts: {} });
    addresses = await client.getAddresses();
  } catch (error) {
    if (!isMethodUnsupported(error)) throw error;
    addresses = await client.requestAddresses();
  }
  if (!addresses[0]) throw new Error("A carteira não retornou uma conta autorizada.");
  return { address: getAddress(addresses[0]), chainId: await client.getChainId() };
}

// Leitura silenciosa: não abre MetaMask, apenas detecta contas já autorizadas.
export async function detectAuthorizedWallet(provider: InjectedProvider): Promise<ConnectedWallet | null> {
  const client = createRegistryWalletClient(undefined, provider);
  const addresses = await client.getAddresses();
  if (!addresses[0]) return null;
  return { address: getAddress(addresses[0]), chainId: await client.getChainId() };
}

/** Aplica o evento `accountsChanged` da carteira: lista vazia desconecta; senão troca só o endereço. */
export function applyAccountsChanged(
  current: ConnectedWallet | null,
  accounts: readonly string[]
): ConnectedWallet | null {
  if (!accounts[0]) return null;
  const address = getAddress(accounts[0]);
  return current ? { ...current, address } : current;
}

/**
 * Indica se a carteira conectada é o owner do contrato na rede esperada.
 * Serve só para a interface: quem autoriza é o contrato (`onlyOwner`).
 */
export function isOwnerWallet(wallet: ConnectedWallet | null, owner: string | undefined, chainId: number): boolean {
  return Boolean(
    wallet && owner && wallet.chainId === chainId && wallet.address.toLowerCase() === owner.toLowerCase()
  );
}

function isMethodUnsupported(error: unknown): boolean {
  const code = (error as { code?: number } | null)?.code;
  return code === -32601 || code === -32004;
}
