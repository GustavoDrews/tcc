import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { criarClienteApi, type ClienteApi } from "./api";
import type { Permissao, Perfil } from "./permissoes";

export interface UsuarioSessao {
  id: string;
  usuario: string;
  nomeExibicao: string;
  perfil: Perfil;
  precisaTrocarSenha: boolean;
}

interface PayloadSessao {
  usuario: UsuarioSessao;
  permissoes: string[];
  tokenCsrf: string;
}

export type EstadoSessao =
  | { status: "carregando" }
  | { status: "anonimo"; aviso?: "expirado" | "saiu" }
  | { status: "autenticado"; usuario: UsuarioSessao; permissoes: ReadonlySet<string> };

interface ValorContextoSessao {
  estado: EstadoSessao;
  api: ClienteApi;
  entrar: (usuario: string, senha: string) => Promise<void>;
  sair: () => Promise<void>;
  trocarSenha: (senhaAtual: string, novaSenha: string) => Promise<void>;
  pode: (permissao: Permissao) => boolean;
  podeAlgum: (...permissoes: Permissao[]) => boolean;
}

const ContextoSessao = createContext<ValorContextoSessao | null>(null);

export const URL_BASE_API: string = import.meta.env.VITE_URL_BASE_API ?? "/api";

function autenticado(payload: PayloadSessao): EstadoSessao {
  return { status: "autenticado", usuario: payload.usuario, permissoes: new Set(payload.permissoes) };
}

export function ProvedorSessao({ children, urlBase = URL_BASE_API, implementacaoBusca }: { children: ReactNode; urlBase?: string; implementacaoBusca?: typeof fetch }) {
  const [estado, setEstado] = useState<EstadoSessao>({ status: "carregando" });
  const csrf = useRef<string | null>(null);

  const api = useMemo(
    () => criarClienteApi({
      urlBase,
      implementacaoBusca,
      getTokenCsrf: () => csrf.current,
      // Sessão que expirou ou foi revogada no servidor: volta ao entrar com um aviso.
      onNaoAutenticado: () => {
        csrf.current = null;
        setEstado((atual) => (atual.status === "autenticado" ? { status: "anonimo", aviso: "expirado" } : atual));
      }
    }),
    [urlBase, implementacaoBusca]
  );

  const aplicar = useCallback((payload: PayloadSessao) => {
    csrf.current = payload.tokenCsrf;
    setEstado(autenticado(payload));
  }, []);

  useEffect(() => {
    let cancelada = false;
    api.get<PayloadSessao>("/v1/autenticacao/eu", { handleNaoAutenticado: false })
      .then((payload) => { if (!cancelada) aplicar(payload); })
      .catch(() => { if (!cancelada) setEstado({ status: "anonimo" }); });
    return () => { cancelada = true; };
  }, [api, aplicar]);

  const entrar = useCallback(async (usuario: string, senha: string) => {
    aplicar(await api.post<PayloadSessao>("/v1/autenticacao/entrar", { usuario, senha }, { handleNaoAutenticado: false }));
  }, [api, aplicar]);

  const sair = useCallback(async () => {
    try {
      await api.post("/v1/autenticacao/sair");
    } catch {
      // Mesmo sem resposta do servidor, a interface sai: o cookie expira sozinho no prazo da sessão.
    }
    csrf.current = null;
    setEstado({ status: "anonimo", aviso: "saiu" });
  }, [api]);

  const trocarSenha = useCallback(async (senhaAtual: string, novaSenha: string) => {
    await api.post("/v1/autenticacao/trocar-senha", { senhaAtual, novaSenha });
    aplicar(await api.get<PayloadSessao>("/v1/autenticacao/eu", { handleNaoAutenticado: false }));
  }, [api, aplicar]);

  const valor = useMemo<ValorContextoSessao>(() => {
    const tem = (permissao: Permissao) => estado.status === "autenticado" && estado.permissoes.has(permissao);
    return {
      estado,
      api,
      entrar,
      sair,
      trocarSenha,
      pode: tem,
      podeAlgum: (...permissoes) => permissoes.some(tem)
    };
  }, [estado, api, entrar, sair, trocarSenha]);

  return <ContextoSessao.Provider value={valor}>{children}</ContextoSessao.Provider>;
}

export function useSessao(): ValorContextoSessao {
  const valor = useContext(ContextoSessao);
  if (!valor) throw new Error("useSessao precisa estar dentro de <ProvedorSessao>.");
  return valor;
}
