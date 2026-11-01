import { useCallback, useEffect, useState } from "react";
import { History } from "lucide-react";
import { Selo, Botao, BotaoCopiar, TabelaDados, EstadoVazio, Aviso, CabecalhoPagina, Secao, formatarEndereco, type Coluna, type Tom, Esqueleto } from "@tcc/ui";
import { formatarDataHora } from "../auth/formato";
import { PERMISSOES } from "../auth/permissoes";
import { useSessao } from "../auth/sessao";
import { classificarFalha } from "../blockchain/erros";

type EstadoOperacao = "pendente" | "enviada" | "confirmada" | "falhou" | "desconhecida";

interface Operacao {
  id: string;
  tipo: string;
  estado: EstadoOperacao;
  usuarioSolicitante: string;
  parametros: Record<string, unknown>;
  hashTransacao: string | null;
  numeroBloco: number | null;
  resultado: Record<string, unknown> | null;
  codigoErro: string | null;
  mensagemErro: string | null;
  criadoEm: string;
}

const TAMANHO_PAGINA = 50;

const rotulosTipo: Record<string, string> = {
  registrar_medidor: "Cadastro de medidor",
  set_cliente_medidor: "Associação de cliente",
  propor_cliente_medidor: "Proposta de troca de cliente",
  aplicar_troca_cliente: "Troca de cliente aplicada",
  cancelar_troca_cliente: "Troca de cliente cancelada",
  ativar_medidor: "Ativação de medidor",
  desativar_medidor: "Desativação de medidor",
  set_versao_firmware: "Versão do firmware informada",
  regularizar_violacao: "Regularização de violação",
  criar_cobranca: "Cobrança criada",
  cancelar_cobranca: "Cobrança cancelada",
  set_tarifa: "Tarifa alterada",
  autorizar_operador: "Operador autorizado",
  revogar_operador: "Operador revogado"
};

const rotulosEstado: Record<EstadoOperacao, { rotulo: string; tom: Tom }> = {
  pendente: { rotulo: "Pendente", tom: "neutro" },
  enviada: { rotulo: "Enviada", tom: "info" },
  confirmada: { rotulo: "Confirmada", tom: "sucesso" },
  falhou: { rotulo: "Falhou", tom: "perigo" },
  desconhecida: { rotulo: "Resultado desconhecido", tom: "alerta" }
};

function descrever(operacao: Operacao): string {
  const { parametros, resultado } = operacao;
  const medidor = parametros.idMedidor !== undefined ? `medidor #${String(parametros.idMedidor)}` : "";
  switch (operacao.tipo) {
    case "registrar_medidor":
      return `${String(parametros.idDispositivo)}${resultado?.idMedidor !== undefined ? ` → medidor #${String(resultado.idMedidor)}` : ""}`;
    case "criar_cobranca":
      return `${medidor}, leituras ${String(parametros.indiceLeituraInicial)} a ${String(parametros.indiceLeituraFinal)}${resultado?.idCobranca !== undefined ? ` → cobrança #${String(resultado.idCobranca)}` : ""}`;
    case "cancelar_cobranca":
      return `cobrança #${String(parametros.idCobranca)}`;
    case "set_tarifa":
      return `${String(parametros.weiPorWh)} wei por Wh`;
    case "autorizar_operador":
    case "revogar_operador":
      return formatarEndereco(String(parametros.address));
    default:
      return medidor;
  }
}

export function Operacoes() {
  const { api, pode } = useSessao();
  const [tipo, setTipo] = useState("");
  const [estado, setEstado] = useState("");
  const [operacoes, setOperacoes] = useState<Operacao[]>([]);
  const [esgotado, setEsgotado] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  const [conferindo, setConferindo] = useState<string | null>(null);
  const todos = pode(PERMISSOES.operacoesLerTodas);

  // `antes` é a paginação da API (instante da última linha recebida). Trocar o filtro recomeça do mais recente.
  const carregar = useCallback(async (antes?: string, isAtual: () => boolean = () => true) => {
    setCarregando(true);
    setErro("");
    try {
      const pagina = await api.get<Operacao[]>("/v1/operacoes", { parametros: { tipo: tipo || undefined, estado: estado || undefined, antes, limite: TAMANHO_PAGINA } });
      if (!isAtual()) return;
      setOperacoes((atual) => (antes === undefined ? pagina : [...atual, ...pagina]));
      setEsgotado(pagina.length < TAMANHO_PAGINA);
    } catch (falha) {
      if (isAtual()) setErro(classificarFalha(falha).mensagem);
    } finally {
      if (isAtual()) setCarregando(false);
    }
  }, [api, tipo, estado]);

  useEffect(() => {
    let atual = true;
    void carregar(undefined, () => atual);
    return () => { atual = false; };
  }, [carregar]);

  // Consultar uma operação em aberto faz a API conferir a rede antes de responder (sem reenviar nada).
  async function reconferir(id: string) {
    setConferindo(id);
    setErro("");
    try {
      const recente = await api.get<Operacao>(`/v1/operacoes/${id}`);
      setOperacoes((atual) => atual.map((operacao) => (operacao.id === id ? recente : operacao)));
    } catch (falha) {
      setErro(classificarFalha(falha).mensagem);
    } finally {
      setConferindo(null);
    }
  }

  const colunas: Array<Coluna<Operacao>> = [
    { chave: "quando", cabecalho: "Quando", renderizar: (operacao) => <span className="ui-semquebra">{formatarDataHora(operacao.criadoEm)}</span>, valorOrdenacao: (operacao) => operacao.criadoEm },
    { chave: "tipo", cabecalho: "Operação", renderizar: (operacao) => rotulosTipo[operacao.tipo] ?? operacao.tipo, valorOrdenacao: (operacao) => operacao.tipo },
    ...(todos ? [{ chave: "solicitante", cabecalho: "Solicitante", renderizar: (operacao: Operacao) => <code>{operacao.usuarioSolicitante}</code>, valorOrdenacao: (operacao: Operacao) => operacao.usuarioSolicitante }] : []),
    { chave: "detalhe", cabecalho: "Detalhe", prioridade: "baixo", renderizar: (operacao) => (
      <>
        {descrever(operacao)}
        {operacao.estado === "falhou" && <div className="ui-campo-erro">{operacao.mensagemErro ?? operacao.codigoErro}</div>}
      </>
    ) },
    { chave: "estado", cabecalho: "Estado", info: "Pendente: ainda não enviada. Enviada: aguardando o registro. Confirmada: gravada. Falhou: recusada ou descartada; repita a operação. Resultado desconhecido: enviada sem confirmação; o portal volta a conferir sem enviar de novo.", renderizar: (operacao) => <Selo tom={rotulosEstado[operacao.estado].tom}>{rotulosEstado[operacao.estado].rotulo}</Selo>, valorOrdenacao: (operacao) => operacao.estado },
    { chave: "tx", cabecalho: "Transação", renderizar: (operacao) => operacao.hashTransacao
      ? <><code title={operacao.hashTransacao}>{formatarEndereco(operacao.hashTransacao)}</code> <BotaoCopiar rotulo="Copiar código da transação" value={operacao.hashTransacao} /></>
      : <span className="ui-apagado">—</span> },
    { chave: "acoes", cabecalho: "", renderizar: (operacao) => ["pendente", "enviada", "desconhecida"].includes(operacao.estado) && (
      <Botao disabled={conferindo === operacao.id} onClick={() => void reconferir(operacao.id)} size="sm" variante="fantasma">
        {conferindo === operacao.id ? "Conferindo…" : "Conferir na rede"}
      </Botao>
    ) }
  ];

  return (
    <>
      <CabecalhoPagina
        descricao={todos
          ? "Quem pediu cada operação, o que foi pedido e a transação correspondente."
          : "As operações que você pediu, com o resultado e a transação correspondente."}
        title="Operações"
      />
      <div className="filtro-fileira">
        <div className="ui-campo">
          <label htmlFor="operations-kind">Operação</label>
          <select id="operations-kind" onChange={(evento) => setTipo(evento.target.value)} value={tipo}>
            <option value="">Todas</option>
            {Object.entries(rotulosTipo).map(([valor, rotulo]) => <option key={valor} value={valor}>{rotulo}</option>)}
          </select>
        </div>
        <div className="ui-campo">
          <label htmlFor="operations-state">Estado</label>
          <select id="operations-state" onChange={(evento) => setEstado(evento.target.value)} value={estado}>
            <option value="">Todos</option>
            {Object.entries(rotulosEstado).map(([valor, { rotulo }]) => <option key={valor} value={valor}>{rotulo}</option>)}
          </select>
        </div>
      </div>
      {erro && <Aviso title="Não foi possível carregar as operações" tom="perigo">{erro}</Aviso>}
      <Secao esvaziar>
        <TabelaDados
          legenda="Operações pedidas pelo portal"
          colunas={colunas}
          vazio={carregando ? <Esqueleto rotulo="Carregando operações…" linhasTexto={4} /> : <EstadoVazio icone={<History size={20} />} title="Nenhuma operação com este filtro" />}
          ordenacaoInicial={{ chave: "quando", direcao: "desc" }}
          chaveLinha={(operacao) => operacao.id}
          linhas={operacoes}
        />
      </Secao>
      {!esgotado && operacoes.length > 0 && (
        <Botao disabled={carregando} onClick={() => void carregar(operacoes[operacoes.length - 1].criadoEm)} variante="secundario">
          {carregando ? "Carregando…" : "Carregar operações mais antigas"}
        </Botao>
      )}
    </>
  );
}
