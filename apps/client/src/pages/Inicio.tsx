import type { Cobranca } from "@tcc/types/src/index";
import { ChartColumn, FileText, Gauge, ReceiptText } from "lucide-react";
import {
  Selo,
  EquivalenteBrl,
  Botao,
  EstadoVazio,
  GraficoBarras,
  Dica,
  CabecalhoPagina,
  Secao,
  Quantidade,
  estadoCobranca,
  rotulosEstadoCobranca,
  formatarData,
  formatarDia,
  formatarValor,
  formatarKwh,
  isCobrancaEmAberto,
  agoraSegundos,
  plural
} from "@tcc/ui";
import { podeOferecerPagamento, resumirCobrancas } from "../blockchain/cliente";
import type { ContextoCliente } from "../blockchain/registro";
import type { CarteiraConectada } from "../blockchain/carteira";
import { rotuloMes, mesDe, historicoMensal, resumirMes } from "../consumption/mensal";
import { quantidadeTransferenciasPendentes } from "../transfer/transferencia";

interface InicioProps {
  contexto: ContextoCliente;
  carteira: CarteiraConectada;
  chainId: number;
  pagando: boolean;
  onPagar: (cobranca: Cobranca) => void;
  onExtrato: (cobranca: Cobranca) => void;
  onNavegar: (pagina: "consumo" | "cobrancas" | "medidor") => void;
}

export function Inicio({ contexto, carteira, chainId, pagando, onPagar, onExtrato, onNavegar }: InicioProps) {
  const agora = agoraSegundos();
  const mes = mesDe(agora);
  const mensal = contexto.medidores.map((visao) => resumirMes(visao.leituras, mes));
  const comValor = mensal.filter((entrada) => entrada.consumoWh !== null);
  const totalMes = comValor.reduce((total, entrada) => total + (entrada.consumoWh ?? 0n), 0n);
  const ultimaLeitura = contexto.medidores.flatMap((visao) => visao.leituras).reduce<bigint | null>(
    (maisRecente, leitura) => (maisRecente === null || leitura.timestamp > maisRecente ? leitura.timestamp : maisRecente), null);
  const resumo = resumirCobrancas(contexto.cobrancas);
  const aberto = contexto.cobrancas.filter(isCobrancaEmAberto).sort((a, b) => (a.vencimento < b.vencimento ? -1 : 1));
  const proximo = aberto[0];

  const medidoresAtivos = contexto.medidores.filter(({ medidor }) => medidor.ativo).length;
  const pendente = quantidadeTransferenciasPendentes(contexto.medidores);
  // Tendência só com um medidor: o mesmo histórico da página Consumo, sem somar medidores aqui.
  const tendencia = contexto.medidores.length === 1 ? historicoMensal(contexto.medidores[0].leituras, mes).slice(-6) : [];

  return (
    <>
      <CabecalhoPagina descricao={`${plural(contexto.medidores.length, "medidor associado", "medidores associados")} a esta carteira.`} title="Início" />
      <div className="inicio-resumo">
        <section aria-labelledby="home-consumption" className="resumo-bloco">
          <h2 id="home-consumption"><ChartColumn aria-hidden size={18} strokeWidth={1.75} />Consumo em {rotuloMes(mes, true)}</h2>
          {contexto.medidores.length === 0 ? (
            <EstadoVazio title="Nenhum medidor associado">A distribuidora precisa associar um medidor à sua carteira.</EstadoVazio>
          ) : (
            <>
              <p className="destaque-valor">{comValor.length ? <Quantidade value={formatarKwh(totalMes)} /> : "—"}</p>
              <p className="ui-apagado ui-com-dica">
                {comValor.length
                  ? `${mensal.some((entrada) => entrada.parcial) ? "Parcial · " : ""}${contexto.medidores.length > 1 ? "Soma de todos os medidores" : "Até a última leitura"}`
                  : "Nenhuma leitura registrada neste mês até agora."}
                {comValor.length > 0 && (
                  <Dica rotulo="Consumo do mês">
                    A última leitura do mês menos a última leitura antes dele. “Parcial”: o medidor começou a medir neste mês, sem leitura anterior para comparar.
                  </Dica>
                )}
              </p>
              <div className="resumo-acoes">
                <Botao onClick={() => onNavegar("consumo")} size="sm">Ver consumo mensal</Botao>
              </div>
            </>
          )}
        </section>

        <section aria-labelledby="inicio-proxima-cobranca" className="resumo-bloco resumo-bloco-principal">
          <h2 id="inicio-proxima-cobranca"><ReceiptText aria-hidden size={18} strokeWidth={1.75} />Próxima cobrança</h2>
          {proximo ? (
            <>
              <div className="proximo-cobranca-cabeca">
                <span>Cobrança #{proximo.id.toString()} · vence em {formatarDia(proximo.vencimento)}</span>
                <Selo tom={rotulosEstadoCobranca[estadoCobranca(proximo, agora)].tom}>{rotulosEstadoCobranca[estadoCobranca(proximo, agora)].rotulo}</Selo>
              </div>
              <p className="destaque-valor"><Quantidade value={formatarValor(proximo.valorWei)} /></p>
              <p className="ui-apagado ui-com-dica">
                <EquivalenteBrl valorWei={proximo.valorWei} />
                <Dica rotulo="Valor da cobrança">
                  O valor devido é em ETH, a moeda usada neste sistema de demonstração. O valor em reais é só uma referência, calculado pela cotação do momento.
                </Dica>
              </p>
              <p className="ui-apagado">Período de {formatarDia(proximo.inicioPeriodo)} a {formatarDia(proximo.fimPeriodo)} · {formatarKwh(proximo.consumoWh)}</p>
              <div className="resumo-acoes">
                <Botao disabled={pagando || !podeOferecerPagamento(proximo, carteira, chainId)} onClick={() => onPagar(proximo)} variante="primario">Pagar esta cobrança</Botao>
                <Botao icone={<FileText aria-hidden size={15} />} onClick={() => onExtrato(proximo)}>Segunda via</Botao>
              </div>
              {/* A próxima cobrança não é a dívida inteira: com mais de uma em aberto, o total aparece separado. */}
              <p className="aberto-total">
                {resumo.quantidadePendentes > 1 ? (
                  <>
                    Total em aberto: <strong>{formatarValor(resumo.totalPendenteWei)}</strong> em {resumo.quantidadePendentes} cobranças.{" "}
                    <button className="ui-link-botao" onClick={() => onNavegar("cobrancas")} type="button">Ver cobranças</button>
                  </>
                ) : "Esta é a única cobrança em aberto."}
              </p>
            </>
          ) : (
            <EstadoVazio title="Nenhuma cobrança em aberto">Quando a distribuidora emitir uma cobrança, ela aparece aqui.</EstadoVazio>
          )}
        </section>

        <section aria-labelledby="inicio-medidor" className="resumo-bloco">
          <h2 id="inicio-medidor"><Gauge aria-hidden size={18} strokeWidth={1.75} />{contexto.medidores.length > 1 ? "Medidores" : "Medidor"}</h2>
          <dl className="resumo-fatos">
            <div><dt>Ativos</dt><dd>{medidoresAtivos} de {contexto.medidores.length}</dd></div>
            <div><dt>Última leitura</dt><dd>{ultimaLeitura ? formatarData(ultimaLeitura) : "Sem leituras"}</dd></div>
            <div><dt>Transferência aguardando sua resposta<Dica rotulo="Transferência">A distribuidora pode propor passar o medidor para outra carteira. Você pode aceitar no portal; sem aceite, a troca só vale depois de 7 dias de aviso.</Dica></dt><dd>{pendente === 0 ? "Nenhuma" : plural(pendente, "medidor", "medidores")}</dd></div>
          </dl>
          <div className="resumo-acoes">
            <Botao onClick={() => onNavegar("medidor")} size="sm">{pendente > 0 ? "Ver transferência" : "Ver medidor"}</Botao>
          </div>
        </section>
      </div>
      {tendencia.filter((entrada) => entrada.consumoWh !== null).length > 1 && (
        <Secao
          acoes={<Botao onClick={() => onNavegar("consumo")} size="sm" variante="fantasma">Ver histórico</Botao>}
          title="Últimos meses"
        >
          <GraficoBarras
            dados={tendencia.map((entrada) => ({
              chave: entrada.id,
              rotulo: rotuloMes(entrada.chave),
              value: entrada.consumoWh === null ? null : Number(entrada.consumoWh) / 1000,
              exibicao: entrada.consumoWh === null ? "" : formatarKwh(entrada.consumoWh)
            }))}
            chaveDestaque={tendencia.at(-1)?.id}
            title="Consumo dos últimos meses"
            unidade="kWh"
          />
        </Secao>
      )}
      <p className="ui-apagado inicio-paga">Já pagas: {plural(resumo.quantidadePagas, "cobrança", "cobranças")}, {formatarValor(resumo.totalPagoWei)}.</p>
    </>
  );
}
