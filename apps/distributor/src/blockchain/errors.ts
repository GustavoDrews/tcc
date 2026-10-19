import { BaseError, ContractFunctionRevertedError, type Hash } from "viem";

// Receipt com status "reverted": a transação entrou em bloco, mas o contrato rejeitou.
export class TransactionRevertedError extends Error {
  constructor(readonly hash: Hash) {
    super(`A transação foi revertida: ${hash}`);
    this.name = "TransactionRevertedError";
  }
}

// Hash conhecido, mas o receipt não foi obtido (timeout/RPC): o resultado on-chain ainda é desconhecido.
export class TransactionOutcomeUnknownError extends Error {
  constructor(readonly hash: Hash, readonly cause: unknown) {
    super(`Transação enviada (${hash}), mas a confirmação não pôde ser verificada.`);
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
  NotOwner: "A carteira conectada não é a conta administrativa do contrato.",
  ZeroValue: "Valor zero não é aceito pelo contrato.",
  ZeroAddress: "Endereço zero não é aceito pelo contrato.",
  InvalidMeter: "Medidor inexistente no contrato.",
  DeviceAlreadyRegistered: "Já existe um medidor com este Device ID.",
  FirmwareNotFound: "Versão de firmware não registrada no contrato.",
  FirmwareNotAuthorized: "Versão de firmware não autorizada (ou revogada) no contrato.",
  SecurityVersionRegression: "A versão escolhida tem securityVersion menor que a atual do medidor; o contrato impede regressão.",
  CustomerNotAssigned: "Medidor sem cliente associado.",
  TariffNotSet: "Tarifa não configurada no contrato.",
  InvalidBillPeriod: "Período de leituras inválido para cobrança.",
  InvalidDueDate: "O vencimento precisa ser posterior ao bloco atual.",
  EnergyCounterDecreased: "O contador de energia diminuiu no período.",
  ZeroConsumption: "O período não tem consumo.",
  BillAlreadyExists: "Este período de leituras já foi cobrado.",
  BillAmountOverflow: "O valor da cobrança excede o limite do contrato.",
  ContractPaused: "O contrato está pausado."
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

export function contractErrorName(error: unknown): string | undefined {
  if (!(error instanceof BaseError)) return undefined;
  const reverted = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
  return reverted instanceof ContractFunctionRevertedError ? reverted.data?.errorName : undefined;
}

export function classifyFailure(error: unknown): ClassifiedFailure {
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
    return { kind: "contract", recoverable: false, errorName, message: contractMessages[errorName] ?? `O contrato rejeitou a operação (${errorName}).` };
  }
  if (isNetworkFailure(error)) {
    return { kind: "network", recoverable: true, message: "Falha de conexão com o RPC ou a carteira. Verifique o nó e tente novamente." };
  }
  const message = error instanceof BaseError ? error.shortMessage : error instanceof Error ? error.message : String(error);
  return { kind: "other", recoverable: false, message };
}
