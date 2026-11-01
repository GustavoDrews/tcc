// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { problema, payloadSessao } from "../test/apiFalsa";
import { renderizarComo } from "../test/renderizarComo";
import { Auditoria } from "./Auditoria";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ADMINISTRADOR = payloadSessao("administrador").usuario.id;

const evento = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  ocorridoEm: "2026-10-29T12:00:00Z",
  idUsuarioAtor: ADMINISTRADOR,
  tipoEvento: "usuario.criado",
  resultado: "sucesso",
  tipoAlvo: "user",
  idAlvo: "alvo-1",
  idRequisicao: `req-${id}`,
  ip: "10.0.0.7",
  userAgent: null,
  detalhes: { perfil: "funcionario" },
  ...extra
});

const usuarios = { "GET /v1/usuarios": { json: [{ id: ADMINISTRADOR, usuario: "admin.teste" }] } };

// As opções dos filtros repetem os textos das linhas: as consultas valem só dentro da tabela.
const tabela = async () => within(await screen.findByRole("table"));

describe("página de auditoria", () => {
  it("mostra os eventos com nome legível, resultado e o usuário que agiu", async () => {
    renderizarComo("administrador", <Auditoria />, {
      ...usuarios,
      "GET /v1/eventos-auditoria": { json: [evento(2), evento(1, { tipoEvento: "autorizacao.negada", resultado: "negado", idUsuarioAtor: null })] }
    });
    const linhas = await tabela();
    expect(await linhas.findByText("Usuário criado")).toBeTruthy();
    expect(linhas.getByText("Acesso negado")).toBeTruthy();
    expect(linhas.getByText("Negado")).toBeTruthy();
    expect(await linhas.findByText("admin.teste")).toBeTruthy();
  });

  it("filtro de evento e de resultado é enviado à API (o servidor filtra)", async () => {
    const usuario = userEvent.setup();
    const falso = renderizarComo("administrador", <Auditoria />, { ...usuarios, "GET /v1/eventos-auditoria": { json: [] } });
    await (await tabela()).findByText("Nenhum evento com este filtro");
    await usuario.selectOptions(screen.getByLabelText("Evento"), "autenticacao.login.falha");
    await usuario.selectOptions(screen.getByLabelText("Resultado"), "falha");
    await waitFor(() => {
      const ultimo = falso.chamadasPara("GET", "/v1/eventos-auditoria").at(-1)!;
      expect(ultimo.busca.get("tipoEvento")).toBe("autenticacao.login.falha");
      expect(ultimo.busca.get("resultado")).toBe("falha");
    });
  });

  it("página cheia oferece eventos mais antigos pelo menor id; página curta não", async () => {
    const usuario = userEvent.setup();
    const cheio = Array.from({ length: 100 }, (_, indice) => evento(200 - indice));
    const falso = renderizarComo("administrador", <Auditoria />, {
      ...usuarios,
      "GET /v1/eventos-auditoria": (requisicao) => ({ json: requisicao.busca.get("antesDoId") ? [evento(100)] : cheio })
    });
    await usuario.click(await screen.findByRole("button", { name: "Carregar eventos mais antigos" }));
    await waitFor(() => expect(falso.chamadasPara("GET", "/v1/eventos-auditoria")).toHaveLength(2));
    expect(falso.chamadasPara("GET", "/v1/eventos-auditoria")[1].busca.get("antesDoId")).toBe("101");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Carregar eventos mais antigos" })).toBeNull());
  });

  it("detalhes abrem o conteúdo registrado, sem campos secretos porque a API não os guarda", async () => {
    const usuario = userEvent.setup();
    renderizarComo("administrador", <Auditoria />, { ...usuarios, "GET /v1/eventos-auditoria": { json: [evento(5, { detalhes: { perfil: "gerente", permissao: "carteiras.gerenciar" } })] } });
    await usuario.click(await screen.findByRole("button", { name: "Detalhes" }));
    const dialogo = await screen.findByRole("dialog");
    expect(within(dialogo).getByText(/carteiras\.gerenciar/)).toBeTruthy();
    expect(within(dialogo).getByText("req-5")).toBeTruthy();
  });

  it("falha da API aparece como aviso", async () => {
    renderizarComo("administrador", <Auditoria />, { ...usuarios, "GET /v1/eventos-auditoria": problema(403, "proibido", "Sem permissão para esta operação.") });
    expect(await screen.findByText("Não foi possível carregar a auditoria")).toBeTruthy();
    expect(screen.getByText("Seu perfil não tem permissão para esta operação.")).toBeTruthy();
  });
});
