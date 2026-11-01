import { useState, type FormEvent } from "react";
import { Plus, Users as UsersIcon } from "lucide-react";
import { Selo, Botao, BotaoCopiar, TabelaDados, Dialogo, EstadoVazio, Campo, ListaChaveValor, Aviso, CabecalhoPagina, Secao, type Coluna, Esqueleto } from "@tcc/ui";
import { formatarDataHora } from "../auth/formato";
import { rotulosPerfil, type Perfil } from "../auth/permissoes";
import { useSessao } from "../auth/sessao";
import { useDadosApi } from "../auth/useDadosApi";
import { classificarFalha } from "../blockchain/erros";

interface UsuarioAdministrador {
  id: string;
  usuario: string;
  nomeExibicao: string;
  perfil: Perfil;
  ativo: boolean;
  precisaTrocarSenha: boolean;
  ultimoLoginEm: string | null;
  criadoEm: string;
}

interface SessaoAdministrador {
  id: string;
  criadoEm: string;
  ultimoAcessoEm: string;
  expiraInatividadeEm: string;
  ip: string | null;
  userAgent: string | null;
}

const perfis: Perfil[] = ["funcionario", "gerente", "administrador"];

function seloEstado(usuario: UsuarioAdministrador) {
  if (!usuario.ativo) return <Selo tom="neutro">Inativo</Selo>;
  if (usuario.precisaTrocarSenha) return <Selo tom="alerta">Troca de senha pendente</Selo>;
  return <Selo tom="sucesso">Ativo</Selo>;
}

export function Usuarios() {
  const { estado } = useSessao();
  const proprio = estado.status === "autenticado" ? estado.usuario.id : "";
  const { dados, erro, carregando, recarregar } = useDadosApi<UsuarioAdministrador[]>("/v1/usuarios", { limite: 500 });
  const [criacaoAberta, setCriacaoAberta] = useState(false);
  const [idDetalhe, setIdDetalhe] = useState<string | null>(null);
  // A senha provisória só existe na resposta que a criou: fica na tela até o administrador fechar o aviso.
  const [segredo, setSegredo] = useState<{ usuario: string; senha: string } | null>(null);
  const usuarios = dados ?? [];
  const detalhe = usuarios.find((usuario) => usuario.id === idDetalhe) ?? null;

  const colunas: Array<Coluna<UsuarioAdministrador>> = [
    { chave: "nome", cabecalho: "Nome", renderizar: (usuario) => <strong>{usuario.nomeExibicao}</strong>, valorOrdenacao: (usuario) => usuario.nomeExibicao },
    { chave: "usuario", cabecalho: "Usuário", renderizar: (usuario) => <code>{usuario.usuario}</code>, valorOrdenacao: (usuario) => usuario.usuario },
    { chave: "perfil", cabecalho: "Perfil", renderizar: (usuario) => rotulosPerfil[usuario.perfil], valorOrdenacao: (usuario) => usuario.perfil },
    { chave: "estado", cabecalho: "Estado", renderizar: seloEstado, valorOrdenacao: (usuario) => (usuario.ativo ? 1 : 0) },
    { chave: "ultima", cabecalho: "Último acesso", prioridade: "baixo", renderizar: (usuario) => formatarDataHora(usuario.ultimoLoginEm), valorOrdenacao: (usuario) => usuario.ultimoLoginEm },
    { chave: "acoes", cabecalho: "", renderizar: (usuario) => <Botao onClick={() => setIdDetalhe(usuario.id)} size="sm" variante="fantasma">Gerenciar</Botao> }
  ];

  return (
    <>
      <CabecalhoPagina
        acoes={<Botao icone={<Plus aria-hidden size={16} />} onClick={() => setCriacaoAberta(true)} variante="primario">Novo usuário</Botao>}
        descricao="Quem acessa o portal e com qual perfil. A senha provisória é mostrada uma única vez, na criação ou na redefinição."
        title="Usuários"
      />
      {segredo && (
        <Aviso
          acao={<Botao onClick={() => setSegredo(null)} size="sm" variante="fantasma">Fechar</Botao>}
          title={`Senha provisória de ${segredo.usuario}`}
          tom="alerta"
        >
          <p>
            <code>{segredo.senha}</code> <BotaoCopiar rotulo="Copiar senha" value={segredo.senha} />
          </p>
          <p>Entregue por um canal seguro. Ela não será mostrada de novo e precisa ser trocada no primeiro acesso.</p>
        </Aviso>
      )}
      {erro && <Aviso title="Não foi possível carregar os usuários" tom="perigo">{erro}</Aviso>}
      <Secao esvaziar>
        <TabelaDados
          legenda="Usuários do portal"
          colunas={colunas}
          vazio={carregando ? <Esqueleto rotulo="Carregando usuários…" linhasTexto={4} /> : <EstadoVazio icone={<UsersIcon size={20} />} title="Nenhum usuário" />}
          ordenacaoInicial={{ chave: "nome", direcao: "asc" }}
          onCliqueLinha={(usuario) => setIdDetalhe(usuario.id)}
          chaveLinha={(usuario) => usuario.id}
          linhas={usuarios}
          busca={{ placeholder: "Buscar por nome ou usuário", texto: (usuario) => `${usuario.nomeExibicao} ${usuario.usuario}` }}
        />
      </Secao>
      <DialogoCriarUsuario
        onFechar={() => setCriacaoAberta(false)}
        onCriado={(usuario, senha) => { setCriacaoAberta(false); setSegredo({ usuario, senha }); recarregar(); }}
        open={criacaoAberta}
      />
      {detalhe && (
        <DetalheUsuario
          onAlterado={recarregar}
          onFechar={() => setIdDetalhe(null)}
          onSegredo={(senha) => { setIdDetalhe(null); setSegredo({ usuario: detalhe.usuario, senha }); }}
          proprio={detalhe.id === proprio}
          usuario={detalhe}
        />
      )}
    </>
  );
}

function DialogoCriarUsuario({ open, onFechar, onCriado }: { open: boolean; onFechar: () => void; onCriado: (usuario: string, senha: string) => void }) {
  const { api } = useSessao();
  const [usuario, setUsuario] = useState("");
  const [nomeExibicao, setNomeExibicao] = useState("");
  const [perfil, setPerfil] = useState<Perfil>("funcionario");
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    setSalvando(true);
    setErro("");
    try {
      const criado = await api.post<{ usuario: UsuarioAdministrador; senhaProvisoria: string }>("/v1/usuarios", { usuario, nomeExibicao, perfil });
      setUsuario("");
      setNomeExibicao("");
      setPerfil("funcionario");
      onCriado(criado.usuario.usuario, criado.senhaProvisoria);
    } catch (falha) {
      setErro(classificarFalha(falha).mensagem);
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Dialogo
      descricao="O servidor gera uma senha provisória; o usuário é obrigado a trocá-la no primeiro acesso."
      rodape={
        <>
          <Botao onClick={onFechar} variante="fantasma">Voltar</Botao>
          <Botao disabled={salvando || !usuario.trim() || !nomeExibicao.trim()} form="create-user" type="submit" variante="primario">Criar usuário</Botao>
        </>
      }
      onFechar={onFechar}
      open={open}
      title="Novo usuário"
    >
      <form className="pilha" id="create-user" onSubmit={(evento) => void enviar(evento)}>
        {erro && <Aviso tom="perigo">{erro}</Aviso>}
        <Campo dica="3 a 64 caracteres: letras minúsculas, dígitos, “.”, “_” ou “-”." id="new-username" rotulo="Usuário" required>
          <input autoComplete="off" onChange={(evento) => setUsuario(evento.target.value)} placeholder="ex.: maria.souza" value={usuario} />
        </Campo>
        <Campo id="new-display-name" rotulo="Nome" required>
          <input autoComplete="off" maxLength={120} onChange={(evento) => setNomeExibicao(evento.target.value)} value={nomeExibicao} />
        </Campo>
        <Campo id="new-role" info="Administrador: tudo, inclusive usuários, carteiras, tarifa e auditoria. Gerente: relatórios e correções (cancelar cobrança, ativar/desativar, regularizar violação, trocar cliente). Funcionário: cadastrar medidor, associar o primeiro cliente e gerar cobranças." rotulo="Perfil" required>
          <select onChange={(evento) => setPerfil(evento.target.value as Perfil)} value={perfil}>
            {perfis.map((valor) => <option key={valor} value={valor}>{rotulosPerfil[valor]}</option>)}
          </select>
        </Campo>
      </form>
    </Dialogo>
  );
}

function DetalheUsuario({ usuario, proprio, onFechar, onAlterado, onSegredo }: {
  usuario: UsuarioAdministrador;
  proprio: boolean;
  onFechar: () => void;
  onAlterado: () => void;
  onSegredo: (senha: string) => void;
}) {
  const { api } = useSessao();
  const sessoes = useDadosApi<SessaoAdministrador[]>(`/v1/usuarios/${usuario.id}/sessoes`);
  const [nomeExibicao, setNomeExibicao] = useState(usuario.nomeExibicao);
  const [perfil, setPerfil] = useState<Perfil>(usuario.perfil);
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [confirmar, setConfirmar] = useState<"" | "desativar" | "redefinir">("");

  async function executar(acao: () => Promise<void>) {
    setOcupado(true);
    setErro("");
    try {
      await acao();
    } catch (falha) {
      setErro(classificarFalha(falha).mensagem);
    } finally {
      setOcupado(false);
      setConfirmar("");
    }
  }

  const alterado = nomeExibicao.trim() !== usuario.nomeExibicao || perfil !== usuario.perfil;
  const salvar = () => executar(async () => {
    await api.patch(`/v1/usuarios/${usuario.id}`, {
      ...(nomeExibicao.trim() !== usuario.nomeExibicao ? { nomeExibicao: nomeExibicao.trim() } : {}),
      ...(perfil !== usuario.perfil ? { perfil } : {})
    });
    onAlterado();
    sessoes.recarregar();
  });
  const alternarAtivo = () => executar(async () => {
    await api.post(`/v1/usuarios/${usuario.id}/${usuario.ativo ? "desativar" : "reativar"}`);
    onAlterado();
    sessoes.recarregar();
  });
  const redefinirSenha = () => executar(async () => {
    const reset = await api.post<{ senhaProvisoria: string }>(`/v1/usuarios/${usuario.id}/redefinir-senha`);
    onAlterado();
    onSegredo(reset.senhaProvisoria);
  });
  const revogarTudo = () => executar(async () => {
    await api.delete(`/v1/usuarios/${usuario.id}/sessoes`);
    sessoes.recarregar();
  });
  const revogarUma = (id: string) => executar(async () => {
    await api.delete(`/v1/sessoes/${id}`);
    sessoes.recarregar();
  });

  return (
    <Dialogo descricao={seloEstado(usuario)} onFechar={onFechar} open size="lg" title={`${usuario.nomeExibicao} · ${usuario.usuario}`}>
      {erro && <Aviso tom="perigo">{erro}</Aviso>}
      {proprio && <Aviso tom="info">Esta é a sua conta: você não pode alterar o seu próprio perfil nem se desativar. Peça a outro administrador.</Aviso>}
      <ListaChaveValor
        itens={[
          { rotulo: "Perfil", value: rotulosPerfil[usuario.perfil] },
          { rotulo: "Último acesso", value: formatarDataHora(usuario.ultimoLoginEm) },
          { rotulo: "Criado em", value: formatarDataHora(usuario.criadoEm) }
        ]}
      />
      <form
        className="emlinha-formulario"
        onSubmit={(evento: FormEvent<HTMLFormElement>) => { evento.preventDefault(); void salvar(); }}
      >
        <Campo id={`display-name-${usuario.id}`} rotulo="Nome">
          <input maxLength={120} onChange={(evento) => setNomeExibicao(evento.target.value)} value={nomeExibicao} />
        </Campo>
        <Campo dica="Mudar o perfil encerra as sessões abertas do usuário." id={`role-${usuario.id}`} info="Administrador: tudo, inclusive usuários, carteiras, tarifa e auditoria. Gerente: relatórios e correções (cancelar cobrança, ativar/desativar, regularizar violação, trocar cliente). Funcionário: cadastrar medidor, associar o primeiro cliente e gerar cobranças." rotulo="Perfil">
          <select disabled={proprio} onChange={(evento) => setPerfil(evento.target.value as Perfil)} value={perfil}>
            {perfis.map((valor) => <option key={valor} value={valor}>{rotulosPerfil[valor]}</option>)}
          </select>
        </Campo>
        <Botao disabled={ocupado || !alterado || !nomeExibicao.trim()} type="submit">Salvar alterações</Botao>
      </form>

      <div className="detalhe-acoes">
        {confirmar === "desativar" ? (
          <div className="confirmar-emlinha" role="group" aria-label="Confirmar desativação">
            <span>Desativar {usuario.usuario}? As sessões abertas caem na hora.</span>
            <Botao onClick={() => setConfirmar("")} size="sm" variante="fantasma">Cancelar</Botao>
            <Botao disabled={ocupado} onClick={() => void alternarAtivo()} size="sm" variante="perigo">Confirmar desativação</Botao>
          </div>
        ) : usuario.ativo ? (
          <Botao disabled={ocupado || proprio} onClick={() => setConfirmar("desativar")} variante="perigo">Desativar usuário</Botao>
        ) : (
          <Botao disabled={ocupado} onClick={() => void alternarAtivo()}>Reativar usuário</Botao>
        )}
        {confirmar === "redefinir" ? (
          <div className="confirmar-emlinha" role="group" aria-label="Confirmar redefinição">
            <span>Gerar nova senha provisória? A atual deixa de valer e as sessões do usuário são encerradas.</span>
            <Botao onClick={() => setConfirmar("")} size="sm" variante="fantasma">Cancelar</Botao>
            <Botao disabled={ocupado} onClick={() => void redefinirSenha()} size="sm" variante="perigo">Confirmar redefinição</Botao>
          </div>
        ) : (
          <Botao disabled={ocupado} onClick={() => setConfirmar("redefinir")} variante="secundario">Redefinir senha</Botao>
        )}
      </div>

      <h3 className="subtitulo">Sessões ativas ({sessoes.dados?.length ?? 0})</h3>
      {sessoes.erro && <Aviso tom="perigo">{sessoes.erro}</Aviso>}
      {sessoes.dados && sessoes.dados.length === 0 ? (
        <p className="ui-apagado">Nenhuma sessão ativa.</p>
      ) : (
        <div className="ui-tabela-rolagem">
          <table className="ui-tabela ui-tabela-compacto">
            <thead><tr><th>Início</th><th>Última atividade</th><th>IP</th><th>Navegador</th><th /></tr></thead>
            <tbody>
              {(sessoes.dados ?? []).map((sessao) => (
                <tr key={sessao.id}>
                  <td className="ui-semquebra">{formatarDataHora(sessao.criadoEm)}</td>
                  <td className="ui-semquebra">{formatarDataHora(sessao.ultimoAcessoEm)}</td>
                  <td>{sessao.ip ?? "—"}</td>
                  <td className="ui-apagado">{sessao.userAgent ? sessao.userAgent.slice(0, 60) : "—"}</td>
                  <td><Botao disabled={ocupado} onClick={() => void revogarUma(sessao.id)} size="sm" variante="fantasma">Revogar</Botao></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(sessoes.dados?.length ?? 0) > 0 && (
        <Botao disabled={ocupado} onClick={() => void revogarTudo()} variante="secundario">Revogar todas as sessões</Botao>
      )}
    </Dialogo>
  );
}
