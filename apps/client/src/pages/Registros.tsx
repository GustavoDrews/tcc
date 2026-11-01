import { useEffect, useMemo, useState } from "react";
import { Blocks } from "lucide-react";
import {
  Selo,
  Botao,
  BotaoCopiar,
  TabelaDados,
  EstadoVazio,
  Aviso,
  CabecalhoPagina,
  Secao,
  Esqueleto,
  decimalCsv,
  formatarBytes32,
  formatarData,
  formatarKwh,
  plural,
  type Coluna,
  type ExportacaoCsv,
  type Tom
} from "@tcc/ui";
import type { VisaoMedidorCliente } from "../blockchain/registro";
import { montarRegistros, type LogLeituraChain, type Consumo, type RegistroLeitura, type EstadoRegistro } from "../records/registros";

const rotulosRegistro: Record<EstadoRegistro, { rotulo: string; tom: Tom }> = {
  encontrado: { rotulo: "Registrado", tom: "sucesso" },
  "nao-encontrado": { rotulo: "Não localizado", tom: "alerta" },
  inconsistente: { rotulo: "Inconsistente", tom: "perigo" }
};

function textoConsumo(consumo: Consumo): string {
  if (consumo.tipo === "primeiro") return "—";
  if (consumo.tipo === "diminuiu") return "Contador regrediu";
  return formatarKwh(consumo.wh);
}

function tituloRegistro(lancamento: RegistroLeitura): string {
  if (lancamento.status === "nao-encontrado") return "A consulta não encontrou o evento desta leitura; isso não significa, por si só, que a leitura não foi gravada.";
  return lancamento.pendencia ?? "Evento da leitura localizado no bloco indicado.";
}

type EstadoCarga = { fase: "carregando" } | { fase: "erro"; mensagem: string } | { fase: "pronto"; log: LogLeituraChain };

export function Registros({ medidores, carregarRegistros }: { medidores: Pick<VisaoMedidorCliente, "medidor" | "leituras">[]; carregarRegistros: (idMedidor: bigint) => Promise<LogLeituraChain> }) {
  const [idSelecionado, setIdSelecionado] = useState<string>(medidores[0]?.medidor.id.toString() ?? "");
  const [tentativa, setTentativa] = useState(0);
  const [estado, setEstado] = useState<EstadoCarga>({ fase: "carregando" });
  const selecionado = medidores.find((visao) => visao.medidor.id.toString() === idSelecionado) ?? medidores[0];
  const idMedidor = selecionado?.medidor.id;

  useEffect(() => {
    if (idMedidor === undefined) return;
    // `ativo` descarta a resposta de um medidor anterior ou de um componente já desmontado.
    let ativo = true;
    setEstado({ fase: "carregando" });
    carregarRegistros(idMedidor)
      .then((log) => { if (ativo) setEstado({ fase: "pronto", log }); })
      .catch((erro: unknown) => { if (ativo) setEstado({ fase: "erro", mensagem: erro instanceof Error ? erro.message : String(erro) }); });
    return () => { ativo = false; };
  }, [carregarRegistros, idMedidor, tentativa]);

  const resultado = useMemo(
    () => (selecionado && estado.fase === "pronto" ? montarRegistros(selecionado.leituras, estado.log) : null),
    [selecionado, estado]
  );

  const cabecalho = (
    <CabecalhoPagina
      acoes={medidores.length > 1 ? (
        <label className="medidor-seletor">
          <span>Medidor</span>
          <select onChange={(evento) => setIdSelecionado(evento.target.value)} value={selecionado?.medidor.id.toString()}>
            {medidores.map((visao) => <option key={visao.medidor.id.toString()} value={visao.medidor.id.toString()}>Medidor #{visao.medidor.id.toString()}</option>)}
          </select>
        </label>
      ) : undefined}
      descricao="Cada leitura do seu medidor e o bloco e a transação em que ela foi gravada, para você conferir."
      title="Registros"
    />
  );

  if (!selecionado) {
    return <>{cabecalho}<Secao><EstadoVazio icone={<Blocks size={20} />} title="Nenhum medidor associado a esta carteira">A distribuidora precisa associar um medidor à sua carteira.</EstadoVazio></Secao></>;
  }

  return (
    <>
      {cabecalho}
      {estado.fase === "carregando" && <Secao><Esqueleto rotulo="Consultando os registros…" linhasTexto={5} /></Secao>}
      {estado.fase === "erro" && (
        <Aviso acao={<Botao onClick={() => setTentativa((valor) => valor + 1)} size="sm">Tentar novamente</Botao>} title="Falha de comunicação com o serviço" tom="perigo">
          Não foi possível consultar os registros agora. Isso não indica problema nas leituras. Detalhe: {estado.mensagem}
        </Aviso>
      )}
      {resultado && (
        <>
          {resultado.eventosOrfaos.length > 0 && (
            <Aviso title="Dados inconsistentes" tom="alerta">
              {plural(resultado.eventosOrfaos.length, "evento de leitura", "eventos de leitura")} sem leitura correspondente no registro (nº {resultado.eventosOrfaos.map((evento) => evento.sequencia.toString()).join(", ")}).
            </Aviso>
          )}
          <Secao esvaziar>
            <TabelaDados
              legenda={`Registros das leituras do medidor #${selecionado.medidor.id.toString()}`}
              colunas={colunas}
              vazio={<EstadoVazio icone={<Blocks size={20} />} title="Ainda não há leituras deste medidor">As leituras aparecem aqui assim que o medidor enviar a primeira.</EstadoVazio>}
              exportarCsv={exportacaoRegistros}
              filtros={[
                { rotulo: "Registro", opcoes: Object.entries(rotulosRegistro).map(([valor, { rotulo }]) => ({ value: valor, rotulo })), predicado: (lancamento, valor) => lancamento.status === valor }
              ]}
              ordenacaoInicial={{ chave: "sequencia", direcao: "desc" }}
              chaveLinha={(lancamento) => lancamento.leitura.sequencia.toString()}
              linhas={resultado.registros}
              busca={{
                placeholder: "Buscar por bloco, transação ou código",
                texto: (lancamento) => [lancamento.evento?.blockNumber.toString(), lancamento.evento?.transactionHash, lancamento.leitura.hashDados].filter(Boolean).join(" ")
              }}
            />
          </Secao>
          <p className="notarodape">
            Horário da medição: informado pelo medidor. Horário do bloco: definido pela rede ao gravar a transação, não o instante do envio.
            As confirmações contam o próprio bloco. Esta é uma rede de demonstração operada pela distribuidora: confirmações não equivalem a consenso descentralizado.
          </p>
        </>
      )}
    </>
  );
}

const colunas: Array<Coluna<RegistroLeitura>> = [
  // Essencial para auditoria à esquerda: em telas médias a tabela rola e as últimas colunas ficam fora da vista.
  { chave: "medido", cabecalho: "Medição", renderizar: (lancamento) => formatarData(lancamento.leitura.timestamp), valorOrdenacao: (lancamento) => lancamento.leitura.timestamp },
  { chave: "sequencia", cabecalho: "Nº", align: "fim", prioridade: "baixo", renderizar: (lancamento) => lancamento.leitura.sequencia.toString(), valorOrdenacao: (lancamento) => lancamento.leitura.sequencia },
  {
    chave: "bloco",
    cabecalho: "Bloco",
    info: "O registro (blockchain) grava as leituras em blocos numerados, em ordem. Confirmações são os blocos gravados depois deste.",
    align: "fim",
    renderizar: (lancamento) => lancamento.evento
      ? <><strong>#{lancamento.evento.blockNumber.toString()}</strong>{lancamento.confirmacoes !== null && <small className="ui-apagado"> · {plural(lancamento.confirmacoes, "confirmação", "confirmações")}</small>}</>
      : "—",
    valorOrdenacao: (lancamento) => lancamento.evento?.blockNumber
  },
  { chave: "situacao", cabecalho: "Registro", info: "Registrado: a leitura foi encontrada no registro. Não localizado: a consulta não achou o evento, o que não prova que falte. Inconsistente: o registrado não confere com a leitura.", renderizar: (lancamento) => <Selo title={tituloRegistro(lancamento)} tom={rotulosRegistro[lancamento.status].tom}>{rotulosRegistro[lancamento.status].rotulo}</Selo>, valorOrdenacao: (lancamento) => lancamento.status },
  {
    chave: "consumo",
    cabecalho: "Consumo",
    align: "fim",
    renderizar: (lancamento) => lancamento.consumo.tipo === "diminuiu"
      ? <Selo title={`O contador caiu ${formatarKwh(lancamento.consumo.wh)} em relação à leitura anterior.`} tom="perigo">Contador regrediu</Selo>
      : <span title={lancamento.consumo.tipo === "primeiro" ? "Primeira leitura: não há leitura anterior para comparar." : undefined}>{textoConsumo(lancamento.consumo)}</span>,
    valorOrdenacao: (lancamento) => (lancamento.consumo.tipo === "ok" ? lancamento.consumo.wh : null)
  },
  { chave: "contador", cabecalho: "Contador", info: "Energia total medida desde a instalação. O consumo de cada linha é a diferença para a leitura anterior.", align: "fim", renderizar: (lancamento) => formatarKwh(lancamento.leitura.energiaWh), valorOrdenacao: (lancamento) => lancamento.leitura.energiaWh },
  { chave: "horaBloco", cabecalho: "Horário do bloco", prioridade: "baixo", renderizar: (lancamento) => (lancamento.evento ? formatarData(lancamento.evento.blockTimestamp) : "—"), valorOrdenacao: (lancamento) => lancamento.evento?.blockTimestamp },
  { chave: "violacao", cabecalho: "Violação", prioridade: "baixo", renderizar: (lancamento) => (lancamento.leitura.violacaoDetectada ? <Selo tom="perigo">Detectada</Selo> : "—"), valorOrdenacao: (lancamento) => lancamento.leitura.violacaoDetectada },
  { chave: "hashDados", cabecalho: "Código", prioridade: "baixo", renderizar: (lancamento) => <><code title={lancamento.leitura.hashDados}>{formatarBytes32(lancamento.leitura.hashDados)}</code> <BotaoCopiar rotulo="Copiar" value={lancamento.leitura.hashDados} /></> },
  {
    chave: "tx",
    cabecalho: "Transação",
    prioridade: "baixo",
    renderizar: (lancamento) => (lancamento.evento ? <><code title={lancamento.evento.transactionHash}>{formatarBytes32(lancamento.evento.transactionHash)}</code> <BotaoCopiar rotulo="Copiar" value={lancamento.evento.transactionHash} /></> : "—")
  }
];

// Valores completos (hashes inteiros, bloco, Wh exatos) para auditoria fora do navegador.
const exportacaoRegistros: ExportacaoCsv<RegistroLeitura> = {
  nomeArquivo: "lumen-registros-onchain",
  colunas: [
    { cabecalho: "Sequência", value: (lancamento) => lancamento.leitura.sequencia },
    { cabecalho: "Horário da medição", value: (lancamento) => formatarData(lancamento.leitura.timestamp) },
    { cabecalho: "Bloco", value: (lancamento) => lancamento.evento?.blockNumber },
    { cabecalho: "Confirmações", value: (lancamento) => lancamento.confirmacoes ?? undefined },
    { cabecalho: "Horário do bloco", value: (lancamento) => (lancamento.evento ? formatarData(lancamento.evento.blockTimestamp) : "") },
    { cabecalho: "Contador (kWh)", value: (lancamento) => decimalCsv(lancamento.leitura.energiaWh, 3) },
    { cabecalho: "Consumo no período (kWh)", value: (lancamento) => (lancamento.consumo.tipo === "ok" ? decimalCsv(lancamento.consumo.wh, 3) : textoConsumo(lancamento.consumo)) },
    { cabecalho: "Violação", value: (lancamento) => (lancamento.leitura.violacaoDetectada ? "Sim" : "Não") },
    { cabecalho: "Código (hashDados)", value: (lancamento) => lancamento.leitura.hashDados },
    { cabecalho: "Transação", value: (lancamento) => lancamento.evento?.transactionHash ?? "" },
    { cabecalho: "Registro", value: (lancamento) => rotulosRegistro[lancamento.status].rotulo },
    { cabecalho: "Observação", value: (lancamento) => lancamento.pendencia ?? "" }
  ]
};
