import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { GuardaSessao } from "../auth/GuardaSessao";
import { ProvedorSessao } from "../auth/sessao";
import type { Perfil } from "../auth/permissoes";
import { instalarApiFalsa, payloadSessao, type RespostaFalsa, type RotaFalsa } from "./apiFalsa";

/** Monta uma tela dentro da sessão de um perfil, com a API simulada (rota ausente = teste falha). */
export function renderizarComo(role: Perfil, ui: ReactElement, rotas: Record<string, RotaFalsa | RespostaFalsa> = {}) {
  const falso = instalarApiFalsa({ "GET /v1/autenticacao/eu": { json: payloadSessao(role) }, ...rotas });
  render(<ProvedorSessao><GuardaSessao>{ui}</GuardaSessao></ProvedorSessao>);
  return falso;
}
