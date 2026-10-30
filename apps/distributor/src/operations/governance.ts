// Governança: tarifa e lista de operadores só valem se assinadas pela carteira do owner, no navegador. A API nunca vê
// a chave: depois que a transação é minerada, o portal só informa o hash e a API confere a evidência na cadeia.
import { formatAddress } from "@tcc/ui";
import type { Hash } from "viem";
import type { ApiClient } from "../auth/api";
import type { createRegistryPublicClient } from "../blockchain/clients";
import type { BlockchainConfig } from "../blockchain/config";
import { submitRegistryWrite, verifyAdminAccess, type WritePhase, type WriteResult } from "../blockchain/registry";
import { connectWalletWithAccountPicker, detectAuthorizedWallet, isOwnerWallet } from "../blockchain/wallet";
import type { GovernanceWrite } from "./relay";

type PublicClient = ReturnType<typeof createRegistryPublicClient>;

export interface GovernanceDeps {
  api: ApiClient;
  publicClient: PublicClient;
  config: BlockchainConfig;
  // A transação foi confirmada, mas o registro no portal falhou: o painel oferece tentar de novo.
  onUnrecorded: (hash: Hash) => void;
}

export function recordGovernanceTransaction(api: ApiClient, hash: Hash): Promise<unknown> {
  return api.post("/v1/governance/transactions", { txHash: hash });
}

export async function signAsOwner(deps: GovernanceDeps, action: GovernanceWrite, onPhase: (phase: WritePhase) => void): Promise<WriteResult> {
  const { api, publicClient, config } = deps;
  const provider = window.ethereum;
  if (!provider) throw new Error("Nenhuma carteira digital encontrada no navegador. Instale ou habilite uma extensão de carteira.");

  // Silencioso se a carteira já autorizou uma conta; senão abre o seletor da carteira.
  const wallet = (await detectAuthorizedWallet(provider)) ?? (await connectWalletWithAccountPicker(provider));
  if (wallet.chainId !== config.chainId) throw new Error("Conecte sua carteira à rede do sistema.");
  const owner = await verifyAdminAccess(publicClient, config);
  if (!isOwnerWallet(wallet, owner, config.chainId)) {
    throw new Error(`Esta operação é do owner do registro (${formatAddress(owner)}). Selecione essa conta na carteira e tente de novo.`);
  }

  const result = await submitRegistryWrite(publicClient, config, wallet.address, provider, action, onPhase);
  try {
    await recordGovernanceTransaction(api, result.hash);
  } catch {
    deps.onUnrecorded(result.hash);
  }
  return result;
}
