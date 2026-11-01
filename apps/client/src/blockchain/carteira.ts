import { getAddress, type Address } from "viem";
import { criarClienteCarteiraRegistro } from "./conexoes";
import type { ProvedorInjetado } from "../types/window";

export interface CarteiraConectada {
  endereco: Address;
  chainId: number;
}

// wallet_requestPermissions reabre o seletor de contas da MetaMask mesmo com autorização prévia;
// eth_requestAccounts apenas devolveria as contas já autorizadas.
export async function conectarCarteiraEscolhendoConta(provedor: ProvedorInjetado): Promise<CarteiraConectada> {
  const cliente = criarClienteCarteiraRegistro(undefined, provedor);
  let enderecos: readonly Address[];
  try {
    await cliente.requestPermissions({ eth_accounts: {} });
    enderecos = await cliente.getAddresses();
  } catch (erro) {
    if (!isMetodoNaoSuportado(erro)) throw erro;
    enderecos = await cliente.requestAddresses();
  }
  if (!enderecos[0]) throw new Error("A carteira não retornou uma conta autorizada.");
  return { endereco: getAddress(enderecos[0]), chainId: await cliente.getChainId() };
}

// Leitura silenciosa: não abre MetaMask, apenas detecta contas já autorizadas.
export async function detectarCarteiraAutorizada(provedor: ProvedorInjetado): Promise<CarteiraConectada | null> {
  const cliente = criarClienteCarteiraRegistro(undefined, provedor);
  const enderecos = await cliente.getAddresses();
  if (!enderecos[0]) return null;
  return { endereco: getAddress(enderecos[0]), chainId: await cliente.getChainId() };
}

/** Aplica o evento `accountsChanged` da carteira: lista vazia desconecta; senão troca só o endereço. */
export function aplicarContasAlteradas(
  atual: CarteiraConectada | null,
  contas: readonly string[]
): CarteiraConectada | null {
  if (!contas[0]) return null;
  const endereco = getAddress(contas[0]);
  return atual ? { ...atual, endereco } : atual;
}

/** Carteira conectada é o owner na rede esperada? Só ajusta a tela; o contrato confere com `apenasOwner`. */
export function isCarteiraOwner(carteira: CarteiraConectada | null, owner: string | undefined, chainId: number): boolean {
  return Boolean(
    carteira && owner && carteira.chainId === chainId && carteira.endereco.toLowerCase() === owner.toLowerCase()
  );
}

function isMetodoNaoSuportado(erro: unknown): boolean {
  const codigo = (erro as { code?: number } | null)?.code;
  return codigo === -32601 || codigo === -32004;
}
