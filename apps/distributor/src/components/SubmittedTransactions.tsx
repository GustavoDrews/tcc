import type { Address, Hash } from "viem";
import { TxStatus, formatAddress, type TransactionState } from "@tcc/ui";

/** Transação com hash conhecido: continua acompanhada mesmo que a conta mude ou o painel seja fechado. */
export interface SubmittedTransaction {
  hash: Hash;
  label: string;
  account: Address;
  status: "pending" | "confirmed" | "reverted" | "unknown";
}

function stateOf(tx: SubmittedTransaction): TransactionState {
  const by = `enviada por ${formatAddress(tx.account)}`;
  if (tx.status === "pending") return { phase: "confirming", hash: tx.hash };
  if (tx.status === "confirmed") return { phase: "confirmed", hash: tx.hash };
  if (tx.status === "reverted") return { phase: "reverted", hash: tx.hash, message: `${tx.label} (${by}) não foi aceita pelo registro.` };
  return { phase: "error", hash: tx.hash, message: `${tx.label} (${by}): confirmação não verificada. Confira o código antes de repetir.` };
}

export function SubmittedTransactions({
  transactions,
  onDismiss
}: {
  transactions: SubmittedTransaction[];
  onDismiss: (hash: Hash) => void;
}) {
  return (
    <>
      {transactions.map((tx) => {
        const by = `enviada por ${formatAddress(tx.account)}`;
        return (
          <TxStatus
            key={tx.hash}
            labels={{ confirming: `${tx.label} ${by}. Aguardando confirmação…`, confirmed: `${tx.label} confirmada (${by}).` }}
            onDismiss={() => onDismiss(tx.hash)}
            state={stateOf(tx)}
          />
        );
      })}
    </>
  );
}
