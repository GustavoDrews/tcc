import { BaseError, ContractFunctionRevertedError, type Hash } from "viem";

// Receipt com status "reverted": a transação entrou em bloco, mas o contrato rejeitou o pagamento.
export class TransactionRevertedError extends Error {
  constructor(readonly hash: Hash) {
    super("A operação não foi concluída.");
    this.name = "TransactionRevertedError";
  }
}

const contractMessages: Record<string, string> = {
  NotMeterCustomer: "Esta carteira não é a cliente deste medidor.",
  NoPendingProposal: "Não há mais proposta pendente. Atualize os dados.",
  NoPendingCustomerChange: "Não há mais transferência pendente. Atualize os dados.",
  ProposalChanged: "A distribuidora alterou a proposta depois que você a abriu. Confira a nova proposta antes de decidir.",
  SecurityUpdateMandatory: "Atualizações de segurança não podem ser recusadas.",
  NoticePeriodNotElapsed: "O aviso desta atualização de segurança ainda não terminou.",
  FirmwareNotAuthorized: "A distribuidora suspendeu esta versão. Aguarde uma nova proposta.",
  FirmwareAlreadyActive: "O medidor já está nesta versão.",
  SecurityVersionRegression: "Esta versão tem nível de segurança menor que o atual do medidor.",
  BillAlreadyCancelled: "A distribuidora cancelou esta cobrança; ela não pode ser paga.",
  BillAlreadyPaid: "Esta cobrança já está paga.",
  ContractPaused: "O sistema está temporariamente suspenso."
};

// Motivo da recusa do contrato em linguagem de usuário; null quando o erro não veio do contrato.
export function contractErrorMessage(error: unknown): string | null {
  if (!(error instanceof BaseError)) return null;
  const reverted = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
  const name = reverted instanceof ContractFunctionRevertedError ? reverted.data?.errorName : undefined;
  return name ? contractMessages[name] ?? "A operação não foi aceita pelo registro." : null;
}
