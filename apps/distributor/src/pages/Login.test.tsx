// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionGate } from "../auth/SessionGate";
import { SessionProvider } from "../auth/session";
import { installFakeApi, problem, sessionPayload } from "../test/fakeApi";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = () => render(<SessionProvider><SessionGate><p>área autenticada</p></SessionGate></SessionProvider>);
const anonymous = { "GET /v1/auth/me": problem(401, "unauthenticated", "Sem sessão.") };

describe("tela de login", () => {
  it("é a única coisa que um visitante sem sessão vê, e não pede carteira", async () => {
    installFakeApi(anonymous);
    mount();
    expect(await screen.findByRole("heading", { name: "Entrar no portal" })).toBeTruthy();
    expect(screen.queryByText("área autenticada")).toBeNull();
    expect(document.body.textContent).not.toMatch(/carteira|MetaMask/i);
    const password = screen.getByLabelText(/Senha/) as HTMLInputElement;
    expect(password.type).toBe("password");
    expect(password.autocomplete).toBe("current-password");
    expect((screen.getByLabelText(/Usuário/) as HTMLInputElement).autocomplete).toBe("username");
  });

  it("só habilita Entrar com usuário e senha preenchidos", async () => {
    const user = userEvent.setup();
    installFakeApi(anonymous);
    mount();
    const enter = await screen.findByRole("button", { name: "Entrar" });
    expect((enter as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText(/Usuário/), "maria");
    expect((enter as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText(/Senha/), "x");
    expect((enter as HTMLButtonElement).disabled).toBe(false);
  });

  it("entra com sucesso: envia usuário aparado e senha, e abre a área autenticada", async () => {
    const user = userEvent.setup();
    const fake = installFakeApi({
      ...anonymous,
      "POST /v1/auth/login": { json: sessionPayload("employee", { username: "maria" }) }
    });
    mount();
    await user.type(await screen.findByLabelText(/Usuário/), "  maria ");
    await user.type(screen.getByLabelText(/Senha/), "senha-bem-longa-123");
    await user.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByText("área autenticada")).toBeTruthy();
    expect(fake.callsTo("POST", "/v1/auth/login")[0].body).toEqual({ username: "maria", password: "senha-bem-longa-123" });
  });

  it("credencial inválida mostra a mensagem genérica e limpa a senha, sem dizer qual campo errou", async () => {
    const user = userEvent.setup();
    installFakeApi({ ...anonymous, "POST /v1/auth/login": problem(401, "invalid_credentials", "Usuário ou senha inválidos.") });
    mount();
    await user.type(await screen.findByLabelText(/Usuário/), "maria");
    await user.type(screen.getByLabelText(/Senha/), "errada-errada-123");
    await user.click(screen.getByRole("button", { name: "Entrar" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Usuário ou senha inválidos.");
    expect((screen.getByLabelText(/Senha/) as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText(/Usuário/) as HTMLInputElement).value).toBe("maria");
    expect(screen.queryByText("área autenticada")).toBeNull();
  });

  it.each([
    [problem(429, "too_many_attempts", "Muitas tentativas."), /Muitas tentativas\. Aguarde/],
    [problem(503, "unavailable", "Fora do ar."), /não conseguiu atender/]
  ])("erros de limite e de servidor têm mensagem própria", async (reply, message) => {
    const user = userEvent.setup();
    installFakeApi({ ...anonymous, "POST /v1/auth/login": reply });
    mount();
    await user.type(await screen.findByLabelText(/Usuário/), "maria");
    await user.type(screen.getByLabelText(/Senha/), "senha-bem-longa-123");
    await user.click(screen.getByRole("button", { name: "Entrar" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(message);
  });

  it("sessão que expirou volta ao login com o aviso, não com um erro", async () => {
    const user = userEvent.setup();
    installFakeApi({ "GET /v1/auth/me": { json: sessionPayload("admin") }, "POST /v1/auth/logout": { status: 204 } });
    render(<SessionProvider><SessionGate><LogoutButton /></SessionGate></SessionProvider>);
    await user.click(await screen.findByRole("button", { name: "sair" }));
    expect(await screen.findByText("Você saiu do portal.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

import { useSession } from "../auth/session";
function LogoutButton() {
  const { logout } = useSession();
  return <button onClick={() => void logout()}>sair</button>;
}

describe("troca da senha provisória", () => {
  const provisional = { "GET /v1/auth/me": { json: sessionPayload("employee", { mustChangePassword: true, username: "joana" }) } };

  it("quem tem senha provisória só vê a troca, nunca a área autenticada", async () => {
    installFakeApi(provisional);
    mount();
    expect(await screen.findByRole("heading", { name: "Defina a sua senha" })).toBeTruthy();
    expect(screen.queryByText("área autenticada")).toBeNull();
    expect(screen.getByText("joana")).toBeTruthy();
  });

  it("valida o tamanho e a confirmação antes de habilitar o envio", async () => {
    const user = userEvent.setup();
    installFakeApi(provisional);
    mount();
    await user.type(await screen.findByLabelText(/Senha provisória/), "provisoria-123");
    const save = screen.getByRole("button", { name: "Salvar nova senha" }) as HTMLButtonElement;
    await user.type(screen.getByLabelText(/^Nova senha/), "curta");
    expect(screen.getByText("Use pelo menos 12 caracteres.")).toBeTruthy();
    expect(save.disabled).toBe(true);
    await user.clear(screen.getByLabelText(/^Nova senha/));
    await user.type(screen.getByLabelText(/^Nova senha/), "uma senha longa e nova");
    await user.type(screen.getByLabelText(/Repita a nova senha/), "outra coisa diferente");
    expect(screen.getByText("A confirmação não confere com a nova senha.")).toBeTruthy();
    expect(save.disabled).toBe(true);
    await user.clear(screen.getByLabelText(/Repita a nova senha/));
    await user.type(screen.getByLabelText(/Repita a nova senha/), "uma senha longa e nova");
    expect(save.disabled).toBe(false);
  });

  it("troca a senha, recarrega a sessão e libera a área autenticada", async () => {
    const user = userEvent.setup();
    let changed = false;
    const fake = installFakeApi({
      "GET /v1/auth/me": () => ({ json: sessionPayload("employee", { mustChangePassword: !changed, username: "joana" }) }),
      "POST /v1/auth/change-password": () => { changed = true; return { status: 204 }; }
    });
    mount();
    await user.type(await screen.findByLabelText(/Senha provisória/), "provisoria-123");
    await user.type(screen.getByLabelText(/^Nova senha/), "uma senha longa e nova");
    await user.type(screen.getByLabelText(/Repita a nova senha/), "uma senha longa e nova");
    await user.click(screen.getByRole("button", { name: "Salvar nova senha" }));
    expect(await screen.findByText("área autenticada")).toBeTruthy();
    const call = fake.callsTo("POST", "/v1/auth/change-password")[0];
    expect(call.body).toEqual({ currentPassword: "provisoria-123", newPassword: "uma senha longa e nova" });
    expect(call.headers["X-CSRF-Token"]).toBe("csrf-de-teste");
  });

  it.each([
    [problem(403, "invalid_current_password", "Senha atual incorreta."), "A senha atual está incorreta."],
    [problem(422, "weak_password", "A senha não pode conter o nome de usuário."), "A senha não pode conter o nome de usuário."],
    [problem(429, "too_many_attempts", "Muitas."), /Muitas tentativas/]
  ])("mostra o motivo da recusa", async (reply, message) => {
    const user = userEvent.setup();
    installFakeApi({ ...provisional, "POST /v1/auth/change-password": reply });
    mount();
    await user.type(await screen.findByLabelText(/Senha provisória/), "provisoria-123");
    await user.type(screen.getByLabelText(/^Nova senha/), "uma senha longa e nova");
    await user.type(screen.getByLabelText(/Repita a nova senha/), "uma senha longa e nova");
    await user.click(screen.getByRole("button", { name: "Salvar nova senha" }));
    await waitFor(() => expect((screen.getByRole("alert")).textContent).toMatch(message));
    expect(screen.queryByText("área autenticada")).toBeNull();
  });

  it("dá para sair sem trocar", async () => {
    const user = userEvent.setup();
    installFakeApi({ ...provisional, "POST /v1/auth/logout": { status: 204 } });
    mount();
    await user.click(await screen.findByRole("button", { name: "Sair" }));
    expect(await screen.findByRole("heading", { name: "Entrar no portal" })).toBeTruthy();
  });
});
