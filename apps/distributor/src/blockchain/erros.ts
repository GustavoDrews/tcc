import { BaseError, ContractFunctionRevertedError, type Hash } from "viem";
import { ErroApi } from "../auth/api";

// Receipt com status "revertida": a transação entrou em bloco, mas o contrato rejeitou.
export class ErroTransacaoRevertida extends Error {
  constructor(readonly hash: Hash) {
    super("A operação não foi concluída.");
    this.name = "ErroTransacaoRevertida";
  }
}

// Hash conhecido, mas o receipt não foi obtido (timeout/RPC): o resultado on-chain ainda é desconhecido.
export class ErroResultadoTransacaoDesconhecido extends Error {
  constructor(readonly hash: Hash, readonly cause: unknown) {
    super("Operação enviada, mas a confirmação não pôde ser verificada. Confira antes de repetir.");
    this.name = "ErroResultadoTransacaoDesconhecido";
  }
}

export type TipoFalha =
  | "recusado" // usuário recusou na carteira (recuperável)
  | "rede" // RPC ou carteira fora do ar antes do envio (recuperável)
  | "contrato" // a simulação reverteu com erro do contrato (definitivo)
  | "recusada" // receipt revertido (definitivo)
  | "resultado-desconhecido" // enviada sem receipt: conferir o hash antes de repetir
  | "outro"; // não classificado: definitivo por segurança

export interface FalhaClassificada {
  tipo: TipoFalha;
  recuperavel: boolean;
  mensagem: string;
  nomeErro?: string;
  hash?: Hash;
}

const mensagensContrato: Record<string, string> = {
  ApenasOwner: "Só a carteira do owner do registro pode assinar esta operação.",
  ApenasOperador: "Esta conta não está autorizada a operar o registro.",
  ValorZero: "Informe um valor maior que zero (inclusive a versão do firmware).",
  EnderecoZero: "Informe um endereço de carteira válido.",
  MedidorInvalido: "Medidor não encontrado.",
  DispositivoJaRegistrado: "Já existe um medidor com este ID de dispositivo.",
  LeiturasAntesDoCliente: "O período inclui leituras de antes da entrada do cliente atual; esse consumo não pode ser cobrado dele.",
  TrocaClienteExigeAviso: "Este medidor já tem cliente: a troca precisa ser proposta e fica em aviso por 7 dias.",
  SemTrocaClientePendente: "Não há troca de cliente pendente para este medidor.",
  AvisoTrocaClienteEmCurso: "O aviso da troca de cliente ainda não terminou.",
  ClienteNaoAssociado: "Medidor sem cliente associado.",
  TarifaNaoDefinida: "Tarifa não configurada.",
  PeriodoCobrancaInvalido: "Período de leituras inválido para cobrança.",
  VencimentoInvalido: "O vencimento precisa ser uma data futura.",
  ContadorEnergiaDiminuiu: "O contador de energia diminuiu no período.",
  ConsumoZero: "O período não tem consumo.",
  CobrancaJaExiste: "Este período de leituras já foi cobrado.",
  ValorCobrancaExcedido: "O valor da cobrança excede o limite permitido.",
  CobrancaInexistente: "Cobrança não encontrada.",
  CobrancaJaPaga: "A cobrança já foi paga e não pode ser cancelada (não há estorno).",
  CobrancaJaCancelada: "A cobrança já está cancelada.",
  MotivoCancelamentoVazio: "Informe o motivo do cancelamento.",
  ViolacaoNaoDetectada: "O medidor não tem violação registrada para regularizar.",
  MotivoRegularizacaoVazio: "Informe o motivo da regularização.",
  ContratoPausado: "O sistema está temporariamente suspenso."
};

function isRecusaUsuario(erro: unknown): boolean {
  if (erro instanceof BaseError) {
    return Boolean(erro.walk((causa) => (causa as { code?: number }).code === 4001 || (causa as { name?: string }).name === "UserRejectedRequestError"));
  }
  return (erro as { code?: number } | null)?.code === 4001;
}

function isFalhaRede(erro: unknown): boolean {
  if (erro instanceof BaseError) {
    return Boolean(erro.walk((causa) => ["HttpRequestError", "TimeoutError", "WebSocketRequestError"].includes((causa as { name?: string }).name ?? "")));
  }
  return erro instanceof TypeError && /fetch/i.test(erro.message);
}

/** Nome do erro customizado do contrato em um revert (por exemplo `ApenasOwner`), se houver. */
export function nomeErroContrato(erro: unknown): string | undefined {
  if (!(erro instanceof BaseError)) return undefined;
  const revertida = erro.walk((causa) => causa instanceof ContractFunctionRevertedError);
  return revertida instanceof ContractFunctionRevertedError ? revertida.data?.errorName : undefined;
}

// Erros da API (operações pelo relayer) no mesmo vocabulário das falhas de carteira e de contrato.
function classificarErroApi(erro: ErroApi): FalhaClassificada {
  if (erro.status === 0 || erro.codigo === "chain_indisponivel" || erro.codigo === "operacao_pendente") {
    return {
      tipo: "rede",
      recuperavel: true,
      mensagem: erro.codigo === "operacao_pendente" ? erro.message : "Falha de comunicação com o servidor ou com a rede. Tente novamente."
    };
  }
  if (erro.codigo === "relayer_nao_autorizado") {
    return { tipo: "contrato", recuperavel: false, nomeErro: "ApenasOperador", mensagem: "A conta operacional da API não está autorizada no contrato. Avise um administrador." };
  }
  if (erro.codigo === "relayer_sem_saldo" || erro.codigo === "relayer_nao_configurado") {
    return { tipo: "outro", recuperavel: false, mensagem: erro.message };
  }
  if (erro.erroContrato) {
    return { tipo: "contrato", recuperavel: false, nomeErro: erro.erroContrato, mensagem: mensagensContrato[erro.erroContrato] ?? "A operação não foi aceita." };
  }
  if (erro.status === 403) return { tipo: "outro", recuperavel: false, mensagem: "Seu perfil não tem permissão para esta operação." };
  if (erro.codigo === "erro_validacao") return { tipo: "outro", recuperavel: false, mensagem: "Os dados informados não foram aceitos pelo servidor." };
  return { tipo: "outro", recuperavel: false, mensagem: erro.message };
}

// Diz se a escrita pode ser repetida: resultado desconhecido só depois de conferir o hash.
export function classificarFalha(erro: unknown): FalhaClassificada {
  if (erro instanceof ErroApi) return classificarErroApi(erro);
  if (erro instanceof ErroTransacaoRevertida) {
    return { tipo: "recusada", recuperavel: false, mensagem: erro.message, hash: erro.hash };
  }
  if (erro instanceof ErroResultadoTransacaoDesconhecido) {
    return { tipo: "resultado-desconhecido", recuperavel: true, mensagem: erro.message, hash: erro.hash };
  }
  if (isRecusaUsuario(erro)) {
    return { tipo: "recusado", recuperavel: true, mensagem: "Operação recusada na carteira." };
  }
  const nomeErro = nomeErroContrato(erro);
  if (nomeErro) {
    return { tipo: "contrato", recuperavel: false, nomeErro, mensagem: mensagensContrato[nomeErro] ?? "A operação não foi aceita." };
  }
  if (isFalhaRede(erro)) {
    return { tipo: "rede", recuperavel: true, mensagem: "Falha de comunicação com a rede ou a carteira. Tente novamente." };
  }
  const mensagem = erro instanceof BaseError ? erro.shortMessage : erro instanceof Error ? erro.message : String(erro);
  return { tipo: "outro", recuperavel: false, mensagem };
}
