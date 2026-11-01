import { formatarData } from "../formato";
import { formatarEquivalenteBrl, formatarPrecoCotacao, idadeCotacaoSegundos, type CotacaoEthBrl } from "./ethBrl";
import { useCotacaoEthBrl } from "./ProvedorCotacao";

function textoReferencia(cotacao: CotacaoEthBrl, defasada: boolean): string {
  return `Cotação ${cotacao.fonte}: ${formatarPrecoCotacao(cotacao)} por ETH, atualizada em ${formatarData(cotacao.fonteAtualizadaEm)}${defasada ? " (desatualizada)" : ""}.`;
}

function rotuloIdade(cotacao: CotacaoEthBrl, agoraSegundos: bigint): string {
  const minutos = idadeCotacaoSegundos(cotacao, agoraSegundos) / 60n;
  return `há ${minutos.toString()} min`;
}

// Linha secundária sob o valor em ETH. Nunca exibe o ETH: quem chama continua mostrando o valor devido.
// `unidade` acrescenta a unidade ao valor (ex.: "/kWh" para tarifa convertida com valorWei = wei/Wh × 1000).
export function EquivalenteBrl({ valorWei, unidade = "" }: { valorWei: bigint; unidade?: string }) {
  const { cotacao, status, agoraSegundos } = useCotacaoEthBrl();
  if (status === "carregando") return <small className="ui-brl">Consultando cotação…</small>;
  if (status === "indisponivel" || !cotacao) return <small className="ui-brl">Equivalente em R$ indisponível</small>;
  const defasada = status === "defasada";
  const referencia = textoReferencia(cotacao, defasada);
  return (
    <small className={defasada ? "ui-brl ui-brl-defasada" : "ui-brl"} title={`${referencia} Valor informativo; o valor devido é o em ETH.`}>
      ≈ {formatarEquivalenteBrl(valorWei, cotacao)}{unidade}
      {defasada && ` · cotação desatualizada (${rotuloIdade(cotacao, agoraSegundos)})`}
      <span className="ui-visualmente-oculto"> (equivalente aproximado em reais. {referencia})</span>
    </small>
  );
}

// Bloco com o equivalente, a cotação de referência e o aviso de que a conversão é aproximada.
export function ReferenciaCotacao({ valorWei }: { valorWei?: bigint }) {
  const { cotacao, status, agoraSegundos } = useCotacaoEthBrl();
  const ressalva = "Conversão informativa e aproximada; pode variar com a cotação e não altera o valor devido em ETH.";
  if (status === "carregando") return <div className="ui-cotacao"><p className="ui-apagado">Consultando cotação ETH/BRL…</p></div>;
  if (status === "indisponivel" || !cotacao) {
    return (
      <div className="ui-cotacao">
        <p>Equivalente em reais indisponível no momento: sem cotação ETH/BRL recente. O valor devido é o valor em ETH.</p>
      </div>
    );
  }
  const defasada = status === "defasada";
  return (
    <div className={defasada ? "ui-cotacao ui-cotacao-defasada" : "ui-cotacao"}>
      {valorWei !== undefined && <p className="ui-cotacao-montante">≈ {formatarEquivalenteBrl(valorWei, cotacao)}</p>}
      <p>
        Cotação de referência: {formatarPrecoCotacao(cotacao)} / ETH · fonte {cotacao.fonte} · atualizada em {formatarData(cotacao.fonteAtualizadaEm)}
      </p>
      {defasada && <p role="note">Cotação desatualizada ({rotuloIdade(cotacao, agoraSegundos)}); o equivalente pode não refletir o preço atual.</p>}
      <p className="ui-apagado">{ressalva}</p>
    </div>
  );
}
