import { useEffect, useState } from "react";
import { Copy } from "lucide-react";

/** Copia um valor (hash, endereço) para a área de transferência, com retorno em texto. */
export function BotaoCopiar({ value, rotulo = "Copiar código" }: { value: string; rotulo?: string }) {
  const [copiado, setCopiado] = useState<"" | "ok" | "falha">("");

  // "Copiado" é confirmação momentânea; depois volta ao rótulo original.
  useEffect(() => {
    if (!copiado) return;
    const temporizador = window.setTimeout(() => setCopiado(""), 1800);
    return () => window.clearTimeout(temporizador);
  }, [copiado]);

  async function copiar() {
    try {
      await navigator.clipboard.writeText(value);
      setCopiado("ok");
    } catch {
      setCopiado("falha");
    }
  }

  return (
    <>
      <button className="ui-link-botao" onClick={() => void copiar()} type="button">
        <Copy aria-hidden size={14} /> <span aria-live="polite">{copiado === "ok" ? "Copiado" : rotulo}</span>
      </button>
      {copiado === "falha" && <small>Não foi possível copiar.</small>}
    </>
  );
}
