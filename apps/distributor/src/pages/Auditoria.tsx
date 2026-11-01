import { useCallback, useEffect, useState } from "react";
import { ScrollText } from "lucide-react";
import { Selo, Botao, TabelaDados, Dialogo, EstadoVazio, Aviso, CabecalhoPagina, Secao, type Coluna, type Tom, Esqueleto } from "@tcc/ui";
import { formatarDataHora } from "../auth/formato";
import { useSessao } from "../auth/sessao";
import { useDadosApi } from "../auth/useDadosApi";
import { classificarFalha } from "../blockchain/erros";

interface EventoAuditoria {
  id: number;
  ocorridoEm: string;
  idUsuarioAtor: string | null;
  tipoEvento: string;
  resultado: "sucesso" | "negado" | "falha";
  tipoAlvo: string | null;
  idAlvo: string | null;
  idRequisicao: string | null;
  ip: string | null;
  detalhes: Record<string, unknown>;
}

interface NomeUsuario {
  id: string;
  usuario: string;
}

const TAMANHO_PAGINA = 100;

const rotulosEvento: Record<string, string> = {
  "autenticacao.login.sucesso": "Login realizado",
  "autenticacao.login.falha": "Login recusado",
  "autenticacao.login.bloqueado": "Login bloqueado (excesso de tentativas)",
  "autenticacao.logout": "Logout",
  "autenticacao.senha.alterada": "Senha trocada",
  "autenticacao.senha.falha_troca": "Troca de senha recusada",
  "autorizacao.negada": "Acesso negado",
  "inicializacao.administrador_criado": "Primeiro administrador criado",
  "governanca.confirmada": "Transação do owner registrada",
  "operacao.enviada": "Operação enviada à rede",
  "operacao.confirmada": "Operação confirmada",
  "operacao.falhou": "Operação falhou",
  "operacao.desconhecida": "Resultado da operação desconhecido",
  "sessao.revogada": "Sessão revogada",
  "usuario.criado": "Usuário criado",
  "usuario.desativado": "Usuário desativado",
  "usuario.senha_redefinida": "Senha redefinida",
  "usuario.reativado": "Usuário reativado",
  "usuario.sessoes_revogadas": "Sessões revogadas",
  "carteira.registrada": "Carteira cadastrada"
};

const rotulosResultado: Record<EventoAuditoria["resultado"], { rotulo: string; tom: Tom }> = {
  sucesso: { rotulo: "Sucesso", tom: "sucesso" },
  negado: { rotulo: "Negado", tom: "alerta" },
  falha: { rotulo: "Falha", tom: "perigo" }
};

export function Auditoria() {
  const { api } = useSessao();
  const usuarios = useDadosApi<NomeUsuario[]>("/v1/usuarios", { limite: 500 });
  const [tipoEvento, setTipoEvento] = useState("");
  const [resultado, setResultado] = useState("");
  const [eventos, setEventos] = useState<EventoAuditoria[]>([]);
  const [esgotado, setEsgotado] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  const [detalhe, setDetalhe] = useState<EventoAuditoria | null>(null);
  const nomes = new Map((usuarios.dados ?? []).map((usuario) => [usuario.id, usuario.usuario]));

  // `antesDoId` é a paginação da API: o menor id já recebido. Trocar o filtro recomeça do mais recente.
  const carregar = useCallback(async (antesDoId?: number, isAtual: () => boolean = () => true) => {
    setCarregando(true);
    setErro("");
    try {
      const pagina = await api.get<EventoAuditoria[]>("/v1/eventos-auditoria", {
        parametros: { tipoEvento: tipoEvento || undefined, resultado: resultado || undefined, antesDoId, limite: TAMANHO_PAGINA }
      });
      if (!isAtual()) return;
      setEventos((atual) => (antesDoId === undefined ? pagina : [...atual, ...pagina]));
      setEsgotado(pagina.length < TAMANHO_PAGINA);
    } catch (falha) {
      if (isAtual()) setErro(classificarFalha(falha).mensagem);
    } finally {
      if (isAtual()) setCarregando(false);
    }
  }, [api, tipoEvento, resultado]);

  useEffect(() => {
    let atual = true;
    void carregar(undefined, () => atual);
    return () => { atual = false; };
  }, [carregar]);

  const ator = (evento: EventoAuditoria) => (evento.idUsuarioAtor ? nomes.get(evento.idUsuarioAtor) ?? evento.idUsuarioAtor.slice(0, 8) : "—");
  const colunas: Array<Coluna<EventoAuditoria>> = [
    { chave: "quando", cabecalho: "Quando", renderizar: (evento) => <span className="ui-semquebra">{formatarDataHora(evento.ocorridoEm)}</span>, valorOrdenacao: (evento) => evento.id },
    { chave: "evento", cabecalho: "Evento", renderizar: (evento) => <span title={evento.tipoEvento}>{rotulosEvento[evento.tipoEvento] ?? evento.tipoEvento}</span>, valorOrdenacao: (evento) => evento.tipoEvento },
    { chave: "resultado", cabecalho: "Resultado", renderizar: (evento) => <Selo tom={rotulosResultado[evento.resultado].tom}>{rotulosResultado[evento.resultado].rotulo}</Selo>, valorOrdenacao: (evento) => evento.resultado },
    { chave: "ator", cabecalho: "Quem", renderizar: ator, valorOrdenacao: ator },
    { chave: "alvo", cabecalho: "Alvo", prioridade: "baixo", renderizar: (evento) => (evento.tipoAlvo ? `${evento.tipoAlvo} ${evento.idAlvo ?? ""}`.trim() : "—") },
    { chave: "ip", cabecalho: "IP", prioridade: "baixo", renderizar: (evento) => evento.ip ?? "—" },
    { chave: "detalhes", cabecalho: "", renderizar: (evento) => <Botao onClick={() => setDetalhe(evento)} size="sm" variante="fantasma">Detalhes</Botao> }
  ];

  return (
    <>
      <CabecalhoPagina
        descricao="Registro de acessos, mudanças de usuários e operações. Só se acrescenta: nenhuma linha é alterada ou apagada."
        title="Auditoria"
      />
      <div className="filtro-fileira">
        <div className="ui-campo">
          <label htmlFor="audit-event-type">Evento</label>
          <select id="audit-event-type" onChange={(evento) => setTipoEvento(evento.target.value)} value={tipoEvento}>
            <option value="">Todos</option>
            {Object.entries(rotulosEvento).map(([valor, rotulo]) => <option key={valor} value={valor}>{rotulo}</option>)}
          </select>
        </div>
        <div className="ui-campo">
          <label htmlFor="audit-outcome">Resultado</label>
          <select id="audit-outcome" onChange={(evento) => setResultado(evento.target.value)} value={resultado}>
            <option value="">Todos</option>
            {Object.entries(rotulosResultado).map(([valor, { rotulo }]) => <option key={valor} value={valor}>{rotulo}</option>)}
          </select>
        </div>
      </div>
      {erro && <Aviso title="Não foi possível carregar a auditoria" tom="perigo">{erro}</Aviso>}
      <Secao esvaziar>
        <TabelaDados
          legenda="Eventos de auditoria"
          colunas={colunas}
          vazio={carregando ? <Esqueleto rotulo="Carregando eventos…" linhasTexto={4} /> : <EstadoVazio icone={<ScrollText size={20} />} title="Nenhum evento com este filtro" />}
          ordenacaoInicial={{ chave: "quando", direcao: "desc" }}
          chaveLinha={(evento) => String(evento.id)}
          linhas={eventos}
          busca={{ placeholder: "Buscar na lista carregada", texto: (evento) => `${rotulosEvento[evento.tipoEvento] ?? evento.tipoEvento} ${ator(evento)} ${evento.idAlvo ?? ""} ${evento.ip ?? ""}` }}
        />
      </Secao>
      {!esgotado && eventos.length > 0 && (
        <Botao disabled={carregando} onClick={() => void carregar(eventos[eventos.length - 1].id)} variante="secundario">
          {carregando ? "Carregando…" : "Carregar eventos mais antigos"}
        </Botao>
      )}
      <Dialogo
        descricao={detalhe ? formatarDataHora(detalhe.ocorridoEm) : undefined}
        onFechar={() => setDetalhe(null)}
        open={detalhe !== null}
        size="lg"
        title={detalhe ? (rotulosEvento[detalhe.tipoEvento] ?? detalhe.tipoEvento) : "Evento"}
      >
        {detalhe && (
          <>
            <p className="ui-apagado">Código <code>{detalhe.tipoEvento}</code> · requisição <code>{detalhe.idRequisicao ?? "—"}</code></p>
            <pre className="auditoria-detalhes">{JSON.stringify(detalhe.detalhes, null, 2)}</pre>
          </>
        )}
      </Dialogo>
    </>
  );
}
