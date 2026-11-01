// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { problema, payloadSessao } from "../test/apiFalsa";
import { renderizarComo } from "../test/renderizarComo";
import { Usuarios } from "./Usuarios";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PROPRIO = payloadSessao("administrador").usuario.id;
const MARIA = "00000000-0000-0000-0000-0000000000a1";
const JOSE = "00000000-0000-0000-0000-0000000000a2";

const pessoa = (id: string, usuario: string, extra: Record<string, unknown> = {}) => ({
  id,
  usuario,
  nomeExibicao: usuario.toUpperCase(),
  perfil: "funcionario",
  ativo: true,
  precisaTrocarSenha: false,
  ultimoLoginEm: "2026-10-28T10:00:00Z",
  criadoEm: "2026-10-01T10:00:00Z",
  criadoPor: PROPRIO,
  desativadoEm: null,
  ...extra
});

const sessao = (id: string) => ({ id, criadoEm: "2026-10-29T09:00:00Z", ultimoAcessoEm: "2026-10-29T09:30:00Z", expiraInatividadeEm: "2026-10-29T10:00:00Z", ip: "10.0.0.7", userAgent: "Firefox" });

const rotasBase = () => ({
  "GET /v1/usuarios": { json: [pessoa(PROPRIO, "admin.teste", { perfil: "administrador" }), pessoa(MARIA, "maria"), pessoa(JOSE, "jose", { ativo: false }), pessoa("00000000-0000-0000-0000-0000000000a3", "ana", { precisaTrocarSenha: true })] },
  [`GET /v1/usuarios/${MARIA}/sessoes`]: { json: [sessao("s1"), sessao("s2")] },
  [`GET /v1/usuarios/${JOSE}/sessoes`]: { json: [] },
  [`GET /v1/usuarios/${PROPRIO}/sessoes`]: { json: [sessao("s0")] }
});

describe("página de usuários", () => {
  it("lista os usuários com perfil e estado", async () => {
    renderizarComo("administrador", <Usuarios />, rotasBase());
    expect(await screen.findByText("MARIA")).toBeTruthy();
    expect(screen.getAllByText("Funcionário").length).toBeGreaterThan(0);
    expect(screen.getByText("Inativo")).toBeTruthy();
    expect(screen.getByText("Troca de senha pendente")).toBeTruthy();
  });

  it("cria o usuário e mostra a senha provisória uma única vez, só até o aviso ser fechado", async () => {
    const usuario = userEvent.setup();
    const falso = renderizarComo("administrador", <Usuarios />, {
      ...rotasBase(),
      "POST /v1/usuarios": { status: 201, json: { usuario: pessoa("00000000-0000-0000-0000-0000000000b1", "carla", { perfil: "gerente", precisaTrocarSenha: true }), senhaProvisoria: "Prov-Senha-9z" } }
    });
    await usuario.click(await screen.findByRole("button", { name: "Novo usuário" }));
    const dialogo = screen.getByRole("dialog");
    await usuario.type(within(dialogo).getByLabelText(/Usuário/), "carla");
    await usuario.type(within(dialogo).getByLabelText(/^Nome/), "Carla Souza");
    await usuario.selectOptions(within(dialogo).getByLabelText(/Perfil/), "gerente");
    await usuario.click(within(dialogo).getByRole("button", { name: "Criar usuário" }));

    expect(await screen.findByText("Prov-Senha-9z")).toBeTruthy();
    expect(falso.chamadasPara("POST", "/v1/usuarios")[0].corpo).toEqual({ usuario: "carla", nomeExibicao: "Carla Souza", perfil: "gerente" });
    expect(falso.chamadasPara("POST", "/v1/usuarios")[0].cabecalhos["X-CSRF-Token"]).toBe("csrf-de-teste");
    await waitFor(() => expect(falso.chamadasPara("GET", "/v1/usuarios")).toHaveLength(2));

    await usuario.click(screen.getByRole("button", { name: "Fechar" }));
    expect(screen.queryByText("Prov-Senha-9z")).toBeNull();
  });

  it("recusa do servidor aparece no formulário e nenhuma senha é mostrada", async () => {
    const usuario = userEvent.setup();
    renderizarComo("administrador", <Usuarios />, { ...rotasBase(), "POST /v1/usuarios": problema(409, "usuario_em_uso", "Este usuário já existe.") });
    await usuario.click(await screen.findByRole("button", { name: "Novo usuário" }));
    const dialogo = screen.getByRole("dialog");
    await usuario.type(within(dialogo).getByLabelText(/Usuário/), "maria");
    await usuario.type(within(dialogo).getByLabelText(/^Nome/), "Outra Maria");
    await usuario.click(within(dialogo).getByRole("button", { name: "Criar usuário" }));
    expect(await within(dialogo).findByText("Este usuário já existe.")).toBeTruthy();
    expect(screen.queryByText(/Senha provisória de/)).toBeNull();
  });

  it("desativar pede confirmação e só então chama a API", async () => {
    const usuario = userEvent.setup();
    const falso = renderizarComo("administrador", <Usuarios />, { ...rotasBase(), [`POST /v1/usuarios/${MARIA}/desativar`]: { json: pessoa(MARIA, "maria", { ativo: false }) } });
    await usuario.click(await screen.findByText("MARIA"));
    const dialogo = await screen.findByRole("dialog");
    await usuario.click(within(dialogo).getByRole("button", { name: "Desativar usuário" }));
    expect(falso.chamadasPara("POST", `/v1/usuarios/${MARIA}/desativar`)).toHaveLength(0);
    await usuario.click(within(dialogo).getByRole("button", { name: "Confirmar desativação" }));
    await waitFor(() => expect(falso.chamadasPara("POST", `/v1/usuarios/${MARIA}/desativar`)).toHaveLength(1));
  });

  it("usuário inativo pode ser reativado sem confirmação extra", async () => {
    const usuario = userEvent.setup();
    const falso = renderizarComo("administrador", <Usuarios />, { ...rotasBase(), [`POST /v1/usuarios/${JOSE}/reativar`]: { json: pessoa(JOSE, "jose") } });
    await usuario.click(await screen.findByText("JOSE"));
    await usuario.click(await screen.findByRole("button", { name: "Reativar usuário" }));
    await waitFor(() => expect(falso.chamadasPara("POST", `/v1/usuarios/${JOSE}/reativar`)).toHaveLength(1));
  });

  it("a própria conta não pode mudar de perfil nem se desativar", async () => {
    const usuario = userEvent.setup();
    renderizarComo("administrador", <Usuarios />, rotasBase());
    await usuario.click(await screen.findByText("ADMIN.TESTE"));
    const dialogo = await screen.findByRole("dialog");
    expect(within(dialogo).getByText(/Esta é a sua conta/)).toBeTruthy();
    expect((within(dialogo).getByRole("button", { name: "Desativar usuário" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(dialogo).getByLabelText(/Perfil/) as HTMLSelectElement).disabled).toBe(true);
  });

  it("salvar envia só o que mudou", async () => {
    const usuario = userEvent.setup();
    const falso = renderizarComo("administrador", <Usuarios />, { ...rotasBase(), [`PATCH /v1/usuarios/${MARIA}`]: { json: pessoa(MARIA, "maria", { perfil: "gerente" }) } });
    await usuario.click(await screen.findByText("MARIA"));
    const dialogo = await screen.findByRole("dialog");
    const salvar = within(dialogo).getByRole("button", { name: "Salvar alterações" }) as HTMLButtonElement;
    expect(salvar.disabled).toBe(true);
    await usuario.selectOptions(within(dialogo).getByLabelText(/Perfil/), "gerente");
    await usuario.click(salvar);
    await waitFor(() => expect(falso.chamadasPara("PATCH", `/v1/usuarios/${MARIA}`)).toHaveLength(1));
    expect(falso.chamadasPara("PATCH", `/v1/usuarios/${MARIA}`)[0].corpo).toEqual({ perfil: "gerente" });
  });

  it("redefinir a senha gera outra provisória e mostra na lista, uma vez", async () => {
    const usuario = userEvent.setup();
    const falso = renderizarComo("administrador", <Usuarios />, { ...rotasBase(), [`POST /v1/usuarios/${MARIA}/redefinir-senha`]: { json: { senhaProvisoria: "Nova-Prov-77x" } } });
    await usuario.click(await screen.findByText("MARIA"));
    const dialogo = await screen.findByRole("dialog");
    await usuario.click(within(dialogo).getByRole("button", { name: "Redefinir senha" }));
    await usuario.click(within(dialogo).getByRole("button", { name: "Confirmar redefinição" }));
    expect(await screen.findByText("Nova-Prov-77x")).toBeTruthy();
    expect(falso.chamadasPara("POST", `/v1/usuarios/${MARIA}/redefinir-senha`)).toHaveLength(1);
  });

  it("lista as sessões ativas e revoga uma ou todas", async () => {
    const usuario = userEvent.setup();
    const falso = renderizarComo("administrador", <Usuarios />, {
      ...rotasBase(),
      "DELETE /v1/sessoes/s1": { status: 204 },
      [`DELETE /v1/usuarios/${MARIA}/sessoes`]: { json: { revogadas: 2 } }
    });
    await usuario.click(await screen.findByText("MARIA"));
    const dialogo = await screen.findByRole("dialog");
    expect(await within(dialogo).findByText("Sessões ativas (2)")).toBeTruthy();
    await usuario.click(within(dialogo).getAllByRole("button", { name: "Revogar" })[0]);
    await waitFor(() => expect(falso.chamadasPara("DELETE", "/v1/sessoes/s1")).toHaveLength(1));
    await usuario.click(await within(dialogo).findByRole("button", { name: "Revogar todas as sessões" }));
    await waitFor(() => expect(falso.chamadasPara("DELETE", `/v1/usuarios/${MARIA}/sessoes`)).toHaveLength(1));
  });

  it("proteção do servidor (último administrador) aparece como mensagem, sem derrubar a tela", async () => {
    const usuario = userEvent.setup();
    renderizarComo("administrador", <Usuarios />, { ...rotasBase(), [`POST /v1/usuarios/${MARIA}/desativar`]: problema(409, "ultimo_administrador", "Este é o último administrador ativo.") });
    await usuario.click(await screen.findByText("MARIA"));
    const dialogo = await screen.findByRole("dialog");
    await usuario.click(within(dialogo).getByRole("button", { name: "Desativar usuário" }));
    await usuario.click(within(dialogo).getByRole("button", { name: "Confirmar desativação" }));
    expect(await within(dialogo).findByText("Este é o último administrador ativo.")).toBeTruthy();
  });
});
