// Governança: tarifa e lista de operadores só valem se assinadas pela carteira do owner, no navegador. A API nunca vê
// a chave: depois que a transação é minerada, o portal só informa o hash e a API confere a evidência na cadeia.
import { formatarEndereco } from "@tcc/ui";
import type { Hash } from "viem";
import type { ClienteApi } from "../auth/api";
import type { criarClientePublicoRegistro } from "../blockchain/conexoes";
import type { ConfigBlockchain } from "../blockchain/config";
import { enviarEscritaRegistro, verificarAcessoAdministrador, type FaseEscrita, type ResultadoEscrita } from "../blockchain/registro";
import { conectarCarteiraEscolhendoConta, detectarCarteiraAutorizada, isCarteiraOwner } from "../blockchain/carteira";
import type { EscritaGovernanca } from "./relay";

type ClientePublico = ReturnType<typeof criarClientePublicoRegistro>;

export interface DependenciasGovernanca {
  api: ClienteApi;
  clientePublico: ClientePublico;
  config: ConfigBlockchain;
  // A transação foi confirmada, mas o registro no portal falhou: o painel oferece tentar de novo.
  onNaoRegistrado: (hash: Hash) => void;
}

export function registrarTransacaoGovernanca(api: ClienteApi, hash: Hash): Promise<unknown> {
  return api.post("/v1/governanca/transacoes", { hashTransacao: hash });
}

export async function assinarComoOwner(dependencias: DependenciasGovernanca, acao: EscritaGovernanca, onFase: (fase: FaseEscrita) => void): Promise<ResultadoEscrita> {
  const { api, clientePublico, config } = dependencias;
  const provedor = window.ethereum;
  if (!provedor) throw new Error("Nenhuma carteira digital encontrada no navegador. Instale ou habilite uma extensão de carteira.");

  // Silencioso se a carteira já autorizou uma conta; senão abre o seletor da carteira.
  const carteira = (await detectarCarteiraAutorizada(provedor)) ?? (await conectarCarteiraEscolhendoConta(provedor));
  if (carteira.chainId !== config.chainId) throw new Error("Conecte sua carteira à rede do sistema.");
  const owner = await verificarAcessoAdministrador(clientePublico, config);
  if (!isCarteiraOwner(carteira, owner, config.chainId)) {
    throw new Error(`Esta operação é do owner do registro (${formatarEndereco(owner)}). Selecione essa conta na carteira e tente de novo.`);
  }

  const resultado = await enviarEscritaRegistro(clientePublico, config, carteira.endereco, provedor, acao, onFase);
  try {
    await registrarTransacaoGovernanca(api, resultado.hash);
  } catch {
    dependencias.onNaoRegistrado(resultado.hash);
  }
  return resultado;
}
