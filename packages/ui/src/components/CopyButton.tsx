import { useState } from "react";
import { Copy } from "lucide-react";

/** Copia um valor (hash, endereço) para a área de transferência, com retorno em texto. */
export function CopyButton({ value, label = "Copiar código" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState<"" | "ok" | "fail">("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied("ok");
    } catch {
      setCopied("fail");
    }
  }

  return (
    <>
      <button className="ui-link-button" onClick={() => void copy()} type="button">
        <Copy aria-hidden size={14} /> {copied === "ok" ? "Copiado" : label}
      </button>
      {copied === "fail" && <small>Não foi possível copiar.</small>}
    </>
  );
}
