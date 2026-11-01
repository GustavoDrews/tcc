import { useMemo, useState } from "react";
import { Activity } from "lucide-react";
import {
  GraficoBarras,
  EstadoVazio,
  BotaoExportar,
  decimalCsv,
  Metrica,
  CabecalhoPagina,
  Secao,
  GraficoDegraus,
  formatarData,
  formatarDia,
  formatarKwh,
  plural,
  type ExportacaoCsv,
  type PontoLinha
} from "@tcc/ui";
import type { VisaoMedidorCliente } from "../blockchain/registro";
import {
  compararComAnterior,
  rotuloMes,
  mesDe,
  historicoMensal,
  mesPico,
  type ResumoMes
} from "../consumption/mensal";

// Geometria do gráfico apenas; os rótulos usam formatarKwh (bigint exato).
const paraNumeroKwh = (wh: bigint) => Number(wh) / 1000;

function formatarPorMil(porMil: bigint): string {
  const assinar = porMil > 0n ? "+" : porMil < 0n ? "−" : "";
  const maximo = porMil < 0n ? -porMil : porMil;
  return `${assinar}${maximo / 10n},${maximo % 10n}%`;
}

export function notaMes(mes: ResumoMes): string {
  if (mes.consumoWh === null) return "Sem leitura no mês";
  if (mes.parcial) return "Parcial: sem leitura antes do início do mês";
  return "";
}

export function Consumo({ medidores, agoraMs = Date.now() }: { medidores: Pick<VisaoMedidorCliente, "medidor" | "leituras">[]; agoraMs?: number }) {
  const [idSelecionado, setIdSelecionado] = useState<string>(medidores[0]?.medidor.id.toString() ?? "");
  const selecionado = medidores.find((visao) => visao.medidor.id.toString() === idSelecionado) ?? medidores[0];
  const chaveAtual = mesDe(BigInt(Math.floor(agoraMs / 1000)));
  const historico = useMemo(() => (selecionado ? historicoMensal(selecionado.leituras, chaveAtual) : []), [selecionado, chaveAtual.ano, chaveAtual.mes]);

  if (!selecionado) {
    return (
      <>
        <CabecalhoPagina title="Consumo" />
        <Secao><EstadoVazio icone={<Activity size={20} />} title="Nenhum medidor associado a esta carteira">A distribuidora precisa associar um medidor à sua carteira.</EstadoVazio></Secao>
      </>
    );
  }

  const atual = historico.at(-1);
  const comparacao = atual ? compararComAnterior(historico, atual) : null;
  const ultimaLeitura = selecionado.leituras.at(-1);
  const recente = historico.slice(-12);
  const pico = mesPico(recente);

  const pontos: PontoLinha[] = [];
  if (atual?.fechando && atual.linhaBase) {
    const base = atual.linhaBase;
    const origem = atual.parcial ? base.timestamp : atual.comeco;
    pontos.push({ chave: "origem", x: Number(origem), y: 0, rotuloX: atual.parcial ? `Primeira leitura (${formatarData(base.timestamp)})` : `Início do mês (referência: leitura de ${formatarData(base.timestamp)})`, exibicao: formatarKwh(0n) });
    for (const leitura of atual.leituras) {
      if (atual.parcial && leitura === base) continue;
      const delta = leitura.energiaWh - base.energiaWh;
      pontos.push({ chave: leitura.sequencia.toString(), x: Number(leitura.timestamp), y: paraNumeroKwh(delta), rotuloX: formatarData(leitura.timestamp), exibicao: formatarKwh(delta) });
    }
  }

  return (
    <>
      <CabecalhoPagina
        acoes={medidores.length > 1 ? (
          <label className="medidor-seletor">
            <span>Medidor</span>
            <select onChange={(evento) => setIdSelecionado(evento.target.value)} value={selecionado.medidor.id.toString()}>
              {medidores.map((visao) => <option key={visao.medidor.id.toString()} value={visao.medidor.id.toString()}>Medidor #{visao.medidor.id.toString()}</option>)}
            </select>
          </label>
        ) : undefined}
        descricao="Quanto você consumiu em cada mês, calculado pela diferença entre as leituras do medidor."
        title="Consumo"
      />

      {selecionado.leituras.length === 0 ? (
        <Secao><EstadoVazio icone={<Activity size={20} />} title="Ainda não há leituras deste medidor">O consumo mensal aparece após as primeiras leituras do medidor.</EstadoVazio></Secao>
      ) : (
        <>
          <Secao title={`Este mês · ${atual ? rotuloMes(atual.chave, true) : ""}`}>
            <div className="mes-resumo">
              <Metrica
                dica={atual && atual.consumoWh !== null ? notaMes(atual) || undefined : "Nenhuma leitura registrada neste mês até agora"}
                info="A última leitura do mês menos a última leitura antes dele. O medidor envia uma leitura por dia, então o consumo de hoje aparece após o próximo envio."
                rotulo="Consumo acumulado no mês"
                size="destaque"
                value={atual && atual.consumoWh !== null ? formatarKwh(atual.consumoWh) : "—"}
              />
              <div className="mes-fatos">
                <Metrica
                  dica={comparacao ? `${rotuloMes(comparacao.anterior.chave, true)}: ${formatarKwh(comparacao.anterior.consumoWh ?? 0n)}` : "Precisa de dois meses completos com leitura"}
                  info="Diferença em kWh e em porcentagem para o mês anterior. Só aparece quando os dois meses estão completos."
                  rotulo="Comparação com o mês anterior"
                  tom={comparacao && comparacao.deltaWh > 0n ? "alerta" : undefined}
                  value={comparacao ? `${comparacao.deltaWh >= 0n ? "+" : "−"}${formatarKwh(comparacao.deltaWh < 0n ? -comparacao.deltaWh : comparacao.deltaWh)}${comparacao.deltaPorMil !== null ? ` (${formatarPorMil(comparacao.deltaPorMil)})` : ""}` : "—"}
                />
                <Metrica
                  dica={atual?.linhaBase && atual.fechando ? `de ${formatarData(atual.linhaBase.timestamp)} a ${formatarData(atual.fechando.timestamp)}` : undefined}
                  info="Quantas leituras entraram no cálculo deste mês, da leitura de referência até a mais recente."
                  rotulo="Período considerado"
                  value={atual?.fechando ? plural(atual.leituras.length, "leitura", "leituras") : "—"}
                />
                <Metrica rotulo="Última leitura disponível" value={ultimaLeitura ? formatarData(ultimaLeitura.timestamp) : "—"} dica={ultimaLeitura ? `Contador: ${formatarKwh(ultimaLeitura.energiaWh)}` : undefined} />
              </div>
            </div>
            {pontos.length > 1 ? (
              <GraficoDegraus
                dominio={{
                  comeco: Number(atual!.comeco),
                  fim: Number(atual!.fim),
                  rotuloInicio: formatarDia(atual!.comeco),
                  rotuloFim: formatarDia(atual!.fim - 1n)
                }}
                legenda="Consumo acumulado no mês. A linha só sobe quando o medidor envia uma leitura, normalmente uma por dia."
                pontos={pontos}
                title={`Evolução do consumo em ${atual ? rotuloMes(atual.chave, true) : ""}`}
                unidade="kWh"
              />
            ) : (
              <p className="ui-apagado grafico-vazio">Ainda não há leituras suficientes neste mês para mostrar a evolução.</p>
            )}
          </Secao>

          <Secao
            acoes={<BotaoExportar config={exportacaoHistorico(pico?.id)} linhas={historico.slice().reverse()} />}
            info="Meses sem leitura aparecem como lacuna; o consumo desse intervalo entra no mês da leitura seguinte. “Parcial” indica o primeiro mês do medidor, sem leitura anterior para comparar."
            title="Histórico mensal"
          >
            <div className="historico-disposicao">
              <div>
                <GraficoBarras
                  dados={recente.map((mes) => ({
                    chave: mes.id,
                    rotulo: rotuloMes(mes.chave),
                    value: mes.consumoWh === null ? null : paraNumeroKwh(mes.consumoWh),
                    exibicao: mes.consumoWh === null ? "" : formatarKwh(mes.consumoWh),
                    nota: notaMes(mes) || (pico?.id === mes.id ? "pico" : undefined)
                  }))}
                  chaveDestaque={pico?.id}
                  legenda={pico?.consumoWh != null ? `Pico: ${rotuloMes(pico.chave, true)} com ${formatarKwh(pico.consumoWh)}.` : undefined}
                  title="Consumo por mês"
                  unidade="kWh"
                />
              </div>
              <div>
                <h3 className="subtitulo">Detalhe por mês</h3>
                <div className="ui-tabela-rolagem">
                  <table className="ui-tabela ui-tabela-responsivo historico-tabela">
                    <caption className="ui-visualmente-oculto">Histórico mensal de consumo</caption>
                    <thead><tr><th>Mês</th><th className="ui-alinhar-fim">Consumo</th><th className="ui-col-baixo">Leitura inicial</th><th className="ui-col-baixo">Leitura final</th><th>Observação</th></tr></thead>
                    <tbody>
                      {historico.slice().reverse().map((mes) => (
                        <tr key={mes.id}>
                          <td data-rotulo="Mês">{rotuloMes(mes.chave, true)}</td>
                          <td className="ui-alinhar-fim" data-rotulo="Consumo">{mes.consumoWh === null ? "—" : formatarKwh(mes.consumoWh)}</td>
                          <td className="ui-col-baixo" data-rotulo="Leitura inicial">{mes.linhaBase ? `${formatarKwh(mes.linhaBase.energiaWh)} · ${formatarDia(mes.linhaBase.timestamp)}` : "—"}</td>
                          <td className="ui-col-baixo" data-rotulo="Leitura final">{mes.fechando ? `${formatarKwh(mes.fechando.energiaWh)} · ${formatarDia(mes.fechando.timestamp)}` : "—"}</td>
                          <td className="ui-apagado" data-rotulo="Observação">{notaMes(mes) || (pico?.id === mes.id ? "Pico do período" : "")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </Secao>
        </>
      )}
    </>
  );
}

// Mesmas linhas e colunas da tabela "Detalhe por mês", geradas a partir do histórico já calculado.
function exportacaoHistorico(idPico: string | undefined): ExportacaoCsv<ResumoMes> {
  return {
    nomeArquivo: "lumen-historico-consumo",
    colunas: [
      { cabecalho: "Mês", value: (mes) => rotuloMes(mes.chave, true) },
      { cabecalho: "Consumo (kWh)", value: (mes) => (mes.consumoWh === null ? null : decimalCsv(mes.consumoWh, 3)) },
      { cabecalho: "Leitura inicial (kWh)", value: (mes) => (mes.linhaBase ? decimalCsv(mes.linhaBase.energiaWh, 3) : null) },
      { cabecalho: "Data da leitura inicial", value: (mes) => (mes.linhaBase ? formatarDia(mes.linhaBase.timestamp) : "") },
      { cabecalho: "Leitura final (kWh)", value: (mes) => (mes.fechando ? decimalCsv(mes.fechando.energiaWh, 3) : null) },
      { cabecalho: "Data da leitura final", value: (mes) => (mes.fechando ? formatarDia(mes.fechando.timestamp) : "") },
      { cabecalho: "Observação", value: (mes) => notaMes(mes) || (idPico === mes.id ? "Pico do período" : "") }
    ]
  };
}
