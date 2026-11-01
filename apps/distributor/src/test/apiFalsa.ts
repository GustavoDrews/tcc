import { vi } from "vitest";
import permissoesPerfis from "./permissoesPerfis.json";
import type { Perfil } from "../auth/permissoes";

export interface RequisicaoFalsa {
  metodo: string;
  caminho: string;
  corpo: unknown;
  cabecalhos: Record<string, string>;
  busca: URLSearchParams;
}

export interface RespostaFalsa {
  status?: number;
  json?: unknown;
}

export type RotaFalsa = (requisicao: RequisicaoFalsa) => RespostaFalsa | Promise<RespostaFalsa>;

/** Usuário de teste com as permissões que a API de verdade daria ao perfil (a cópia é conferida contra a API). */
export function payloadSessao(perfil: Perfil = "administrador", alteracoes: { usuario?: string; precisaTrocarSenha?: boolean; nomeExibicao?: string } = {}) {
  return {
    usuario: {
      id: `00000000-0000-0000-0000-${perfil === "administrador" ? "000000000001" : perfil === "gerente" ? "000000000002" : "000000000003"}`,
      usuario: alteracoes.usuario ?? `${perfil}.teste`,
      nomeExibicao: alteracoes.nomeExibicao ?? `Usuário ${perfil}`,
      perfil,
      precisaTrocarSenha: alteracoes.precisaTrocarSenha ?? false
    },
    permissoes: permissoesPerfis[perfil],
    tokenCsrf: "csrf-de-teste",
    expiraInatividadeEm: "2026-10-29T12:30:00Z",
    expiraEm: "2026-10-29T20:00:00Z"
  };
}

export function problema(status: number, codigo: string, mensagem: string, detalhes?: unknown) {
  return { status, json: { erro: { codigo, mensagem, idRequisicao: "req-test", ...(detalhes === undefined ? {} : { detalhes }) } } };
}

/**
 * Troca o `fetch` global por um roteador de teste. As chaves são "MÉTODO /caminho" (sem `/api`).
 * Rota ausente = o teste falha, para nenhuma chamada passar despercebida.
 */
export function instalarApiFalsa(rotas: Record<string, RotaFalsa | RespostaFalsa>) {
  const chamadas: RequisicaoFalsa[] = [];
  const buscaFalsa = vi.fn(async (entrada: RequestInfo | URL, iniciar?: RequestInit) => {
    const url = new URL(String(entrada), "http://localhost");
    const caminho = url.pathname.replace(/^\/api/, "");
    const metodo = (iniciar?.method ?? "GET").toUpperCase();
    const cabecalhos = Object.fromEntries(Object.entries((iniciar?.headers ?? {}) as Record<string, string>));
    const requisicao: RequisicaoFalsa = {
      metodo,
      caminho,
      corpo: iniciar?.body ? JSON.parse(String(iniciar.body)) : undefined,
      cabecalhos,
      busca: url.searchParams
    };
    chamadas.push(requisicao);
    const tratador = rotas[`${metodo} ${caminho}`];
    if (!tratador) throw new Error(`Chamada inesperada à API: ${metodo} ${caminho}`);
    const resposta = typeof tratador === "function" ? await tratador(requisicao) : tratador;
    const status = resposta.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(resposta.json ?? {}), {
      status,
      headers: { "Content-Type": "application/json" }
    });
  });
  vi.stubGlobal("fetch", buscaFalsa);
  return { chamadas, buscaFalsa, chamadasPara: (metodo: string, caminho: string) => chamadas.filter((chamada) => chamada.metodo === metodo && chamada.caminho === caminho) };
}
