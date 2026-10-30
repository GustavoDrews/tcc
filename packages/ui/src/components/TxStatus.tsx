import { CircleCheck, CircleX, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { CopyButton } from "./CopyButton";
import type { Hash } from "viem";

// preparing = simulação; submitted/confirming = hash existe mas ainda sem receipt; só confirmed é sucesso.
export type TransactionState =
  | { phase: "idle" }
  | { phase: "preparing" }
  | { phase: "awaiting-wallet" }
  | { phase: "submitted"; hash: Hash }
  | { phase: "confirming"; hash: Hash }
  | { phase: "confirmed"; hash: Hash }
  | { phase: "reverted"; hash: Hash; message: string }
  | { phase: "error"; message: string; hash?: Hash };

export type TransactionPhase = TransactionState["phase"];

export function isTransactionInFlight(state: TransactionState): boolean {
  return ["preparing", "awaiting-wallet", "submitted", "confirming"].includes(state.phase);
}

const defaultLabels: Record<Exclude<TransactionPhase, "idle" | "error" | "reverted">, string> = {
  preparing: "Validando operação…",
  "awaiting-wallet": "Aguardando aprovação na carteira…",
  submitted: "Operação enviada. Aguardando confirmação…",
  confirming: "Aguardando confirmação…",
  confirmed: "Operação confirmada."
};

interface TxStatusProps {
  state: TransactionState;
  labels?: Partial<typeof defaultLabels>;
  onDismiss?: () => void;
}

export function TxStatus({ state, labels, onDismiss }: TxStatusProps) {
  if (state.phase === "idle") return null;

  const message = state.phase === "error" || state.phase === "reverted"
    ? state.message
    : { ...defaultLabels, ...labels }[state.phase];
  const hash = "hash" in state ? state.hash : undefined;
  const tone = state.phase === "confirmed" ? "success" : state.phase === "error" || state.phase === "reverted" ? "danger" : "info";
  const Icon = state.phase === "confirmed" ? CircleCheck : state.phase === "reverted" ? CircleX : state.phase === "error" ? TriangleAlert : LoaderCircle;

  return (
    <div className={`ui-tx ui-tone-${tone}`} role={tone === "danger" ? "alert" : "status"} data-phase={state.phase}>
      <Icon aria-hidden className={tone === "info" ? "ui-spin" : undefined} size={18} />
      <div className="ui-tx-body">
        <strong>{state.phase === "reverted" ? "Operação recusada. " : ""}{message}</strong>
        {hash && (
          <div className="ui-tx-hash">
            <code title={hash}>{hash}</code>
            <CopyButton value={hash} />
          </div>
        )}
      </div>
      {onDismiss && !isTransactionInFlight(state) && (
        <button aria-label="Fechar aviso" className="ui-icon-button" onClick={onDismiss} type="button"><X aria-hidden size={16} /></button>
      )}
    </div>
  );
}
