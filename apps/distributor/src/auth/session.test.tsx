// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFakeApi, problem, sessionPayload } from "../test/fakeApi";
import { PERMISSIONS } from "./permissions";
import { SessionProvider, useSession } from "./session";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Probe() {
  const { state, can, canAny, login, logout, api } = useSession();
  return (
    <div>
      <span data-testid="status">{state.status}{state.status === "anonymous" && state.notice ? `:${state.notice}` : ""}</span>
      {state.status === "authenticated" && (
        <>
          <span data-testid="user">{state.user.username}</span>
          <span data-testid="register">{String(can(PERMISSIONS.metersRegister))}</span>
          <span data-testid="users">{String(can(PERMISSIONS.usersManage))}</span>
          <span data-testid="any">{String(canAny(PERMISSIONS.usersManage, PERMISSIONS.billsCreate))}</span>
        </>
      )}
      <button onClick={() => void login("maria", "senha-bem-longa-123").catch(() => undefined)}>entrar</button>
      <button onClick={() => void logout()}>sair</button>
      <button onClick={() => void api.get("/v1/users").catch(() => undefined)}>consultar</button>
    </div>
  );
}

const mount = () => render(<SessionProvider><Probe /></SessionProvider>);

describe("sessão do portal", () => {
  it("restaura a sessão existente e expõe as permissões que o servidor devolveu", async () => {
    installFakeApi({ "GET /v1/auth/me": { json: sessionPayload("employee") } });
    mount();
    expect(screen.getByTestId("status").textContent).toBe("loading");
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("authenticated"));
    expect(screen.getByTestId("register").textContent).toBe("true");
    expect(screen.getByTestId("users").textContent).toBe("false");
    expect(screen.getByTestId("any").textContent).toBe("true");
  });

  it("sem sessão no servidor fica anônimo, e qualquer falha na verificação também", async () => {
    installFakeApi({ "GET /v1/auth/me": problem(401, "unauthenticated", "Sem sessão.") });
    mount();
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("anonymous"));
    cleanup();
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("offline"))));
    mount();
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("anonymous"));
  });

  it("login válido autentica; login recusado continua anônimo", async () => {
    const user = userEvent.setup();
    let accept = false;
    installFakeApi({
      "GET /v1/auth/me": problem(401, "unauthenticated", "Sem sessão."),
      "POST /v1/auth/login": () => (accept ? { json: sessionPayload("manager", { username: "maria" }) } : problem(401, "invalid_credentials", "Usuário ou senha inválidos."))
    });
    mount();
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("anonymous"));
    await user.click(screen.getByRole("button", { name: "entrar" }));
    expect(screen.getByTestId("status").textContent).toBe("anonymous");
    accept = true;
    await user.click(screen.getByRole("button", { name: "entrar" }));
    await waitFor(() => expect(screen.getByTestId("user").textContent).toBe("maria"));
  });

  it("sair avisa o servidor com o CSRF da sessão e volta ao login", async () => {
    const user = userEvent.setup();
    const fake = installFakeApi({
      "GET /v1/auth/me": { json: sessionPayload("admin") },
      "POST /v1/auth/logout": { status: 204 }
    });
    mount();
    await screen.findByTestId("user");
    await user.click(screen.getByRole("button", { name: "sair" }));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("anonymous:logged-out"));
    expect(fake.callsTo("POST", "/v1/auth/logout")[0].headers["X-CSRF-Token"]).toBe("csrf-de-teste");
  });

  it("sair funciona mesmo quando o servidor não responde", async () => {
    const user = userEvent.setup();
    installFakeApi({ "GET /v1/auth/me": { json: sessionPayload("admin") }, "POST /v1/auth/logout": problem(503, "unavailable", "Fora do ar.") });
    mount();
    await screen.findByTestId("user");
    await user.click(screen.getByRole("button", { name: "sair" }));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("anonymous:logged-out"));
  });

  it("sessão revogada ou expirada no servidor (401 em qualquer chamada) volta ao login com aviso", async () => {
    const user = userEvent.setup();
    installFakeApi({
      "GET /v1/auth/me": { json: sessionPayload("admin") },
      "GET /v1/users": problem(401, "unauthenticated", "Sessão ausente ou expirada.")
    });
    mount();
    await screen.findByTestId("user");
    await user.click(screen.getByRole("button", { name: "consultar" }));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("anonymous:expired"));
  });

  it("403 não derruba a sessão", async () => {
    const user = userEvent.setup();
    installFakeApi({ "GET /v1/auth/me": { json: sessionPayload("employee") }, "GET /v1/users": problem(403, "forbidden", "Sem permissão.") });
    mount();
    await screen.findByTestId("user");
    await user.click(screen.getByRole("button", { name: "consultar" }));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("authenticated"));
  });

  it("usar o hook fora do provedor é erro de programação", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<Probe />)).toThrow(/SessionProvider/);
    spy.mockRestore();
  });
});
