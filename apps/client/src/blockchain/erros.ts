import { BaseError, ContractFunctionRevertedError, type Hash } from "viem";

// Receipt com status "revertida": a transação entrou em bloco, mas o contrato rejeitou o pagamento.
export class ErroTransacaoRevertida extends Error {
  constructor(readonly hash: Hash) {
    super("A operação não foi concluída.");
    this.name = "ErroTransacaoRevertida";
  }
}

const mensagensContrato: Record<string, string> = {
  NaoClienteDoMedidor: "Esta carteira não é a cliente deste medidor.",
  SemTrocaClientePendente: "Não há mais transferência pendente. Atualize os dados.",
  PropostaAlterada: "A distribuidora alterou a transferência depois que você a abriu. Confira a nova carteira antes de aceitar.",
  CobrancaJaCancelada: "A distribuidora cancelou esta cobrança; ela não pode ser paga.",
  CobrancaJaPaga: "Esta cobrança já está paga.",
  ContratoPausado: "O sistema está temporariamente suspenso."
};

// Motivo da recusa do contrato em linguagem de usuário; null quando o erro não veio do contrato.
export function mensagemErroContrato(erro: unknown): string | null {
  if (!(erro instanceof BaseError)) return null;
  const revertida = erro.walk((causa) => causa instanceof ContractFunctionRevertedError);
  const nome = revertida instanceof ContractFunctionRevertedError ? revertida.data?.errorName : undefined;
  return nome ? mensagensContrato[nome] ?? "A operação não foi aceita pelo registro." : null;
}
