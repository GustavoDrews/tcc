import { useEffect, useMemo, useRef, useState } from "react";
import { Layers } from "lucide-react";
import {
  BotaoCopiar,
  Selo,
  EquivalenteBrl,
  Botao,
  TabelaDados,
  Dialogo,
  EstadoVazio,
  Campo,
  Aviso,
  ReferenciaCotacao,
  Etapas,
  formatarEndereco,
  formatarBytes32,
  formatarDia,
  formatarValor,
  formatarKwh,
  formatarMesReferencia,
  idMes,
  type Coluna,
  type ChaveMes,
  plural
} from "@tcc/ui";
import type { AcoesAdministrador } from "../App";
import type { RetratoRegistro } from "../blockchain/registro";
import {
  chaveLote,
  mesReferenciaPadrao,
  rotulosInelegibilidade,
  planejarProximaCobranca,
  prepararNovaTentativa,
  opcoesMesReferencia,
  executarLote,
  resumirLote,
  rotulosAlerta,
  type ItemLote,
  type PlanoCobranca,
  type EstadoItem
} from "../billing/lote";

type Etapa = "selecao" | "revisao" | "execucao";

interface CobrancaEmLoteProps {
  open: boolean;
  retrato: RetratoRegistro;
  acoes: AcoesAdministrador;
  disabled: boolean;
  onFechar: () => void;
}

export function vencimentoPadrao(agora = Date.now()): string {
  const vence = new Date(agora + 7 * 24 * 60 * 60 * 1000);
  vence.setMinutes(vence.getMinutes() - vence.getTimezoneOffset());
  return vence.toISOString().slice(0, 16);
}

export function lerVencimento(valor: string, agoraMs = Date.now()): { vencimento?: bigint; erro?: string } {
  const hora = new Date(valor).getTime();
  if (!valor || !Number.isFinite(hora)) return { erro: "Informe a data de vencimento." };
  if (hora <= agoraMs) return { erro: "O vencimento precisa ser uma data futura." };
  return { vencimento: BigInt(Math.floor(hora / 1000)) };
}

function rotuloPeriodo(plano: PlanoCobranca): string {
  return plano.comeco && plano.fim && plano.indiceFinal > plano.indiceInicial
    ? `${formatarDia(plano.comeco.timestamp)} – ${formatarDia(plano.fim.timestamp)}`
    : "—";
}

// "09/2026" (mês da leitura atual), com as datas das leituras no title.
function CelulaReferencia({ plano }: { plano: PlanoCobranca }) {
  if (!plano.fim || plano.indiceFinal <= plano.indiceInicial) return <span className="ui-apagado">—</span>;
  return <span className="semquebra" title={rotuloPeriodo(plano)}>{formatarMesReferencia(plano.fim.timestamp)}</span>;
}

export function CobrancaEmLote({ open, retrato, acoes, disabled, onFechar }: CobrancaEmLoteProps) {
  const [etapa, setEtapa] = useState<Etapa>("selecao");
  const [selecionado, setSelecionados] = useState<Set<string>>(new Set());
  const [textoVencimento, setTextoVencimento] = useState(vencimentoPadrao);
  const [erroVencimento, setErroVencimento] = useState("");
  const [mes, setMes] = useState<ChaveMes | null>(null);
  const [itens, setItens] = useState<ItemLote[]>([]);
  const [rodando, setRodando] = useState(false);
  const rodandoRef = useRef(false);
  const pararRef = useRef(false);
  const vencimentoRef = useRef<bigint>(0n);

  const meses = useMemo(() => opcoesMesReferencia(retrato.medidores), [retrato]);
  const planos = useMemo(
    () => (mes ? retrato.medidores.map((visao) => planejarProximaCobranca(visao, retrato.cobrancas, retrato.tarifaWeiPorWh, mes)) : []),
    [retrato, mes]
  );
  const elegivel = planos.filter((plano) => plano.elegivel);

  useEffect(() => {
    if (!open) return;
    setEtapa("selecao");
    setSelecionados(new Set());
    setItens([]);
    setTextoVencimento(vencimentoPadrao());
    setErroVencimento("");
    setMes(mesReferenciaPadrao(retrato.medidores, retrato.cobrancas, retrato.tarifaWeiPorWh));
    // Só ao abrir: um atualizar do retrato não troca o mês escolhido.
  }, [open]);

  // Seleção sempre restrita aos elegíveis atuais (o retrato pode mudar após um atualizar).
  const planosSelecionados = elegivel.filter((plano) => selecionado.has(chaveLote(plano)));

  async function executar(fila: ItemLote[]) {
    if (rodandoRef.current || disabled) return;
    rodandoRef.current = true;
    pararRef.current = false;
    setRodando(true);
    acoes.setOperacaoRodando(true);
    setItens(fila);
    try {
      const resultado = await executarLote(fila, {
        vencimento: vencimentoRef.current,
        enviar: acoes.enviar,
        encontrarRecibo: acoes.encontrarRecibo,
        deveContinuar: () => !pararRef.current,
        onItem: (chave, status: EstadoItem) =>
          setItens((atual) => atual.map((item) => (chaveLote(item.plano) === chave ? { ...item, status } : item)))
      });
      setItens(resultado);
    } finally {
      rodandoRef.current = false;
      setRodando(false);
      acoes.setOperacaoRodando(false);
      void acoes.atualizar();
    }
  }

  function comeco() {
    const lido = lerVencimento(textoVencimento);
    if (!lido.vencimento) {
      setErroVencimento(lido.erro ?? "");
      setEtapa("selecao");
      return;
    }
    vencimentoRef.current = lido.vencimento;
    setEtapa("execucao");
    void executar(planosSelecionados.map((plano) => ({ plano, status: { estado: "na_fila" } })));
  }

  async function repetir() {
    const lido = lerVencimento(textoVencimento);
    if (!lido.vencimento) {
      setErroVencimento(lido.erro ?? "");
      return;
    }
    vencimentoRef.current = lido.vencimento;
    const recente = await acoes.atualizar();
    if (!recente) return;
    void executar(await prepararNovaTentativa(itens, recente, acoes.encontrarRecibo));
  }

  const resumo = resumirLote(itens);
  const processado = itens.length - resumo.pendente;
  const totalEstimado = planosSelecionados.reduce((total, plano) => total + (plano.valorEstimadoWei ?? 0n), 0n);

  const selecionarColunas: Array<Coluna<PlanoCobranca>> = [
    { chave: "medidor", cabecalho: "Medidor", renderizar: (plano) => <strong>#{plano.idMedidor.toString()}</strong>, valorOrdenacao: (plano) => plano.idMedidor },
    { chave: "cliente", cabecalho: "Cliente", renderizar: (plano) => plano.cliente ? <code title={plano.cliente}>{formatarEndereco(plano.cliente)}</code> : <span className="ui-apagado">—</span>, valorOrdenacao: (plano) => plano.cliente ?? "" },
    { chave: "referencia", cabecalho: "Referência", renderizar: (plano) => <CelulaReferencia plano={plano} />, valorOrdenacao: (plano) => plano.fim?.timestamp ?? 0n },
    { chave: "leituras", cabecalho: "Leituras", info: "Posição da leitura inicial e da final do período na lista de leituras do medidor.", prioridade: "baixo", renderizar: (plano) => plano.indiceFinal > plano.indiceInicial ? `${plano.indiceInicial} → ${plano.indiceFinal}` : "—" },
    { chave: "consumo", cabecalho: "Consumo", align: "fim", renderizar: (plano) => plano.consumoWh === null ? "—" : formatarKwh(plano.consumoWh), valorOrdenacao: (plano) => plano.consumoWh },
    { chave: "valor", cabecalho: "Valor estimado", info: "Consumo × tarifa vigente. O valor oficial é calculado pelo registro na emissão.", align: "fim", renderizar: (plano) => plano.valorEstimadoWei === null ? "—" : formatarValor(plano.valorEstimadoWei), valorOrdenacao: (plano) => plano.valorEstimadoWei },
    {
      chave: "elegibilidade",
      cabecalho: "Elegibilidade",
      info: "Elegível: tem cliente e leitura nova no mês. Sem leitura nova: nada foi medido depois da última cobrança. Avisos como medidor inativo ou violação não impedem a cobrança.",
      renderizar: (plano) => (
        <div className="selo-pilha">
          {plano.elegivel ? <Selo tom="sucesso">Elegível</Selo> : <Selo title={plano.motivo === "leituras-insuficientes" ? "Não há leitura posterior à leitura final da última cobrança." : undefined} tom="neutro">{rotulosInelegibilidade[plano.motivo!]}</Selo>}
          {plano.alertas.map((alerta) => <Selo key={alerta} tom="alerta">{rotulosAlerta[alerta]}</Selo>)}
        </div>
      ),
      valorOrdenacao: (plano) => (plano.elegivel ? 0 : 1)
    }
  ];

  const rodape = etapa === "selecao" ? (
    <>
      <span className="rodape-contagem" aria-live="polite">{plural(planosSelecionados.length, "selecionado", "selecionados")} de {plural(elegivel.length, "elegível", "elegíveis")}</span>
      <Botao onClick={onFechar} variante="fantasma">Cancelar</Botao>
      <Botao
        disabled={planosSelecionados.length === 0}
        onClick={() => {
          const lido = lerVencimento(textoVencimento);
          setErroVencimento(lido.erro ?? "");
          if (lido.vencimento) setEtapa("revisao");
        }}
        variante="primario"
      >
        Revisar {planosSelecionados.length || ""} {planosSelecionados.length === 1 ? "cobrança" : "cobranças"}
      </Botao>
    </>
  ) : etapa === "revisao" ? (
    <>
      <Botao onClick={() => setEtapa("selecao")} variante="fantasma">Alterar seleção</Botao>
      <Botao disabled={disabled} onClick={comeco} variante="primario">Confirmar e gerar {plural(planosSelecionados.length, "cobrança", "cobranças")}</Botao>
    </>
  ) : (
    <>
      {rodando && <Botao onClick={() => { pararRef.current = true; }} variante="perigo">Interromper restantes</Botao>}
      {!rodando && resumo.recuperavel > 0 && (
        <Botao disabled={disabled} onClick={() => void repetir()} variante="primario">Repetir {plural(resumo.recuperavel, "falha recuperável", "falhas recuperáveis")}</Botao>
      )}
      {!rodando && <Botao onClick={onFechar}>Fechar</Botao>}
    </>
  );

  return (
    <Dialogo
      descricao="O portal emite uma cobrança por medidor, em sequência."
      dispensavel={!rodando}
      rodape={rodape}
      onFechar={onFechar}
      open={open}
      size="lg"
      title="Gerar cobranças em lote"
    >
      <Etapas atual={["selecao", "revisao", "execucao"].indexOf(etapa)} passos={["Seleção", "Revisão", "Processamento"]} />

      {etapa === "selecao" && (
        <>
          <div className="lote-cabeca">
            <Campo id="batch-month" info="Cada medidor é cobrado da leitura final da última cobrança (ou da primeira leitura) até a última leitura deste mês." rotulo="Mês de referência" required>
              <select
                onChange={(evento) => { setMes(meses.find((chave) => idMes(chave) === evento.target.value) ?? null); setSelecionados(new Set()); }}
                value={mes ? idMes(mes) : ""}
              >
                {meses.length === 0 && <option value="">Sem leituras</option>}
                {meses.map((chave) => <option key={idMes(chave)} value={idMes(chave)}>{formatarMesReferencia(chave)}</option>)}
              </select>
            </Campo>
            <Campo erro={erroVencimento} dica="Vale para todo o lote." id="batch-due" info="Data limite de pagamento mostrada ao cliente. Depois dela, a cobrança aparece como vencida." rotulo="Vencimento" required>
              <input onChange={(evento) => { setTextoVencimento(evento.target.value); setErroVencimento(""); }} type="datetime-local" value={textoVencimento} />
            </Campo>
            <p className="ui-apagado">
              Valores estimados com a tarifa vigente, {retrato.tarifaWeiPorWh.toString()} wei/Wh; o valor oficial é calculado na emissão.
              <EquivalenteBrl valorWei={retrato.tarifaWeiPorWh * 1000n} unidade="/kWh" />
            </p>
          </div>
          <TabelaDados
            legenda="Medidores para cobrança em lote"
            colunas={selecionarColunas}
            vazio={<EstadoVazio icone={<Layers size={20} />} title="Nenhum medidor registrado" />}
            filtros={[{ rotulo: "Elegibilidade", opcoes: [{ value: "eligible", rotulo: "Somente elegíveis" }, { value: "ineligible", rotulo: "Somente inelegíveis" }], predicado: (plano, valor) => (valor === "eligible") === plano.elegivel }]}
            tamanhoPagina={8}
            chaveLinha={chaveLote}
            linhas={planos}
            busca={{ placeholder: "Buscar medidor ou cliente", texto: (plano) => `#${plano.idMedidor} ${plano.cliente ?? ""}` }}
            selecao={{ selected: selecionado, onChange: setSelecionados, isSelecionavel: (plano) => plano.elegivel, rotuloLinha: (plano) => `medidor ${plano.idMedidor}` }}
          />
        </>
      )}

      {etapa === "revisao" && (
        <>
          <Aviso tom="info" title={`${plural(planosSelecionados.length, "cobrança", "cobranças")} a emitir`}>
            O portal emite uma cobrança por medidor, em sequência. Cada cobrança só é considerada emitida depois da
            confirmação; falhas individuais não desfazem as já confirmadas.
          </Aviso>
          <div className="ui-tabela-rolagem">
            <table className="ui-tabela">
              <thead><tr><th>Medidor</th><th>Cliente</th><th>Referência</th><th>Leituras</th><th className="ui-alinhar-fim">Consumo</th><th className="ui-alinhar-fim">Valor estimado</th></tr></thead>
              <tbody>
                {planosSelecionados.map((plano) => (
                  <tr key={chaveLote(plano)}>
                    <td>#{plano.idMedidor.toString()}</td>
                    <td><code>{plano.cliente ? formatarEndereco(plano.cliente) : "—"}</code></td>
                    <td><CelulaReferencia plano={plano} /></td>
                    <td>{plano.indiceInicial.toString()} → {plano.indiceFinal.toString()}</td>
                    <td className="ui-alinhar-fim">{formatarKwh(plano.consumoWh ?? 0n)}</td>
                    <td className="ui-alinhar-fim">{formatarValor(plano.valorEstimadoWei ?? 0n)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={5}><strong>Total estimado</strong></td><td className="ui-alinhar-fim"><strong>{formatarValor(totalEstimado)}</strong><EquivalenteBrl valorWei={totalEstimado} /></td></tr></tfoot>
            </table>
          </div>
          <p className="ui-apagado">Vencimento: {textoVencimento.slice(0, 10).split("-").reverse().join("/")} {textoVencimento.slice(11)}</p>
          <section aria-label="Equivalente aproximado do lote em reais" className="lote-cotacao">
            <p>
              Tarifa vigente: {retrato.tarifaWeiPorWh.toString()} wei/Wh
              <EquivalenteBrl valorWei={retrato.tarifaWeiPorWh * 1000n} unidade="/kWh" />
            </p>
            <p className="ui-apagado">
              Equivalente do total calculado com a cotação de referência disponível no momento desta visualização. Uma
              cotação nova pode mudar o valor em R$, nunca o valor em ETH das cobranças.
            </p>
            <ReferenciaCotacao valorWei={totalEstimado} />
          </section>
        </>
      )}

      {etapa === "execucao" && (
        <>
          <div className="lote-progresso" aria-live="polite">
            <progress max={itens.length || 1} value={processado} />
            <span>{processado} de {plural(itens.length, "processado", "processados")} · {plural(resumo.confirmada, "criada", "criadas")}{resumo.jaCobrado ? ` · ${plural(resumo.jaCobrado, "já faturada", "já faturadas")}` : ""}{resumo.recuperavel ? ` · ${plural(resumo.recuperavel, "falha recuperável", "falhas recuperáveis")}` : ""}{resumo.definitivo ? ` · ${plural(resumo.definitivo, "falha definitiva", "falhas definitivas")}` : ""}</span>
          </div>
          <ul className="lote-resultados">
            {itens.map((item) => <LinhaResultado item={item} key={chaveLote(item.plano)} />)}
          </ul>
        </>
      )}
    </Dialogo>
  );
}

const rotulosRodando = {
  preparando: "Validando…",
  "aguardando-carteira": "Aguardando aprovação…",
  enviada: "Enviada, aguardando confirmação…",
  confirmando: "Aguardando confirmação…"
};

function LinhaResultado({ item }: { item: ItemLote }) {
  const { status, plano } = item;
  const selo = status.estado === "confirmada" ? <Selo tom="sucesso">Criada #{status.idCobranca.toString()}</Selo>
    : status.estado === "ja-cobrada" ? <Selo tom="neutro">Já faturada</Selo>
    : status.estado === "falhou" ? <Selo tom={status.falha.recuperavel ? "alerta" : "perigo"}>{status.falha.recuperavel ? "Falha recuperável" : "Falha definitiva"}</Selo>
    : status.estado === "rodando" ? <Selo tom="info">Em andamento</Selo>
    : status.estado === "cancelada" ? <Selo tom="neutro">Interrompida</Selo>
    : <Selo tom="neutro">Na fila</Selo>;
  const detalhe = status.estado === "confirmada" ? "Confirmada."
    : status.estado === "ja-cobrada" ? status.nota
    : status.estado === "falhou" ? status.falha.mensagem
    : status.estado === "rodando" ? rotulosRodando[status.fase]
    : status.estado === "cancelada" ? "Não enviada; pode ser repetida."
    : "Aguardando a vez.";
  const hash = status.estado === "confirmada" || status.estado === "rodando" ? status.hash : status.estado === "falhou" ? status.falha.hash : undefined;
  return (
    <li data-estado={status.estado}>
      <div>
        <strong>Medidor #{plano.idMedidor.toString()}</strong>
        <span className="ui-apagado">{formatarKwh(plano.consumoWh ?? 0n)} · leituras {plano.indiceInicial.toString()} → {plano.indiceFinal.toString()}</span>
      </div>
      <div className="lote-resultado-estado">
        {selo}
        <span>{detalhe}</span>
        {hash && (
          <span className="passo-hash">
            <code title={hash}>{formatarBytes32(hash)}</code>
            <BotaoCopiar value={hash} />
          </span>
        )}
      </div>
    </li>
  );
}

