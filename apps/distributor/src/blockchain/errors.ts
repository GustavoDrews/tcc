import { BaseError, ContractFunctionRevertedError, type Hash } from "viem";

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
  NotOwner: "A carteira conectada não tem permissão de administrador.",
  ZeroValue: "Informe um valor maior que zero.",
  ZeroAddress: "Informe um endereço de carteira válido.",
  InvalidMeter: "Medidor não encontrado.",
  DeviceAlreadyRegistered: "Já existe um medidor com este ID de dispositivo.",
  FirmwareNotFound: "Versão de firmware não cadastrada.",
  FirmwareNotAuthorized: "Esta versão de firmware não está liberada (ou foi suspensa).",
  FirmwareAlreadyActive: "O medidor já está nesta versão de firmware.",
  DescriptionInvalid: "As notas da versão são obrigatórias e têm no máximo 160 caracteres.",
  CustomerConsentRequired: "Este medidor tem cliente: envie uma proposta para ele aprovar.",
  ReadingsBeforeCustomerPeriod: "O período inclui leituras de antes da entrada do cliente atual; esse consumo não pode ser cobrado dele.",
  NoPendingProposal: "Não há proposta pendente para este medidor.",
  CustomerChangeRequiresNotice: "Este medidor já tem cliente: a troca precisa ser proposta e fica em aviso por 7 dias.",
  NoPendingCustomerChange: "Não há troca de cliente pendente para este medidor.",
  CustomerChangeNoticeNotElapsed: "O aviso da troca de cliente ainda não terminou.",
  NoticePeriodNotElapsed: "O aviso da atualização de segurança ainda não terminou.",
  FirmwareAlreadyRegistered: "Esta versão de firmware já está registrada.",
  FirmwareAlreadyAuthorized: "Esta versão de firmware já está liberada.",
  FirmwareAlreadyRevoked: "Esta versão de firmware já está suspensa.",
  ReportIntervalInvalid: "O intervalo de envio deve ficar entre 1 minuto e 7 dias (ou vazio para o padrão do medidor).",
  SecurityVersionRegression: "A versão escolhida tem nível de segurança menor que o vigente no medidor; não é permitido regredir.",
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
    return { kind: "contract", recoverable: false, errorName, message: contractMessages[errorName] ?? "A operação não foi aceita." };
  }
  if (isNetworkFailure(error)) {
    return { kind: "network", recoverable: true, message: "Falha de comunicação com a rede ou a carteira. Tente novamente." };
  }
  const message = error instanceof BaseError ? error.shortMessage : error instanceof Error ? error.message : String(error);
  return { kind: "other", recoverable: false, message };
}
