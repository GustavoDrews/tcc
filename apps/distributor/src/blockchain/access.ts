import type { Address } from "viem";
import type { ConnectedWallet } from "./wallet";

/**
 * Estado de acesso ao portal administrativo. O painel só é renderizado em `authorized`;
 * é organização da interface: os dados on-chain continuam públicos e quem autoriza escritas é o contrato.
 */
export type AccessState =
  | { kind: "config-error"; message: string }
  | { kind: "no-provider" }
  | { kind: "disconnected" }
  | { kind: "connecting" }
  | { kind: "wrong-network"; address: Address; chainId: number }
  | { kind: "checking"; address: Address }
  | { kind: "check-error"; address: Address; message: string }
  | { kind: "unauthorized"; address: Address }
  | { kind: "authorized"; address: Address };

/** Resultado da verificação de owner, sempre amarrado à conta e à rede em que foi feita. */
export interface AccessCheck {
  key: string;
  status: "checking" | "authorized" | "unauthorized" | "error";
  message?: string;
}

/** Identifica conta + rede: qualquer troca invalida verificações e dados carregados para a chave anterior. */
export function accessKey(wallet: ConnectedWallet | null): string | null {
  return wallet ? `${wallet.address.toLowerCase()}:${wallet.chainId}` : null;
}

export function ownerCheck(key: string, owner: Address, wallet: ConnectedWallet): AccessCheck {
  return { key, status: owner.toLowerCase() === wallet.address.toLowerCase() ? "authorized" : "unauthorized" };
}

export function resolveAccess(input: {
  configError: string;
  hasProvider: boolean;
  connecting: boolean;
  wallet: ConnectedWallet | null;
  expectedChainId: number;
  check: AccessCheck | null;
}): AccessState {
  const { configError, hasProvider, connecting, wallet, expectedChainId, check } = input;
  if (configError) return { kind: "config-error", message: configError };
  // Com conta já conectada, o seletor aberto (troca de conta) não fecha o painel até a conta mudar de fato.
  if (!wallet) return connecting ? { kind: "connecting" } : hasProvider ? { kind: "disconnected" } : { kind: "no-provider" };
  const { address, chainId } = wallet;
  if (chainId !== expectedChainId) return { kind: "wrong-network", address, chainId };
  // Uma verificação feita para outra conta/rede nunca vale para a atual.
  if (!check || check.key !== accessKey(wallet) || check.status === "checking") return { kind: "checking", address };
  if (check.status === "error") return { kind: "check-error", address, message: check.message ?? "" };
  return check.status === "authorized" ? { kind: "authorized", address } : { kind: "unauthorized", address };
}
