// Escritas do dia a dia pela API (chave de operador), com a mesma assinatura de `enviar(acao, onFase)` da carteira.
import { bytes32ParaTexto } from "@tcc/ui";
import type { Hash } from "viem";
import { ErroApi, type ClienteApi } from "../auth/api";
import type { criarClientePublicoRegistro } from "../blockchain/conexoes";
import { ErroResultadoTransacaoDesconhecido, ErroTransacaoRevertida } from "../blockchain/erros";
import type { EscritaRegistro, FaseEscrita, ResultadoEscrita } from "../blockchain/registro";

type ClientePublico = ReturnType<typeof criarClientePublicoRegistro>;

/** Ações que só o owner pode assinar (tarifa e lista de operadores): nunca passam pelo relayer. */
export type EscritaGovernanca = Extract<EscritaRegistro, { functionName: "setTarifa" | "autorizarOperador" | "revogarOperador" }>;
export type EscritaRelay = Exclude<EscritaRegistro, EscritaGovernanca>;

export function isEscritaGovernanca(acao: EscritaRegistro): acao is EscritaGovernanca {
  return acao.functionName === "setTarifa" || acao.functionName === "autorizarOperador" || acao.functionName === "revogarOperador";
}

interface OperacaoDto {
  id: string;
  estado: "pendente" | "enviada" | "confirmada" | "falhou" | "desconhecida";
  hashTransacao: string | null;
}

interface PedidoRelay {
  metodo: "POST" | "PUT" | "DELETE";
  caminho: string;
  corpo?: Record<string, unknown>;
}

function parteInteira(valor: bigint, rotulo: string): number {
  const numero = Number(valor);
  if (!Number.isSafeInteger(numero)) throw new Error(`${rotulo} fora do intervalo suportado.`);
  return numero;
}

function texto(valor: `0x${string}`, rotulo: string): string {
  const decodificado = bytes32ParaTexto(valor);
  if (!decodificado) throw new Error(`${rotulo} não é um texto válido.`);
  return decodificado;
}

/** Tradução de cada escrita do dApp para a rota da API (a permissão de cada rota é imposta pela API). */
export function requisicaoPara(acao: EscritaRelay): PedidoRelay {
  switch (acao.functionName) {
    case "registrarMedidor": {
      const [idDispositivo, identidadeDispositivo, versaoFirmware] = acao.args;
      return {
        metodo: "POST",
        caminho: "/v1/medidores",
        corpo: { idDispositivo: texto(idDispositivo, "O ID do dispositivo"), identidadeDispositivo: texto(identidadeDispositivo, "A identidade"), versaoFirmware: parteInteira(versaoFirmware, "A versão") }
      };
    }
    case "setClienteMedidor":
      return { metodo: "PUT", caminho: `/v1/medidores/${parteInteira(acao.args[0], "O medidor")}/cliente`, corpo: { cliente: acao.args[1] } };
    case "proporClienteMedidor":
      return { metodo: "POST", caminho: `/v1/medidores/${parteInteira(acao.args[0], "O medidor")}/troca-cliente`, corpo: { cliente: acao.args[1] } };
    case "aplicarTrocaCliente":
      return { metodo: "POST", caminho: `/v1/medidores/${parteInteira(acao.args[0], "O medidor")}/troca-cliente/aplicar` };
    case "cancelarTrocaCliente":
      return { metodo: "DELETE", caminho: `/v1/medidores/${parteInteira(acao.args[0], "O medidor")}/troca-cliente` };
    case "ativarMedidor":
      return { metodo: "POST", caminho: `/v1/medidores/${parteInteira(acao.args[0], "O medidor")}/ativar` };
    case "desativarMedidor":
      return { metodo: "POST", caminho: `/v1/medidores/${parteInteira(acao.args[0], "O medidor")}/desativar` };
    case "setVersaoFirmware":
      return { metodo: "PUT", caminho: `/v1/medidores/${parteInteira(acao.args[0], "O medidor")}/versao-firmware`, corpo: { versaoFirmware: parteInteira(acao.args[1], "A versão") } };
    case "regularizarViolacao":
      return { metodo: "POST", caminho: `/v1/medidores/${parteInteira(acao.args[0], "O medidor")}/violacao/regularizar`, corpo: { motivo: acao.args[1] } };
    case "criarCobranca": {
      const [idMedidor, comeco, fim, vencimento] = acao.args;
      return {
        metodo: "POST",
        caminho: "/v1/cobrancas",
        corpo: { idMedidor: parteInteira(idMedidor, "O medidor"), indiceLeituraInicial: parteInteira(comeco, "A leitura inicial"), indiceLeituraFinal: parteInteira(fim, "A leitura final"), vencimento: parteInteira(vencimento, "O vencimento") }
      };
    }
    case "cancelarCobranca":
      return { metodo: "POST", caminho: `/v1/cobrancas/${parteInteira(acao.args[0], "A cobrança")}/cancelar`, corpo: { motivo: acao.args[1] } };
  }
}

// A chave só é guardada para repetir o MESMO pedido quando não se sabe se o servidor o recebeu (rede, nó fora, pendente).
// Qualquer resposta definitiva libera a chave: um novo pedido idêntico é, de fato, um novo pedido.
const CODIGOS_QUE_MANTEM_CHAVE = new Set(["chain_indisponivel", "operacao_pendente", "erro_rede"]);

// `crypto.randomUUID` só existe em contexto seguro (HTTPS ou localhost); `getRandomValues` funciona também em HTTP na LAN.
function novaChaveIdempotencia(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function impressaoDigital(acao: EscritaRelay): string {
  return JSON.stringify([acao.functionName, acao.args.map(String)]);
}

export interface DependenciasRelay {
  api: ClienteApi;
  clientePublico: ClientePublico;
  chaves: Map<string, string>;
}

export async function escritaRelay(dependencias: DependenciasRelay, acao: EscritaRelay, onFase: (fase: FaseEscrita) => void): Promise<ResultadoEscrita> {
  const { api, clientePublico, chaves } = dependencias;
  onFase({ fase: "preparando" });
  const requisicao = requisicaoPara(acao);
  const id = impressaoDigital(acao);
  let chave = chaves.get(id);
  if (!chave) {
    chave = novaChaveIdempotencia();
    chaves.set(id, chave);
  }

  let operacao: OperacaoDto;
  try {
    operacao = (await api.requisitar<OperacaoDto>(requisicao.metodo, requisicao.caminho, { corpo: requisicao.corpo, chaveIdempotencia: chave })).dados;
  } catch (erro) {
    if (!(erro instanceof ErroApi) || !CODIGOS_QUE_MANTEM_CHAVE.has(erro.codigo)) chaves.delete(id);
    throw erro;
  }

  if (operacao.hashTransacao) {
    onFase({ fase: "enviada", hash: operacao.hashTransacao as Hash });
    onFase({ fase: "confirmando", hash: operacao.hashTransacao as Hash });
  }
  if (operacao.estado !== "confirmada" || !operacao.hashTransacao) {
    // Sem confirmação não se reenvia: com hash, o resultado é desconhecido e a recuperação confere o receipt primeiro.
    if (operacao.hashTransacao) throw new ErroResultadoTransacaoDesconhecido(operacao.hashTransacao as Hash, new Error("A API ainda não recebeu o receipt."));
    throw new ErroApi(503, "operacao_pendente", "O pedido foi registrado, mas ainda não foi enviado à rede. Tente de novo em instantes.");
  }

  chaves.delete(id);
  const hash = operacao.hashTransacao as Hash;
  try {
    const recibo = await clientePublico.waitForTransactionReceipt({ hash, timeout: 15_000 });
    if (recibo.status !== "success") throw new ErroTransacaoRevertida(hash);
    return { hash, recibo };
  } catch (erro) {
    if (erro instanceof ErroTransacaoRevertida) throw erro;
    throw new ErroResultadoTransacaoDesconhecido(hash, erro);
  }
}
