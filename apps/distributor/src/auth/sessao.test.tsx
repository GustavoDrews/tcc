// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { instalarApiFalsa, problema, payloadSessao } from "../test/apiFalsa";
import { PERMISSOES } from "./permissoes";
import { ProvedorSessao, useSessao } from "./sessao";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Sonda() {
  const { estado, pode, podeAlgum, entrar, sair, api } = useSessao();
  return (
    <div>
      <span data-testid="status">{estado.status}{estado.status === "anonimo" && estado.aviso ? `:${estado.aviso}` : ""}</span>
      {estado.status === "autenticado" && (
        <>
          <span data-testid="user">{estado.usuario.usuario}</span>
          <span data-testid="register">{String(pode(PERMISSOES.medidoresRegistrar))}</span>
          <span data-testid="users">{String(pode(PERMISSOES.usuariosGerenciar))}</span>
          <span data-testid="any">{String(podeAlgum(PERMISSOES.usuariosGerenciar, PERMISSOES.cobrancasCriar))}</span>
        </>
      )}
      <button onClick={() => void entrar("maria", "senha-bem-longa-123").catch(() => undefined)}>entrar</button>
      <button onClick={() => void sair()}>sair</button>
      <button onClick={() => void api.get("/v1/usuarios").catch(() => undefined)}>consultar</button>
    </div>
  );
}

const montar = () => render(<ProvedorSessao><Sonda /></ProvedorSessao>);

describe("sessão do portal", () => {
  it("restaura a sessão existente e expõe as permissões que o servidor devolveu", async () => {
    instalarApiFalsa({ "GET /v1/autenticacao/eu": { json: payloadSessao("funcionario") } });
    montar();
    expect(screen.getByTestId("status").textContent).toBe("carregando");
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("autenticado"));
    expect(screen.getByTestId("register").textContent).toBe("true");
    expect(screen.getByTestId("users").textContent).toBe("false");
    expect(screen.getByTestId("any").textContent).toBe("true");
  });

  it("sem sessão no servidor fica anônimo, e qualquer falha na verificação também", async () => {
    instalarApiFalsa({ "GET /v1/autenticacao/eu": problema(401, "nao_autenticado", "Sem sessão.") });
    montar();
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("anonimo"));
    cleanup();
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("offline"))));
    montar();
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("anonimo"));
  });

  it("login válido autentica; login recusado continua anônimo", async () => {
    const usuario = userEvent.setup();
    let aceitar = false;
    instalarApiFalsa({
      "GET /v1/autenticacao/eu": problema(401, "nao_autenticado", "Sem sessão."),
      "POST /v1/autenticacao/entrar": () => (aceitar ? { json: payloadSessao("gerente", { usuario: "maria" }) } : problema(401, "credenciais_invalidas", "Usuário ou senha inválidos."))
    });
    montar();
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("anonimo"));
    await usuario.click(screen.getByRole("button", { name: "entrar" }));
    expect(screen.getByTestId("status").textContent).toBe("anonimo");
    aceitar = true;
    await usuario.click(screen.getByRole("button", { name: "entrar" }));
    await waitFor(() => expect(screen.getByTestId("user").textContent).toBe("maria"));
  });

  it("sair avisa o servidor com o CSRF da sessão e volta ao login", async () => {
    const usuario = userEvent.setup();
    const falso = instalarApiFalsa({
      "GET /v1/autenticacao/eu": { json: payloadSessao("administrador") },
      "POST /v1/autenticacao/sair": { status: 204 }
    });
    montar();
    await screen.findByTestId("user");
    await usuario.click(screen.getByRole("button", { name: "sair" }));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("anonimo:saiu"));
    expect(falso.chamadasPara("POST", "/v1/autenticacao/sair")[0].cabecalhos["X-CSRF-Token"]).toBe("csrf-de-teste");
  });

  it("sair funciona mesmo quando o servidor não responde", async () => {
    const usuario = userEvent.setup();
    instalarApiFalsa({ "GET /v1/autenticacao/eu": { json: payloadSessao("administrador") }, "POST /v1/autenticacao/sair": problema(503, "indisponivel", "Fora do ar.") });
    montar();
    await screen.findByTestId("user");
    await usuario.click(screen.getByRole("button", { name: "sair" }));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("anonimo:saiu"));
  });

  it("sessão revogada ou expirada no servidor (401 em qualquer chamada) volta ao login com aviso", async () => {
    const usuario = userEvent.setup();
    instalarApiFalsa({
      "GET /v1/autenticacao/eu": { json: payloadSessao("administrador") },
      "GET /v1/usuarios": problema(401, "nao_autenticado", "Sessão ausente ou expirada.")
    });
    montar();
    await screen.findByTestId("user");
    await usuario.click(screen.getByRole("button", { name: "consultar" }));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("anonimo:expirado"));
  });

  it("403 não derruba a sessão", async () => {
    const usuario = userEvent.setup();
    instalarApiFalsa({ "GET /v1/autenticacao/eu": { json: payloadSessao("funcionario") }, "GET /v1/usuarios": problema(403, "proibido", "Sem permissão.") });
    montar();
    await screen.findByTestId("user");
    await usuario.click(screen.getByRole("button", { name: "consultar" }));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("autenticado"));
  });

  it("usar o hook fora do provedor é erro de programação", () => {
    const espiao = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<Sonda />)).toThrow(/ProvedorSessao/);
    espiao.mockRestore();
  });
});
