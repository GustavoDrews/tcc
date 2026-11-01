import { CircleCheck, CircleX, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { BotaoCopiar } from "./BotaoCopiar";
import type { Hash } from "viem";

// preparando = simulação; enviada/confirming = hash existe mas ainda sem receipt; só confirmed é sucesso.
export type SituacaoTransacao =
  | { fase: "ocioso" }
  | { fase: "preparando" }
  | { fase: "aguardando-carteira" }
  | { fase: "enviada"; hash: Hash }
  | { fase: "confirmando"; hash: Hash }
  | { fase: "confirmada"; hash: Hash }
  | { fase: "recusada"; hash: Hash; mensagem: string }
  | { fase: "erro"; mensagem: string; hash?: Hash };

export type FaseTransacao = SituacaoTransacao["fase"];

export function isTransacaoEmAndamento(estado: SituacaoTransacao): boolean {
  return ["preparando", "aguardando-carteira", "enviada", "confirmando"].includes(estado.fase);
}

const rotulosPadrao: Record<Exclude<FaseTransacao, "ocioso" | "erro" | "recusada">, string> = {
  preparando: "Validando operação…",
  "aguardando-carteira": "Aguardando aprovação na carteira…",
  enviada: "Operação enviada. Aguardando confirmação…",
  confirmando: "Aguardando confirmação…",
  confirmada: "Operação confirmada."
};

interface EstadoTransacaoProps {
  estado: SituacaoTransacao;
  rotulos?: Partial<typeof rotulosPadrao>;
  onDispensar?: () => void;
}

export function EstadoTransacao({ estado, rotulos, onDispensar }: EstadoTransacaoProps) {
  if (estado.fase === "ocioso") return null;

  const mensagem = estado.fase === "erro" || estado.fase === "recusada"
    ? estado.mensagem
    : { ...rotulosPadrao, ...rotulos }[estado.fase];
  const hash = "hash" in estado ? estado.hash : undefined;
  const tom = estado.fase === "confirmada" ? "sucesso" : estado.fase === "erro" || estado.fase === "recusada" ? "perigo" : "info";
  const Icone = estado.fase === "confirmada" ? CircleCheck : estado.fase === "recusada" ? CircleX : estado.fase === "erro" ? TriangleAlert : LoaderCircle;

  return (
    <div className={`ui-tx ui-tom-${tom}`} role={tom === "perigo" ? "alert" : "status"} data-fase={estado.fase}>
      <Icone aria-hidden className={tom === "info" ? "ui-girar" : undefined} size={18} />
      <div className="ui-tx-corpo">
        <strong>{estado.fase === "recusada" ? "Operação recusada. " : ""}{mensagem}</strong>
        {hash && (
          <div className="ui-tx-hash">
            <code title={hash}>{hash}</code>
            <BotaoCopiar value={hash} />
          </div>
        )}
      </div>
      {onDispensar && !isTransacaoEmAndamento(estado) && (
        <button aria-label="Fechar aviso" className="ui-icone-botao" onClick={onDispensar} type="button"><X aria-hidden size={16} /></button>
      )}
    </div>
  );
}
