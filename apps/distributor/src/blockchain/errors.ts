import { BaseError, ContractFunctionRevertedError, type Hash } from "viem";
import { ApiError } from "../auth/api";

// Receipt com status "reverted": a transação entrou em bloco, mas o contrato rejeitou.
export class TransactionRevertedError extends Error {
  constructor(readonly hash: Hash) {
    super("A operação não foi concluída.");
    this.name = "TransactionRevertedError";
  }
}

// Hash conhecido, mas o receipt não foi obtido (timeout/RPC): o resultado on-chain ainda é desconhecido.
export class TransactionOutcomeUnknownError extends Error {
  constructor(readonly hash: Hash, readonly cause: unknown) {
    super("Operação enviada, mas a confirmação não pôde ser verificada. Confira antes de repetir.");
    this.name = "TransactionOutcomeUnknownError";
  }
}

export type FailureKind =
  | "rejected"      // usuário recusou na carteira — recuperável
  | "network"       // RPC/carteira indisponível antes do envio — recuperável
  | "contract"      // a simulação reverteu com erro do contrato — definitivo
  | "reverted"      // receipt revertido — definitivo
  | "unknown-outcome" // enviada sem receipt — conferir o hash antes de repetir
  | "other";        // erro não classificado — definitivo por segurança

export interface ClassifiedFailure {
  kind: FailureKind;
  recoverable: boolean;
  message: string;
  errorName?: string;
  hash?: Hash;
}

const contractMessages: Record<string, string> = {
  NotOwner: "Só a carteira do owner do registro pode assinar esta operação.",
  NotOperator: "Esta conta não está autorizada a operar o registro.",
  ZeroValue: "Informe um valor maior que zero (inclusive a versão do firmware).",
  ZeroAddress: "Informe um endereço de carteira válido.",
  InvalidMeter: "Medidor não encontrado.",
  DeviceAlreadyRegistered: "Já existe um medidor com este ID de dispositivo.",
  ReadingsBeforeCustomerPeriod: "O período inclui leituras de antes da entrada do cliente atual; esse consumo não pode ser cobrado dele.",
  CustomerChangeRequiresNotice: "Este medidor já tem cliente: a troca precisa ser proposta e fica em aviso por 7 dias.",
  NoPendingCustomerChange: "Não há troca de cliente pendente para este medidor.",
  CustomerChangeNoticeNotElapsed: "O aviso da troca de cliente ainda não terminou.",
  CustomerNotAssigned: "Medidor sem cliente associado.",
  TariffNotSet: "Tarifa não configurada.",
  InvalidBillPeriod: "Período de leituras inválido para cobrança.",
  InvalidDueDate: "O vencimento precisa ser uma data futura.",
  EnergyCounterDecreased: "O contador de energia diminuiu no período.",
  ZeroConsumption: "O período não tem consumo.",
  BillAlreadyExists: "Este período de leituras já foi cobrado.",
  BillAmountOverflow: "O valor da cobrança excede o limite permitido.",
  BillNotFound: "Cobrança não encontrada.",
  BillAlreadyPaid: "A cobrança já foi paga e não pode ser cancelada (não há estorno).",
  BillAlreadyCancelled: "A cobrança já está cancelada.",
  EmptyCancelReason: "Informe o motivo do cancelamento.",
  TamperNotDetected: "O medidor não tem violação registrada para regularizar.",
  EmptyTamperClearReason: "Informe o motivo da regularização.",
  ContractPaused: "O sistema está temporariamente suspenso."
};

function isUserRejection(error: unknown): boolean {
  if (error instanceof BaseError) {
    return Boolean(error.walk((cause) => (cause as { code?: number }).code === 4001 || (cause as { name?: string }).name === "UserRejectedRequestError"));
  }
  return (error as { code?: number } | null)?.code === 4001;
}

function isNetworkFailure(error: unknown): boolean {
  if (error instanceof BaseError) {
    return Boolean(error.walk((cause) => ["HttpRequestError", "TimeoutError", "WebSocketRequestError"].includes((cause as { name?: string }).name ?? "")));
  }
  return error instanceof TypeError && /fetch/i.test(error.message);
}

/** Nome do erro customizado do contrato em um revert (por exemplo `NotOwner`), se houver. */
export function contractErrorName(error: unknown): string | undefined {
  if (!(error instanceof BaseError)) return undefined;
  const reverted = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
  return reverted instanceof ContractFunctionRevertedError ? reverted.data?.errorName : undefined;
}

/**
 * Classifica a falha de uma escrita para a interface decidir se pode repetir.
 * Erros do contrato e receipts revertidos são definitivos; recusa na carteira, falha de rede e resultado
 * desconhecido (enviada sem receipt) são recuperáveis, este último só depois de conferir o hash.
 */
/** Erros da API da distribuidora (operações pelo relayer) no mesmo vocabulário das falhas de carteira e de contrato. */
function classifyApiError(error: ApiError): ClassifiedFailure {
  if (error.status === 0 || error.code === "chain_unavailable" || error.code === "operation_pending") {
    return {
      kind: "network",
      recoverable: true,
      message: error.code === "operation_pending" ? error.message : "Falha de comunicação com o servidor ou com a rede. Tente novamente."
    };
  }
  if (error.code === "relayer_not_authorized") {
    return { kind: "contract", recoverable: false, errorName: "NotOperator", message: "A conta operacional da API não está autorizada no contrato. Avise um administrador." };
  }
  if (error.code === "relayer_without_funds" || error.code === "relayer_not_configured") {
    return { kind: "other", recoverable: false, message: error.message };
  }
  if (error.contractError) {
    return { kind: "contract", recoverable: false, errorName: error.contractError, message: contractMessages[error.contractError] ?? "A operação não foi aceita." };
  }
  if (error.status === 403) return { kind: "other", recoverable: false, message: "Seu perfil não tem permissão para esta operação." };
  if (error.code === "validation_error") return { kind: "other", recoverable: false, message: "Os dados informados não foram aceitos pelo servidor." };
  return { kind: "other", recoverable: false, message: error.message };
}

export function classifyFailure(error: unknown): ClassifiedFailure {
  if (error instanceof ApiError) return classifyApiError(error);
  if (error instanceof TransactionRevertedError) {
    return { kind: "reverted", recoverable: false, message: error.message, hash: error.hash };
  }
  if (error instanceof TransactionOutcomeUnknownError) {
    return { kind: "unknown-outcome", recoverable: true, message: error.message, hash: error.hash };
  }
  if (isUserRejection(error)) {
    return { kind: "rejected", recoverable: true, message: "Operação recusada na carteira." };
  }
  const errorName = contractErrorName(error);
  if (errorName) {
    return { kind: "contract", recoverable: false, errorName, message: contractMessages[errorName] ?? "A operação não foi aceita." };
  }
  if (isNetworkFailure(error)) {
    return { kind: "network", recoverable: true, message: "Falha de comunicação com a rede ou a carteira. Tente novamente." };
  }
  const message = error instanceof BaseError ? error.shortMessage : error instanceof Error ? error.message : String(error);
  return { kind: "other", recoverable: false, message };
}
