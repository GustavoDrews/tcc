import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { SessionGate } from "../auth/SessionGate";
import { SessionProvider } from "../auth/session";
import type { Role } from "../auth/permissions";
import { installFakeApi, sessionPayload, type FakeReply, type FakeRoute } from "./fakeApi";

/** Monta uma tela dentro da sessão de um perfil, com a API simulada (rota ausente = teste falha). */
export function renderAs(role: Role, ui: ReactElement, routes: Record<string, FakeRoute | FakeReply> = {}) {
  const fake = installFakeApi({ "GET /v1/auth/me": { json: sessionPayload(role) }, ...routes });
  render(<SessionProvider><SessionGate>{ui}</SessionGate></SessionProvider>);
  return fake;
}
