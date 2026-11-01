import { useEffect, useState, type FormEvent } from "react";
import type { Cobranca } from "@tcc/types/src/index";
import { Ban, Layers, Receipt, SlidersHorizontal } from "lucide-react";
import {
  Selo,
  EquivalenteBrl,
  Botao,
  TabelaDados,
  Dialogo,
  EstadoVazio,
  Dica,
  Campo,
  ListaChaveValor,
  Aviso,
  CabecalhoPagina,
  Secao,
  estadoCobranca,
  rotulosEstadoCobranca,
  formatarEndereco,
  formatarDia,
  formatarEth,
  formatarValor,
  formatarKwh,
  TARIFA_REFERENCIA_BRL_POR_KWH,
  brlPorKwhParaWeiPorWh,
  diasEntre,
  formatarMesReferencia,
  formatarWh,
  idMes,
  formatarWei,
  decimalCsv,
  formatarData,
  isCobrancaEmAberto,
  agoraSegundos,
  lerEntradaBrl,
  useCotacaoEthBrl,
  type Coluna,
  type ExportacaoCsv,
  type FiltroTabela,
  plural
} from "@tcc/ui";
import type { AcoesAdministrador } from "../App";
import { PERMISSOES, type Permissao } from "../auth/permissoes";
import type { VisaoMedidor, RetratoRegistro } from "../blockchain/registro";
import { CobrancaEmLote, vencimentoPadrao, lerVencimento } from "../components/CobrancaEmLote";
import { cobrancaComViolacao, mesReferenciaPadrao, rotulosInelegibilidade, planejarProximaCobranca, opcoesMesReferencia, rotulosAlerta, type PlanoCobranca } from "../billing/lote";

interface CobrancasProps {
  medidores: VisaoMedidor[];
  cobrancas: Cobranca[];
  retrato: RetratoRegistro | null;
  tarifaWeiPorWh: bigint;
  disabled: boolean;
  acoes: AcoesAdministrador;
  onDefinirTarifa: (weiPorWh: bigint) => void;
  onCriarCobranca: (idMedidor: bigint, indiceInicial: bigint, indiceFinal: bigint, vencimento: bigint) => void;
  onCancelarCobranca: (idCobranca: bigint, motivo: string) => void;
  // Sem a prop, tudo aparece.
  pode?: (permissao: Permissao) => boolean;
}

const permitirTodos = () => true;

export function Cobrancas({ medidores, cobrancas, retrato, tarifaWeiPorWh, disabled, acoes, onDefinirTarifa, onCriarCobranca, onCancelarCobranca, pode = permitirTodos }: CobrancasProps) {
  const [loteAberto, setLoteAberto] = useState(false);
  const [alvoCancelamento, setAlvoCancelamento] = useState<Cobranca | null>(null);
  const [unicaAberta, setUnicaAberta] = useState(false);
  const [tarifaAberta, setTarifaAberta] = useState(false);
  const agora = agoraSegundos();

  const colunas: Array<Coluna<Cobranca>> = [
    { chave: "id", cabecalho: "Cobrança", renderizar: (cobranca) => <strong>#{cobranca.id.toString()}</strong>, valorOrdenacao: (cobranca) => cobranca.id },
    { chave: "medidor", cabecalho: "Medidor", renderizar: (cobranca) => `#${cobranca.idMedidor}`, valorOrdenacao: (cobranca) => cobranca.idMedidor },
    { chave: "cliente", cabecalho: "Cliente", prioridade: "baixo", renderizar: (cobranca) => <code title={cobranca.cliente}>{formatarEndereco(cobranca.cliente)}</code>, valorOrdenacao: (cobranca) => cobranca.cliente },
    { chave: "referencia", cabecalho: "Referência", info: "Mês da leitura que fecha o período cobrado.", renderizar: (cobranca) => <span className="semquebra" title={`${formatarDia(cobranca.inicioPeriodo)} – ${formatarDia(cobranca.fimPeriodo)}`}>{formatarMesReferencia(cobranca.fimPeriodo)}</span>, valorOrdenacao: (cobranca) => cobranca.fimPeriodo },
    { chave: "consumo", cabecalho: "Consumo", align: "fim", renderizar: (cobranca) => formatarKwh(cobranca.consumoWh), valorOrdenacao: (cobranca) => cobranca.consumoWh },
    { chave: "valor", cabecalho: "Valor", align: "fim", renderizar: (cobranca) => <><span title={formatarEth(cobranca.valorWei)}>{formatarValor(cobranca.valorWei)}</span><EquivalenteBrl valorWei={cobranca.valorWei} /></>, valorOrdenacao: (cobranca) => cobranca.valorWei },
    { chave: "vencimento", cabecalho: "Vencimento", renderizar: (cobranca) => formatarDia(cobranca.vencimento), valorOrdenacao: (cobranca) => cobranca.vencimento },
    {
      chave: "situacao",
      cabecalho: "Status",
      renderizar: (cobranca) => {
        const estado = rotulosEstadoCobranca[estadoCobranca(cobranca, agora)];
        return (
          <span className="selo-pilha">
            <Selo tom={estado.tom}>{estado.rotulo}</Selo>
            {cobrancaComViolacao(cobranca, medidores) && <Selo tom="perigo">Violação</Selo>}
          </span>
        );
      },
      valorOrdenacao: (cobranca) => estadoCobranca(cobranca, agora)
    },
    {
      chave: "acoes",
      cabecalho: "",
      // Só cobrança em aberto pode ser cancelada; o contrato rejeita paga ou já cancelada de qualquer forma.
      renderizar: (cobranca) => isCobrancaEmAberto(cobranca) && pode(PERMISSOES.cobrancasCancelar) && (
        <Botao
          aria-label={`Cancelar cobrança #${cobranca.id}`}
          disabled={disabled}
          icone={<Ban aria-hidden size={14} />}
          onClick={() => setAlvoCancelamento(cobranca)}
          size="sm"
          variante="fantasma"
        >
          Cancelar
        </Botao>
      )
    }
  ];

  return (
    <>
      <CabecalhoPagina
        acoes={
          <>
            {pode(PERMISSOES.tarifaDefinir) && <Botao disabled={!retrato} icone={<SlidersHorizontal aria-hidden size={16} />} onClick={() => setTarifaAberta(true)}>Alterar tarifa</Botao>}
            {pode(PERMISSOES.cobrancasCriar) && <Botao disabled={disabled || !retrato} onClick={() => setUnicaAberta(true)}>Cobrança individual</Botao>}
            {pode(PERMISSOES.cobrancasCriar) && (
              <Botao disabled={disabled || !retrato} icone={<Layers aria-hidden size={16} />} onClick={() => setLoteAberto(true)} variante="primario">
                Gerar em lote
              </Botao>
            )}
          </>
        }
        descricao="Consumo e valor vêm de duas leituras do medidor. O mesmo período não pode ser cobrado duas vezes."
        title="Cobranças"
      />

      <p className="tarifa-resumo">
        Tarifa vigente: <strong>{formatarWei(tarifaWeiPorWh)}</strong> por Wh<EquivalenteBrl valorWei={tarifaWeiPorWh * 1000n} unidade="/kWh" />
      </p>

      <Secao esvaziar title="Cobranças registradas">
        <TabelaDados
          legenda="Cobranças registradas"
          colunas={colunas}
          vazio={<EstadoVazio icone={<Receipt size={20} />} title="Nenhuma cobrança registrada">Use “Gerar em lote” para cobrar os períodos não faturados.</EstadoVazio>}
          exportarCsv={exportacaoCobrancas(agora)}
          filtros={filtrosCobranca(cobrancas, agora)}
          ordenacaoInicial={{ chave: "id", direcao: "desc" }}
          chaveLinha={(cobranca) => cobranca.id.toString()}
          linhas={cobrancas}
          busca={{ placeholder: "Buscar por cobrança, medidor ou cliente", texto: (cobranca) => `#${cobranca.id} #${cobranca.idMedidor} ${cobranca.cliente}` }}
          resumo={(visivel) => <ResumoCobrancas cobrancas={visivel} />}
        />
      </Secao>

      <Dialogo
        descricao="Vale para as novas cobranças. Cada cobrança guarda a tarifa do momento em que foi criada."
        onFechar={() => setTarifaAberta(false)}
        open={tarifaAberta}
        size="lg"
        title="Alterar tarifa"
      >
        <SecaoTarifa
          atual={tarifaWeiPorWh}
          disabled={disabled}
          onSalvar={(wei) => {
            setTarifaAberta(false);
            onDefinirTarifa(wei);
          }}
        />
      </Dialogo>

      {retrato && <CobrancaEmLote acoes={acoes} disabled={disabled} onFechar={() => setLoteAberto(false)} open={loteAberto} retrato={retrato} />}
      <DialogoCobrancaUnica
        cobrancas={cobrancas}
        disabled={disabled}
        medidores={medidores}
        onFechar={() => setUnicaAberta(false)}
        onCriar={(...args) => {
          setUnicaAberta(false);
          onCriarCobranca(...args);
        }}
        open={unicaAberta}
        tarifaWeiPorWh={tarifaWeiPorWh}
      />
      <DialogoCancelarCobranca
        cobranca={alvoCancelamento}
        disabled={disabled}
        onFechar={() => setAlvoCancelamento(null)}
        onConfirmar={(idCobranca, motivo) => {
          setAlvoCancelamento(null);
          onCancelarCobranca(idCobranca, motivo);
        }}
      />
    </>
  );
}

const MAX_MOTIVO_CANCELAMENTO = 200;

// Cancelamento administrativo: não envolve ETH. O motivo vai só para o evento `CobrancaCancelada` (trilha de auditoria).
function DialogoCancelarCobranca({
  cobranca,
  disabled,
  onFechar,
  onConfirmar
}: {
  cobranca: Cobranca | null;
  disabled: boolean;
  onFechar: () => void;
  onConfirmar: (idCobranca: bigint, motivo: string) => void;
}) {
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState("");
  useEffect(() => { setMotivo(""); setErro(""); }, [cobranca?.id]);

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const aparado = motivo.trim();
    if (!cobranca) return;
    if (!aparado) return setErro("Informe o motivo do cancelamento.");
    onConfirmar(cobranca.id, aparado);
  }

  return (
    <Dialogo
      descricao="A cobrança continua no registro, marcada como cancelada, e o período volta a poder ser cobrado."
      rodape={
        <>
          <Botao onClick={onFechar} variante="fantasma">Voltar</Botao>
          <Botao disabled={disabled || !motivo.trim()} form="cancelar-cobranca" type="submit" variante="perigo">Confirmar cancelamento</Botao>
        </>
      }
      onFechar={onFechar}
      open={cobranca !== null}
      title={cobranca ? `Cancelar cobrança #${cobranca.id}` : "Cancelar cobrança"}
    >
      {cobranca && (
        <form className="pilha" id="cancelar-cobranca" onSubmit={enviar}>
          <ListaChaveValor
            itens={[
              { rotulo: "Medidor", value: `#${cobranca.idMedidor}` },
              { rotulo: "Cliente", value: cobranca.cliente, mono: true },
              { rotulo: "Período", value: `${formatarDia(cobranca.inicioPeriodo)} – ${formatarDia(cobranca.fimPeriodo)} (leituras ${cobranca.indiceLeituraInicial} a ${cobranca.indiceLeituraFinal})` },
              { rotulo: "Consumo", value: formatarKwh(cobranca.consumoWh) },
              { rotulo: "Valor", value: formatarValor(cobranca.valorWei) }
            ]}
          />
          <Aviso tom="alerta" title="Ação administrativa, sem reembolso">
            Só cobranças ainda não pagas podem ser canceladas, e nenhum valor é movimentado. Depois de confirmado, o cancelamento não
            pode ser desfeito: a cobrança não pode mais ser paga e o mesmo período pode receber uma nova cobrança corrigida.
          </Aviso>
          <Campo erro={erro || undefined} dica="O motivo fica gravado no registro, junto com o cancelamento." id="cancel-reason" rotulo="Motivo" required>
            <textarea
              maxLength={MAX_MOTIVO_CANCELAMENTO}
              onChange={(evento) => { setMotivo(evento.target.value); setErro(""); }}
              rows={3}
              value={motivo}
            />
          </Campo>
        </form>
      )}
    </Dialogo>
  );
}

function SecaoTarifa({ atual, disabled, onSalvar }: { atual: bigint; disabled: boolean; onSalvar: (wei: bigint) => void }) {
  const [valor, setValor] = useState(atual.toString());
  const [confirmando, setConfirmando] = useState(false);
  const [textoBrl, setTextoBrl] = useState(TARIFA_REFERENCIA_BRL_POR_KWH);
  const { cotacao, status } = useCotacaoEthBrl();
  useEffect(() => setValor(atual.toString()), [atual]);
  const valido = /^[0-9]+$/.test(valor) && BigInt(valor) > 0n;
  const erro = valor && !valido ? "Informe um número inteiro positivo, em wei por Wh." : undefined;
  const brlPorKwh = lerEntradaBrl(textoBrl);
  const erroBrl = textoBrl && !brlPorKwh ? "Informe um valor positivo, ex.: 0,98." : undefined;
  // Só converte com cotação atualizada; desatualizada ou ausente não gera sugestão.
  const podeConverter = brlPorKwh !== null && status === "atual" && cotacao !== null;

  return (
    <>
      <div className="tarifa-grade">
        <form
          aria-label="Converter tarifa em R$/kWh"
          className="tarifa-passo"
          onSubmit={(evento: FormEvent<HTMLFormElement>) => {
            evento.preventDefault();
            if (podeConverter) {
              setValor(brlPorKwhParaWeiPorWh(brlPorKwh, cotacao.precoBrlE8).toString());
              setConfirmando(false);
            }
          }}
        >
          <p className="tarifa-passo-titulo"><span aria-hidden>1</span>Calcular pela referência em reais</p>
          <div className="ui-campo-rotulo">
            <label htmlFor="tarifa-brl">Referência em R$/kWh<span className="ui-opcional"> opcional</span></label>
            <Dica rotulo="Referência em R$/kWh">Preço da energia em reais que você quer cobrar. Com a cotação ETH/BRL atual, o portal sugere a tarifa equivalente em wei/Wh.</Dica>
          </div>
          <div className="tarifa-controle">
            <span className={erroBrl ? "tarifa-entrada tarifa-entrada-invalido" : "tarifa-entrada"}>
              <span aria-hidden>R$</span>
              <input
                aria-describedby="tarifa-brl-dica"
                aria-invalid={Boolean(erroBrl) || undefined}
                id="tarifa-brl"
                inputMode="decimal"
                onChange={(evento) => setTextoBrl(evento.target.value)}
                value={textoBrl}
              />
              <span aria-hidden>/kWh</span>
            </span>
            <Botao disabled={!podeConverter} type="submit">Converter para wei/Wh</Botao>
          </div>
          {erroBrl && <small className="ui-campo-erro">{erroBrl}</small>}
          <small className="ui-campo-sugestao" id="tarifa-brl-dica">
            {status === "atual" ? "Usa a cotação atual e preenche o campo da etapa 2; nada é enviado até salvar." : "Conversão indisponível sem cotação ETH/BRL atualizada."}
          </small>
        </form>
        <form
          className="tarifa-passo"
          onSubmit={(evento: FormEvent<HTMLFormElement>) => {
            evento.preventDefault();
            if (valido) setConfirmando(true);
          }}
        >
          <p className="tarifa-passo-titulo"><span aria-hidden>2</span>Gravar no registro</p>
          <div className="ui-campo-rotulo">
            <label htmlFor="tarifa">Wei por Wh <span className="ui-obrigatorio" aria-hidden>*</span></label>
            <Dica rotulo="Wei por Wh">Wei é a menor fração do ETH: 1 ETH = 10¹⁸ wei. Cada cobrança vale consumo em Wh × esta tarifa e fica fixa ao ser emitida.</Dica>
          </div>
          <div className="tarifa-controle">
            <span className={erro ? "tarifa-entrada tarifa-entrada-largo tarifa-entrada-invalido" : "tarifa-entrada tarifa-entrada-largo"}>
              <input
                aria-describedby="tarifa-dica"
                aria-invalid={Boolean(erro) || undefined}
                id="tarifa"
                inputMode="numeric"
                onChange={(evento) => { setValor(evento.target.value.trim()); setConfirmando(false); }}
                required
                value={valor}
              />
              <span aria-hidden>wei/Wh</span>
            </span>
            {!confirmando && (
              <Botao disabled={disabled || !valido || BigInt(valor || "0") === atual} type="submit" variante="primario">Salvar tarifa</Botao>
            )}
          </div>
          {erro && <small className="ui-campo-erro">{erro}</small>}
          <small className="ui-campo-sugestao" id="tarifa-dica">
            Atual: {formatarWei(atual)} por Wh<EquivalenteBrl valorWei={atual * 1000n} unidade="/kWh" />
          </small>
          {confirmando && (
            <div className="tarifa-confirmar" role="group" aria-label="Confirmar nova tarifa">
              <span>Alterar a tarifa de {atual.toString()} para {valor} wei/Wh<EquivalenteBrl valorWei={BigInt(valor) * 1000n} unidade="/kWh" />?</span>
              <div className="tarifa-confirmar-acoes">
                <Botao onClick={() => setConfirmando(false)} size="sm" variante="fantasma">Cancelar</Botao>
                <Botao disabled={disabled} onClick={() => { setConfirmando(false); onSalvar(BigInt(valor)); }} size="sm" variante="primario">Confirmar</Botao>
              </div>
            </div>
          )}
        </form>
      </div>
      <p className="ui-apagado tarifa-nota">
        A cotação só sugere o valor: o registro guarda a tarifa em wei/Wh e cada cobrança fica fixa em wei ao ser emitida. Uma
        cotação nova muda o equivalente em R$, não a tarifa gravada.
      </p>
    </>
  );
}

const DIA = 86_400n;

// Opções derivadas das próprias cobranças carregadas: filtrar não consulta o contrato.
function filtrosCobranca(cobrancas: readonly Cobranca[], agora: bigint): Array<FiltroTabela<Cobranca>> {
  const unico = <T,>(valores: T[]) => [...new Set(valores)];
  const idsMedidores = unico(cobrancas.map((cobranca) => cobranca.idMedidor)).sort((a, b) => (a < b ? -1 : 1));
  const meses = unico([...cobrancas].sort((a, b) => (a.fimPeriodo > b.fimPeriodo ? -1 : 1)).map((cobranca) => formatarMesReferencia(cobranca.fimPeriodo)));
  const clientes = unico(cobrancas.map((cobranca) => cobranca.cliente.toLowerCase()));
  const venceEm = (cobranca: Cobranca, dias: bigint) => isCobrancaEmAberto(cobranca) && cobranca.vencimento >= agora && cobranca.vencimento <= agora + dias * DIA;
  return [
    {
      rotulo: "Status",
      opcoes: [{ value: "pendente", rotulo: "Em aberto" }, { value: "vencida", rotulo: "Vencidas" }, { value: "paga", rotulo: "Pagas" }, { value: "cancelada", rotulo: "Canceladas" }],
      predicado: (cobranca, valor) => estadoCobranca(cobranca, agora) === valor
    },
    {
      rotulo: "Medidor",
      opcoes: idsMedidores.map((id) => ({ value: id.toString(), rotulo: `#${id}` })),
      predicado: (cobranca, valor) => cobranca.idMedidor.toString() === valor
    },
    {
      rotulo: "Referência",
      opcoes: meses.map((mes) => ({ value: mes, rotulo: mes })),
      predicado: (cobranca, valor) => formatarMesReferencia(cobranca.fimPeriodo) === valor
    },
    {
      rotulo: "Cliente",
      opcoes: clientes.map((cliente) => ({ value: cliente, rotulo: formatarEndereco(cliente) })),
      predicado: (cobranca, valor) => cobranca.cliente.toLowerCase() === valor
    },
    {
      rotulo: "Vencimento",
      opcoes: [{ value: "7", rotulo: "Vence em até 7 dias" }, { value: "30", rotulo: "Vence em até 30 dias" }],
      predicado: (cobranca, valor) => venceEm(cobranca, BigInt(valor))
    }
  ];
}

function exportacaoCobrancas(agora: bigint): ExportacaoCsv<Cobranca> {
  return {
    nomeArquivo: "lumen-cobrancas",
    colunas: [
      { cabecalho: "Cobrança", value: (cobranca) => cobranca.id },
      { cabecalho: "Medidor", value: (cobranca) => cobranca.idMedidor },
      { cabecalho: "Cliente", value: (cobranca) => cobranca.cliente },
      { cabecalho: "Referência", value: (cobranca) => formatarMesReferencia(cobranca.fimPeriodo) },
      { cabecalho: "Início do período", value: (cobranca) => formatarDia(cobranca.inicioPeriodo) },
      { cabecalho: "Fim do período", value: (cobranca) => formatarDia(cobranca.fimPeriodo) },
      { cabecalho: "Consumo (kWh)", value: (cobranca) => decimalCsv(cobranca.consumoWh, 3) },
      { cabecalho: "Tarifa (wei/Wh)", value: (cobranca) => cobranca.tarifaWeiPorWh },
      { cabecalho: "Valor (ETH)", value: (cobranca) => decimalCsv(cobranca.valorWei, 18) },
      { cabecalho: "Valor (wei)", value: (cobranca) => cobranca.valorWei },
      { cabecalho: "Vencimento", value: (cobranca) => formatarDia(cobranca.vencimento) },
      { cabecalho: "Status", value: (cobranca) => rotulosEstadoCobranca[estadoCobranca(cobranca, agora)].rotulo },
      { cabecalho: "Pago em", value: (cobranca) => (cobranca.paga ? formatarData(cobranca.pagaEm) : "") }
    ]
  };
}

// Total = cobranças válidas (pagas + em aberto); canceladas aparecem só na contagem, sem valor.
function ResumoCobrancas({ cobrancas }: { cobrancas: readonly Cobranca[] }) {
  const valido = cobrancas.filter((cobranca) => !cobranca.cancelada);
  const total = valido.reduce((soma, cobranca) => soma + cobranca.valorWei, 0n);
  const aberto = cobrancas.filter(isCobrancaEmAberto);
  const totalAberto = aberto.reduce((soma, cobranca) => soma + cobranca.valorWei, 0n);
  const cancelada = cobrancas.length - valido.length;
  return (
    <>
      <strong>{cobrancas.length}</strong> {cobrancas.length === 1 ? "cobrança" : "cobranças"} · total <strong>{formatarValor(total)}</strong>
      {" "}· em aberto <strong>{formatarValor(totalAberto)}</strong> ({aberto.length})
      {cancelada > 0 && <> · {plural(cancelada, "cancelada", "canceladas")}, fora dos totais</>}
    </>
  );
}

function DialogoCobrancaUnica({
  open,
  medidores,
  cobrancas,
  tarifaWeiPorWh,
  disabled,
  onFechar,
  onCriar
}: {
  open: boolean;
  medidores: VisaoMedidor[];
  cobrancas: Cobranca[];
  tarifaWeiPorWh: bigint;
  disabled: boolean;
  onFechar: () => void;
  onCriar: (idMedidor: bigint, indiceInicial: bigint, indiceFinal: bigint, vencimento: bigint) => void;
}) {
  const [idMedidor, setIdMedidor] = useState("");
  const [valorMes, setValorMes] = useState("");
  const [textoVencimento, setTextoVencimento] = useState(vencimentoPadrao);
  const [erroFormulario, setErroFormulario] = useState("");
  const selecionado = medidores.find(({ medidor }) => medidor.id.toString() === idMedidor);
  const meses = selecionado ? opcoesMesReferencia([selecionado]) : [];
  const mes = meses.find((chave) => idMes(chave) === valorMes) ?? null;
  const plano = selecionado && mes ? planejarProximaCobranca(selecionado, cobrancas, tarifaWeiPorWh, mes) : null;

  function selecionarMedidor(valor: string) {
    const visao = medidores.find(({ medidor }) => medidor.id.toString() === valor);
    const sugerido = visao ? mesReferenciaPadrao([visao], cobrancas, tarifaWeiPorWh) : null;
    setIdMedidor(valor);
    setValorMes(sugerido ? idMes(sugerido) : "");
    setErroFormulario("");
  }

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const vence = lerVencimento(textoVencimento);
    if (!plano) return setErroFormulario("Selecione o medidor e o mês de referência.");
    if (!plano.elegivel) return setErroFormulario(rotulosInelegibilidade[plano.motivo!]);
    if (!vence.vencimento) return setErroFormulario(vence.erro ?? "");
    setErroFormulario("");
    onCriar(plano.idMedidor, plano.indiceInicial, plano.indiceFinal, vence.vencimento);
  }

  return (
    <Dialogo
      descricao="Escolha o medidor e o mês de referência. O período vai da última leitura já faturada até a última leitura do mês."
      rodape={
        <>
          <Botao onClick={onFechar} variante="fantasma">Cancelar</Botao>
          <Botao disabled={disabled || !plano?.elegivel} form="cobranca-individual" type="submit" variante="primario">Gerar cobrança</Botao>
        </>
      }
      onFechar={onFechar}
      open={open}
      size="lg"
      title="Cobrança individual"
    >
      <form className="pilha" id="cobranca-individual" onSubmit={enviar}>
        <div className="ui-formulario-grade">
          <Campo id="medidor-individual" rotulo="Medidor" required>
            <select onChange={(evento) => selecionarMedidor(evento.target.value)} value={idMedidor}>
              <option value="">Selecione…</option>
              {medidores.map(({ medidor }) => <option key={medidor.id.toString()} value={medidor.id.toString()}>Medidor #{medidor.id.toString()}</option>)}
            </select>
          </Campo>
          <Campo id="single-month" info="O medidor é cobrado da leitura final da última cobrança (ou da primeira leitura) até a última leitura deste mês." rotulo="Mês de referência" required>
            <select disabled={!selecionado} onChange={(evento) => { setValorMes(evento.target.value); setErroFormulario(""); }} value={valorMes}>
              {meses.length === 0 && <option value="">{selecionado ? "Sem leituras" : "Selecione o medidor"}</option>}
              {meses.map((chave) => <option key={idMes(chave)} value={idMes(chave)}>{formatarMesReferencia(chave)}</option>)}
            </select>
          </Campo>
          <Campo id="single-due" info="Data limite de pagamento mostrada ao cliente. Depois dela, a cobrança aparece como vencida." rotulo="Vencimento" required>
            <input onChange={(evento) => setTextoVencimento(evento.target.value)} type="datetime-local" value={textoVencimento} />
          </Campo>
        </div>
        {selecionado && <p className="ui-apagado">Cliente: {selecionado.cliente ?? "não associado"}</p>}
        {plano && plano.alertas.length > 0 && (
          <div className="selo-pilha">{plano.alertas.map((alerta) => <Selo key={alerta} tom="alerta">{rotulosAlerta[alerta]}</Selo>)}</div>
        )}
        {plano?.elegivel && <ResumoPlano plano={plano} />}
        {plano && !plano.elegivel && !erroFormulario && <p className="ui-campo-erro" role="alert">{rotulosInelegibilidade[plano.motivo!]}</p>}
        {erroFormulario && <p className="ui-campo-erro" role="alert">{erroFormulario}</p>}
      </form>
    </Dialogo>
  );
}

// Resumo no formato de fatura: leitura anterior | leitura atual | nº de dias | consumo | valor estimado.
function ResumoPlano({ plano }: { plano: PlanoCobranca }) {
  const { comeco, fim } = plano;
  if (!comeco || !fim || plano.valorEstimadoWei === null || plano.consumoWh === null) return null;
  return (
    <section aria-label="Resumo da cobrança" className="plano-resumo">
      <p><strong>Ref. {formatarMesReferencia(fim.timestamp)}</strong></p>
      <div className="ui-tabela-rolagem">
        <table className="ui-tabela">
          <thead>
            <tr><th>Leitura anterior</th><th>Leitura atual</th><th className="ui-alinhar-fim">Nº de dias</th><th className="ui-alinhar-fim">Consumo</th><th className="ui-alinhar-fim">Valor estimado</th></tr>
          </thead>
          <tbody>
            <tr>
              <td>{formatarDia(comeco.timestamp)}<small className="ui-brl">{formatarWh(comeco.energiaWh)}</small></td>
              <td>{formatarDia(fim.timestamp)}<small className="ui-brl">{formatarWh(fim.energiaWh)}</small></td>
              <td className="ui-alinhar-fim">{diasEntre(comeco.timestamp, fim.timestamp).toString()}</td>
              <td className="ui-alinhar-fim">{formatarKwh(plano.consumoWh)}</td>
              <td className="ui-alinhar-fim">{formatarValor(plano.valorEstimadoWei)}<EquivalenteBrl valorWei={plano.valorEstimadoWei} /></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
