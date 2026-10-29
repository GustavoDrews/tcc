// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { problem, sessionPayload } from "../test/fakeApi";
import { renderAs } from "../test/renderAs";
import { Audit } from "./Audit";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ADMIN = sessionPayload("admin").user.id;

const event = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  occurredAt: "2026-10-29T12:00:00Z",
  actorUserId: ADMIN,
  eventType: "user.created",
  outcome: "success",
  targetType: "user",
  targetId: "alvo-1",
  requestId: `req-${id}`,
  ip: "10.0.0.7",
  userAgent: null,
  details: { role: "employee" },
  ...extra
});

const users = { "GET /v1/users": { json: [{ id: ADMIN, username: "admin.teste" }] } };

// As opções dos filtros repetem os textos das linhas: as consultas valem só dentro da tabela.
const table = async () => within(await screen.findByRole("table"));

describe("página de auditoria", () => {
  it("mostra os eventos com nome legível, resultado e o usuário que agiu", async () => {
    renderAs("admin", <Audit />, {
      ...users,
      "GET /v1/audit-events": { json: [event(2), event(1, { eventType: "authz.denied", outcome: "denied", actorUserId: null })] }
    });
    const rows = await table();
    expect(await rows.findByText("Usuário criado")).toBeTruthy();
    expect(rows.getByText("Acesso negado")).toBeTruthy();
    expect(rows.getByText("Negado")).toBeTruthy();
    expect(await rows.findByText("admin.teste")).toBeTruthy();
  });

  it("filtro de evento e de resultado é enviado à API (o servidor filtra)", async () => {
    const user = userEvent.setup();
    const fake = renderAs("admin", <Audit />, { ...users, "GET /v1/audit-events": { json: [] } });
    await (await table()).findByText("Nenhum evento com este filtro");
    await user.selectOptions(screen.getByLabelText("Evento"), "auth.login.failure");
    await user.selectOptions(screen.getByLabelText("Resultado"), "failure");
    await waitFor(() => {
      const last = fake.callsTo("GET", "/v1/audit-events").at(-1)!;
      expect(last.search.get("eventType")).toBe("auth.login.failure");
      expect(last.search.get("outcome")).toBe("failure");
    });
  });

  it("página cheia oferece eventos mais antigos pelo menor id; página curta não", async () => {
    const user = userEvent.setup();
    const full = Array.from({ length: 100 }, (_, index) => event(200 - index));
    const fake = renderAs("admin", <Audit />, {
      ...users,
      "GET /v1/audit-events": (request) => ({ json: request.search.get("beforeId") ? [event(100)] : full })
    });
    await user.click(await screen.findByRole("button", { name: "Carregar eventos mais antigos" }));
    await waitFor(() => expect(fake.callsTo("GET", "/v1/audit-events")).toHaveLength(2));
    expect(fake.callsTo("GET", "/v1/audit-events")[1].search.get("beforeId")).toBe("101");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Carregar eventos mais antigos" })).toBeNull());
  });

  it("detalhes abrem o conteúdo registrado, sem campos secretos porque a API não os guarda", async () => {
    const user = userEvent.setup();
    renderAs("admin", <Audit />, { ...users, "GET /v1/audit-events": { json: [event(5, { details: { role: "manager", permission: "wallets.manage" } })] } });
    await user.click(await screen.findByRole("button", { name: "Detalhes" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/wallets\.manage/)).toBeTruthy();
    expect(within(dialog).getByText("req-5")).toBeTruthy();
  });

  it("falha da API aparece como aviso", async () => {
    renderAs("admin", <Audit />, { ...users, "GET /v1/audit-events": problem(403, "forbidden", "Sem permissão para esta operação.") });
    expect(await screen.findByText("Não foi possível carregar a auditoria")).toBeTruthy();
    expect(screen.getByText("Seu perfil não tem permissão para esta operação.")).toBeTruthy();
  });
});
