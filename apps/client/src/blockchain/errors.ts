import type { Hash } from "viem";

// Receipt com status "reverted": a transação entrou em bloco, mas o contrato rejeitou o pagamento.
export class TransactionRevertedError extends Error {
  constructor(readonly hash: Hash) {
    super(`A transação foi revertida: ${hash}`);
    this.name = "TransactionRevertedError";
  }
}
