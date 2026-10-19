import { useState } from "react";
import { CircleCheck, CircleX, Copy, LoaderCircle, TriangleAlert } from "lucide-react";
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
  preparing: "Preparando transação (simulação no contrato)…",
  "awaiting-wallet": "Aguardando aprovação na carteira…",
  submitted: "Transação enviada. Aguardando inclusão em bloco…",
  confirming: "Aguardando confirmação na blockchain…",
  confirmed: "Transação confirmada on-chain."
};

interface TxStatusProps {
  state: TransactionState;
  labels?: Partial<typeof defaultLabels>;
  onDismiss?: () => void;
}

export function TxStatus({ state, labels, onDismiss }: TxStatusProps) {
  const [copied, setCopied] = useState<"" | "ok" | "fail">("");
  if (state.phase === "idle") return null;

  const message = state.phase === "error" || state.phase === "reverted"
    ? state.message
    : { ...defaultLabels, ...labels }[state.phase];
  const hash = "hash" in state ? state.hash : undefined;
  const tone = state.phase === "confirmed" ? "success" : state.phase === "error" || state.phase === "reverted" ? "danger" : "info";
  const Icon = state.phase === "confirmed" ? CircleCheck : state.phase === "reverted" ? CircleX : state.phase === "error" ? TriangleAlert : LoaderCircle;

  async function copy(value: Hash) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied("ok");
    } catch {
      setCopied("fail");
    }
  }

  return (
    <div className={`ui-tx ui-tone-${tone}`} role={tone === "danger" ? "alert" : "status"} data-phase={state.phase}>
      <Icon aria-hidden className={tone === "info" ? "ui-spin" : undefined} size={18} />
      <div className="ui-tx-body">
        <strong>{state.phase === "reverted" ? "Transação revertida. " : ""}{message}</strong>
        {hash && (
          <div className="ui-tx-hash">
            <code title={hash}>{hash}</code>
            <button className="ui-link-button" onClick={() => void copy(hash)} type="button">
              <Copy aria-hidden size={14} /> {copied === "ok" ? "Copiado" : "Copiar hash"}
            </button>
            {copied === "fail" && <small>Não foi possível copiar.</small>}
          </div>
        )}
      </div>
      {onDismiss && !isTransactionInFlight(state) && (
        <button aria-label="Fechar aviso" className="ui-icon-button" onClick={onDismiss} type="button">×</button>
      )}
    </div>
  );
}
