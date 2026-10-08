import { useState } from "react";
import type { Hash } from "viem";

export type TransactionState =
  | { phase: "idle" }
  | { phase: "awaiting-wallet" }
  | { phase: "submitted"; hash: Hash }
  | { phase: "confirming"; hash: Hash }
  | { phase: "confirmed"; hash: Hash }
  | { phase: "error"; message: string; hash?: Hash };

interface TransactionFeedbackProps {
  state: TransactionState;
}

const messages: Record<Exclude<TransactionState["phase"], "error">, string> = {
  idle: "",
  "awaiting-wallet": "Aguardando aprovação na MetaMask…",
  submitted: "Transação enviada. Confirmando transação…",
  confirming: "Confirmando transação…",
  confirmed: "Pagamento confirmado."
};

export function TransactionFeedback({ state }: TransactionFeedbackProps) {
  const [copyMessage, setCopyMessage] = useState("");
  if (state.phase === "idle") return null;

  const message = state.phase === "error" ? state.message : messages[state.phase];
  const hash = state.phase === "submitted" || state.phase === "confirming" || state.phase === "confirmed"
    ? state.hash
    : state.phase === "error"
      ? state.hash
      : undefined;
  async function copyHash(value: Hash) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyMessage("Hash copiado.");
    } catch (error) {
      setCopyMessage(error instanceof Error ? `Não foi possível copiar: ${error.message}` : "Não foi possível copiar o hash.");
    }
  }

  return (
    <div className={`transaction-feedback transaction-${state.phase}`} role="status">
      <strong>{message}</strong>
      {hash && (
        <div className="transaction-hash">
          <code>{hash}</code>
          <button
            className="button button-quiet button-small"
            onClick={() => void copyHash(hash)}
            type="button"
          >
            {copyMessage === "Hash copiado." ? "Copiado" : "Copiar hash"}
          </button>
        </div>
      )}
      {copyMessage && <small className="copy-message">{copyMessage}</small>}
    </div>
  );
}
