// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { problem, sessionPayload } from "../test/fakeApi";
import { renderAs } from "../test/renderAs";
import { Users } from "./Users";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SELF = sessionPayload("admin").user.id;
const MARIA = "00000000-0000-0000-0000-0000000000a1";
const JOSE = "00000000-0000-0000-0000-0000000000a2";

const person = (id: string, username: string, extra: Record<string, unknown> = {}) => ({
  id,
  username,
  displayName: username.toUpperCase(),
  role: "employee",
  isActive: true,
  mustChangePassword: false,
  lastLoginAt: "2026-10-28T10:00:00Z",
  createdAt: "2026-10-01T10:00:00Z",
  createdBy: SELF,
  deactivatedAt: null,
  ...extra
});

const session = (id: string) => ({ id, createdAt: "2026-10-29T09:00:00Z", lastSeenAt: "2026-10-29T09:30:00Z", idleExpiresAt: "2026-10-29T10:00:00Z", ip: "10.0.0.7", userAgent: "Firefox" });

const baseRoutes = () => ({
  "GET /v1/users": { json: [person(SELF, "admin.teste", { role: "admin" }), person(MARIA, "maria"), person(JOSE, "jose", { isActive: false }), person("00000000-0000-0000-0000-0000000000a3", "ana", { mustChangePassword: true })] },
  [`GET /v1/users/${MARIA}/sessions`]: { json: [session("s1"), session("s2")] },
  [`GET /v1/users/${JOSE}/sessions`]: { json: [] },
  [`GET /v1/users/${SELF}/sessions`]: { json: [session("s0")] }
});

describe("página de usuários", () => {
  it("lista os usuários com perfil e estado", async () => {
    renderAs("admin", <Users />, baseRoutes());
    expect(await screen.findByText("MARIA")).toBeTruthy();
    expect(screen.getAllByText("Funcionário").length).toBeGreaterThan(0);
    expect(screen.getByText("Inativo")).toBeTruthy();
    expect(screen.getByText("Troca de senha pendente")).toBeTruthy();
  });

  it("cria o usuário e mostra a senha provisória uma única vez, só até o aviso ser fechado", async () => {
    const user = userEvent.setup();
    const fake = renderAs("admin", <Users />, {
      ...baseRoutes(),
      "POST /v1/users": { status: 201, json: { user: person("00000000-0000-0000-0000-0000000000b1", "carla", { role: "manager", mustChangePassword: true }), temporaryPassword: "Prov-Senha-9z" } }
    });
    await user.click(await screen.findByRole("button", { name: "Novo usuário" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Usuário/), "carla");
    await user.type(within(dialog).getByLabelText(/^Nome/), "Carla Souza");
    await user.selectOptions(within(dialog).getByLabelText(/Perfil/), "manager");
    await user.click(within(dialog).getByRole("button", { name: "Criar usuário" }));

    expect(await screen.findByText("Prov-Senha-9z")).toBeTruthy();
    expect(fake.callsTo("POST", "/v1/users")[0].body).toEqual({ username: "carla", displayName: "Carla Souza", role: "manager" });
    expect(fake.callsTo("POST", "/v1/users")[0].headers["X-CSRF-Token"]).toBe("csrf-de-teste");
    await waitFor(() => expect(fake.callsTo("GET", "/v1/users")).toHaveLength(2));

    await user.click(screen.getByRole("button", { name: "Fechar" }));
    expect(screen.queryByText("Prov-Senha-9z")).toBeNull();
  });

  it("recusa do servidor aparece no formulário e nenhuma senha é mostrada", async () => {
    const user = userEvent.setup();
    renderAs("admin", <Users />, { ...baseRoutes(), "POST /v1/users": problem(409, "username_taken", "Este usuário já existe.") });
    await user.click(await screen.findByRole("button", { name: "Novo usuário" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Usuário/), "maria");
    await user.type(within(dialog).getByLabelText(/^Nome/), "Outra Maria");
    await user.click(within(dialog).getByRole("button", { name: "Criar usuário" }));
    expect(await within(dialog).findByText("Este usuário já existe.")).toBeTruthy();
    expect(screen.queryByText(/Senha provisória de/)).toBeNull();
  });

  it("desativar pede confirmação e só então chama a API", async () => {
    const user = userEvent.setup();
    const fake = renderAs("admin", <Users />, { ...baseRoutes(), [`POST /v1/users/${MARIA}/deactivate`]: { json: person(MARIA, "maria", { isActive: false }) } });
    await user.click(await screen.findByText("MARIA"));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Desativar usuário" }));
    expect(fake.callsTo("POST", `/v1/users/${MARIA}/deactivate`)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Confirmar desativação" }));
    await waitFor(() => expect(fake.callsTo("POST", `/v1/users/${MARIA}/deactivate`)).toHaveLength(1));
  });

  it("usuário inativo pode ser reativado sem confirmação extra", async () => {
    const user = userEvent.setup();
    const fake = renderAs("admin", <Users />, { ...baseRoutes(), [`POST /v1/users/${JOSE}/reactivate`]: { json: person(JOSE, "jose") } });
    await user.click(await screen.findByText("JOSE"));
    await user.click(await screen.findByRole("button", { name: "Reativar usuário" }));
    await waitFor(() => expect(fake.callsTo("POST", `/v1/users/${JOSE}/reactivate`)).toHaveLength(1));
  });

  it("a própria conta não pode mudar de perfil nem se desativar", async () => {
    const user = userEvent.setup();
    renderAs("admin", <Users />, baseRoutes());
    await user.click(await screen.findByText("ADMIN.TESTE"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Esta é a sua conta/)).toBeTruthy();
    expect((within(dialog).getByRole("button", { name: "Desativar usuário" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(dialog).getByLabelText(/Perfil/) as HTMLSelectElement).disabled).toBe(true);
  });

  it("salvar envia só o que mudou", async () => {
    const user = userEvent.setup();
    const fake = renderAs("admin", <Users />, { ...baseRoutes(), [`PATCH /v1/users/${MARIA}`]: { json: person(MARIA, "maria", { role: "manager" }) } });
    await user.click(await screen.findByText("MARIA"));
    const dialog = await screen.findByRole("dialog");
    const save = within(dialog).getByRole("button", { name: "Salvar alterações" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.selectOptions(within(dialog).getByLabelText(/Perfil/), "manager");
    await user.click(save);
    await waitFor(() => expect(fake.callsTo("PATCH", `/v1/users/${MARIA}`)).toHaveLength(1));
    expect(fake.callsTo("PATCH", `/v1/users/${MARIA}`)[0].body).toEqual({ role: "manager" });
  });

  it("redefinir a senha gera outra provisória e mostra na lista, uma vez", async () => {
    const user = userEvent.setup();
    const fake = renderAs("admin", <Users />, { ...baseRoutes(), [`POST /v1/users/${MARIA}/reset-password`]: { json: { temporaryPassword: "Nova-Prov-77x" } } });
    await user.click(await screen.findByText("MARIA"));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Redefinir senha" }));
    await user.click(within(dialog).getByRole("button", { name: "Confirmar redefinição" }));
    expect(await screen.findByText("Nova-Prov-77x")).toBeTruthy();
    expect(fake.callsTo("POST", `/v1/users/${MARIA}/reset-password`)).toHaveLength(1);
  });

  it("lista as sessões ativas e revoga uma ou todas", async () => {
    const user = userEvent.setup();
    const fake = renderAs("admin", <Users />, {
      ...baseRoutes(),
      "DELETE /v1/sessions/s1": { status: 204 },
      [`DELETE /v1/users/${MARIA}/sessions`]: { json: { revoked: 2 } }
    });
    await user.click(await screen.findByText("MARIA"));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Sessões ativas (2)")).toBeTruthy();
    await user.click(within(dialog).getAllByRole("button", { name: "Revogar" })[0]);
    await waitFor(() => expect(fake.callsTo("DELETE", "/v1/sessions/s1")).toHaveLength(1));
    await user.click(await within(dialog).findByRole("button", { name: "Revogar todas as sessões" }));
    await waitFor(() => expect(fake.callsTo("DELETE", `/v1/users/${MARIA}/sessions`)).toHaveLength(1));
  });

  it("proteção do servidor (último administrador) aparece como mensagem, sem derrubar a tela", async () => {
    const user = userEvent.setup();
    renderAs("admin", <Users />, { ...baseRoutes(), [`POST /v1/users/${MARIA}/deactivate`]: problem(409, "last_admin", "Este é o último administrador ativo.") });
    await user.click(await screen.findByText("MARIA"));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Desativar usuário" }));
    await user.click(within(dialog).getByRole("button", { name: "Confirmar desativação" }));
    expect(await within(dialog).findByText("Este é o último administrador ativo.")).toBeTruthy();
  });
});
