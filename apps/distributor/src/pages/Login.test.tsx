// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GuardaSessao } from "../auth/GuardaSessao";
import { ProvedorSessao } from "../auth/sessao";
import { instalarApiFalsa, problema, payloadSessao } from "../test/apiFalsa";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const montar = () => render(<ProvedorSessao><GuardaSessao><p>área autenticada</p></GuardaSessao></ProvedorSessao>);
const anonimo = { "GET /v1/autenticacao/eu": problema(401, "nao_autenticado", "Sem sessão.") };

describe("tela de login", () => {
  it("é a única coisa que um visitante sem sessão vê, e não pede carteira", async () => {
    instalarApiFalsa(anonimo);
    montar();
    expect(await screen.findByRole("heading", { name: "Entrar no portal" })).toBeTruthy();
    expect(screen.queryByText("área autenticada")).toBeNull();
    expect(document.body.textContent).not.toMatch(/carteira|MetaMask/i);
    const senha = screen.getByLabelText(/Senha/) as HTMLInputElement;
    expect(senha.type).toBe("password");
    expect(senha.autocomplete).toBe("current-password");
    expect((screen.getByLabelText(/Usuário/) as HTMLInputElement).autocomplete).toBe("username");
  });

  it("só habilita Entrar com usuário e senha preenchidos", async () => {
    const usuario = userEvent.setup();
    instalarApiFalsa(anonimo);
    montar();
    const entrarNo = await screen.findByRole("button", { name: "Entrar" });
    expect((entrarNo as HTMLButtonElement).disabled).toBe(true);
    await usuario.type(screen.getByLabelText(/Usuário/), "maria");
    expect((entrarNo as HTMLButtonElement).disabled).toBe(true);
    await usuario.type(screen.getByLabelText(/Senha/), "x");
    expect((entrarNo as HTMLButtonElement).disabled).toBe(false);
  });

  it("entra com sucesso: envia usuário aparado e senha, e abre a área autenticada", async () => {
    const usuario = userEvent.setup();
    const falso = instalarApiFalsa({
      ...anonimo,
      "POST /v1/autenticacao/entrar": { json: payloadSessao("funcionario", { usuario: "maria" }) }
    });
    montar();
    await usuario.type(await screen.findByLabelText(/Usuário/), "  maria ");
    await usuario.type(screen.getByLabelText(/Senha/), "senha-bem-longa-123");
    await usuario.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByText("área autenticada")).toBeTruthy();
    expect(falso.chamadasPara("POST", "/v1/autenticacao/entrar")[0].corpo).toEqual({ usuario: "maria", senha: "senha-bem-longa-123" });
  });

  it("credencial inválida mostra a mensagem genérica e limpa a senha, sem dizer qual campo errou", async () => {
    const usuario = userEvent.setup();
    instalarApiFalsa({ ...anonimo, "POST /v1/autenticacao/entrar": problema(401, "credenciais_invalidas", "Usuário ou senha inválidos.") });
    montar();
    await usuario.type(await screen.findByLabelText(/Usuário/), "maria");
    await usuario.type(screen.getByLabelText(/Senha/), "errada-errada-123");
    await usuario.click(screen.getByRole("button", { name: "Entrar" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Usuário ou senha inválidos.");
    expect((screen.getByLabelText(/Senha/) as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText(/Usuário/) as HTMLInputElement).value).toBe("maria");
    expect(screen.queryByText("área autenticada")).toBeNull();
  });

  it.each([
    [problema(429, "tentativas_demais", "Muitas tentativas."), /Muitas tentativas\. Aguarde/],
    [problema(503, "indisponivel", "Fora do ar."), /não conseguiu atender/]
  ])("erros de limite e de servidor têm mensagem própria", async (resposta, mensagem) => {
    const usuario = userEvent.setup();
    instalarApiFalsa({ ...anonimo, "POST /v1/autenticacao/entrar": resposta });
    montar();
    await usuario.type(await screen.findByLabelText(/Usuário/), "maria");
    await usuario.type(screen.getByLabelText(/Senha/), "senha-bem-longa-123");
    await usuario.click(screen.getByRole("button", { name: "Entrar" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(mensagem);
  });

  it("sessão que expirou volta ao login com o aviso, não com um erro", async () => {
    const usuario = userEvent.setup();
    instalarApiFalsa({ "GET /v1/autenticacao/eu": { json: payloadSessao("administrador") }, "POST /v1/autenticacao/sair": { status: 204 } });
    render(<ProvedorSessao><GuardaSessao><BotaoSair /></GuardaSessao></ProvedorSessao>);
    await usuario.click(await screen.findByRole("button", { name: "sair" }));
    expect(await screen.findByText("Você saiu do portal.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

import { useSessao } from "../auth/sessao";
function BotaoSair() {
  const { sair } = useSessao();
  return <button onClick={() => void sair()}>sair</button>;
}

describe("troca da senha provisória", () => {
  const provisorio = { "GET /v1/autenticacao/eu": { json: payloadSessao("funcionario", { precisaTrocarSenha: true, usuario: "joana" }) } };

  it("quem tem senha provisória só vê a troca, nunca a área autenticada", async () => {
    instalarApiFalsa(provisorio);
    montar();
    expect(await screen.findByRole("heading", { name: "Defina a sua senha" })).toBeTruthy();
    expect(screen.queryByText("área autenticada")).toBeNull();
    expect(screen.getByText("joana")).toBeTruthy();
  });

  it("valida o tamanho e a confirmação antes de habilitar o envio", async () => {
    const usuario = userEvent.setup();
    instalarApiFalsa(provisorio);
    montar();
    await usuario.type(await screen.findByLabelText(/Senha provisória/), "provisoria-123");
    const salvar = screen.getByRole("button", { name: "Salvar nova senha" }) as HTMLButtonElement;
    await usuario.type(screen.getByLabelText(/^Nova senha/), "curta");
    expect(screen.getByText("Use pelo menos 12 caracteres.")).toBeTruthy();
    expect(salvar.disabled).toBe(true);
    await usuario.clear(screen.getByLabelText(/^Nova senha/));
    await usuario.type(screen.getByLabelText(/^Nova senha/), "uma senha longa e nova");
    await usuario.type(screen.getByLabelText(/Repita a nova senha/), "outra coisa diferente");
    expect(screen.getByText("A confirmação não confere com a nova senha.")).toBeTruthy();
    expect(salvar.disabled).toBe(true);
    await usuario.clear(screen.getByLabelText(/Repita a nova senha/));
    await usuario.type(screen.getByLabelText(/Repita a nova senha/), "uma senha longa e nova");
    expect(salvar.disabled).toBe(false);
  });

  it("troca a senha, recarrega a sessão e libera a área autenticada", async () => {
    const usuario = userEvent.setup();
    let alterado = false;
    const falso = instalarApiFalsa({
      "GET /v1/autenticacao/eu": () => ({ json: payloadSessao("funcionario", { precisaTrocarSenha: !alterado, usuario: "joana" }) }),
      "POST /v1/autenticacao/trocar-senha": () => { alterado = true; return { status: 204 }; }
    });
    montar();
    await usuario.type(await screen.findByLabelText(/Senha provisória/), "provisoria-123");
    await usuario.type(screen.getByLabelText(/^Nova senha/), "uma senha longa e nova");
    await usuario.type(screen.getByLabelText(/Repita a nova senha/), "uma senha longa e nova");
    await usuario.click(screen.getByRole("button", { name: "Salvar nova senha" }));
    expect(await screen.findByText("área autenticada")).toBeTruthy();
    const chamada = falso.chamadasPara("POST", "/v1/autenticacao/trocar-senha")[0];
    expect(chamada.corpo).toEqual({ senhaAtual: "provisoria-123", novaSenha: "uma senha longa e nova" });
    expect(chamada.cabecalhos["X-CSRF-Token"]).toBe("csrf-de-teste");
  });

  it.each([
    [problema(403, "senha_atual_invalida", "Senha atual incorreta."), "A senha atual está incorreta."],
    [problema(422, "senha_fraca", "A senha não pode conter o nome de usuário."), "A senha não pode conter o nome de usuário."],
    [problema(429, "tentativas_demais", "Muitas."), /Muitas tentativas/]
  ])("mostra o motivo da recusa", async (resposta, mensagem) => {
    const usuario = userEvent.setup();
    instalarApiFalsa({ ...provisorio, "POST /v1/autenticacao/trocar-senha": resposta });
    montar();
    await usuario.type(await screen.findByLabelText(/Senha provisória/), "provisoria-123");
    await usuario.type(screen.getByLabelText(/^Nova senha/), "uma senha longa e nova");
    await usuario.type(screen.getByLabelText(/Repita a nova senha/), "uma senha longa e nova");
    await usuario.click(screen.getByRole("button", { name: "Salvar nova senha" }));
    await waitFor(() => expect((screen.getByRole("alert")).textContent).toMatch(mensagem));
    expect(screen.queryByText("área autenticada")).toBeNull();
  });

  it("dá para sair sem trocar", async () => {
    const usuario = userEvent.setup();
    instalarApiFalsa({ ...provisorio, "POST /v1/autenticacao/sair": { status: 204 } });
    montar();
    await usuario.click(await screen.findByRole("button", { name: "Sair" }));
    expect(await screen.findByRole("heading", { name: "Entrar no portal" })).toBeTruthy();
  });
});
