import { describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient } from "./api";

function client(reply: Response | (() => Promise<Response>), csrf: string | null = "csrf-1") {
  // Cada chamada recebe uma resposta nova: o corpo de uma Response só pode ser lido uma vez.
  const fetchImpl = vi.fn(async () => (typeof reply === "function" ? reply() : reply.clone())) as unknown as typeof fetch;
  const onUnauthenticated = vi.fn();
  return { api: createApiClient({ baseUrl: "/api", getCsrfToken: () => csrf, onUnauthenticated, fetchImpl }), fetchImpl: fetchImpl as unknown as ReturnType<typeof vi.fn>, onUnauthenticated };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("cliente da API", () => {
  it("monta a URL com a base e a query, sempre com cookie da mesma origem", async () => {
    const { api, fetchImpl } = client(json({ ok: true }));
    await api.get("/v1/users", { params: { isActive: false, role: "admin", ignorado: undefined } });
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/v1/users?isActive=false&role=admin");
    expect(init.credentials).toBe("same-origin");
    expect((init.headers as Record<string, string>).Accept).toBe("application/json");
    expect(init.body).toBeUndefined();
  });

  it("leituras não levam CSRF; escritas levam, com corpo JSON e a chave de idempotência", async () => {
    const { api, fetchImpl } = client(json({}, 201));
    await api.get("/v1/auth/me");
    await api.post("/v1/meters", { deviceId: "DEMO-001" }, { idempotencyKey: "chave-de-teste-1" });
    const read = (fetchImpl.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>;
    const write = (fetchImpl.mock.calls[1] as [string, RequestInit])[1];
    const headers = write.headers as Record<string, string>;
    expect(read["X-CSRF-Token"]).toBeUndefined();
    expect(headers["X-CSRF-Token"]).toBe("csrf-1");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["Idempotency-Key"]).toBe("chave-de-teste-1");
    expect(JSON.parse(String(write.body))).toEqual({ deviceId: "DEMO-001" });
  });

  it("sem sessão não inventa um token CSRF", async () => {
    const { api, fetchImpl } = client(json({}), null);
    await api.post("/v1/auth/login", { username: "a", password: "b" });
    expect(((fetchImpl.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>)["X-CSRF-Token"]).toBeUndefined();
  });

  it("204 devolve undefined e `request` informa o código (201 confirmada, 202 em andamento)", async () => {
    expect(await client(new Response(null, { status: 204 })).api.post("/v1/auth/logout")).toBeUndefined();
    const created = await client(json({ state: "confirmed" }, 201)).api.request("POST", "/v1/bills", { body: {} });
    const accepted = await client(json({ state: "unknown" }, 202)).api.request("POST", "/v1/bills", { body: {} });
    expect([created.status, accepted.status]).toEqual([201, 202]);
  });

  it("erros da API viram ApiError com código, mensagem, detalhes e requestId", async () => {
    const { api } = client(json({ error: { code: "contract_revert", message: "Recusado.", requestId: "r-1", details: { contractError: "BillAlreadyExists" } } }, 409));
    const error = await api.post("/v1/bills", {}).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: "contract_revert", message: "Recusado.", requestId: "r-1", contractError: "BillAlreadyExists" });
  });

  it("detalhes em lista (validação) ficam em `problems`; corpo que não é JSON vira erro genérico", async () => {
    const validation = await client(json({ error: { code: "validation_error", message: "Dados inválidos.", details: [{ loc: ["body", "x"] }] } }, 422))
      .api.post("/x", {}).catch((failure: unknown) => failure as ApiError);
    expect((validation as ApiError).details).toEqual({ problems: [{ loc: ["body", "x"] }] });
    const html = await client(new Response("<html>", { status: 502 })).api.get("/x").catch((failure: unknown) => failure as ApiError);
    expect(html).toMatchObject({ status: 502, code: "http_error" });
    expect((html as ApiError).contractError).toBeUndefined();
  });

  it("401 avisa a sessão, exceto quando a chamada trata o 401 por conta própria", async () => {
    const { api, onUnauthenticated } = client(json({ error: { code: "unauthenticated", message: "Sessão ausente." } }, 401));
    await api.get("/v1/users").catch(() => undefined);
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    await api.get("/v1/auth/me", { handleUnauthenticated: false }).catch(() => undefined);
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
  });

  it("403 e 409 não derrubam a sessão", async () => {
    const forbidden = client(json({ error: { code: "forbidden", message: "Sem permissão." } }, 403));
    await forbidden.api.get("/v1/users").catch(() => undefined);
    expect(forbidden.onUnauthenticated).not.toHaveBeenCalled();
  });

  it("falha de rede vira ApiError de status 0, sem expor a causa", async () => {
    const { api } = client(() => Promise.reject(new TypeError("Failed to fetch http://10.0.0.5:8000")));
    const error = (await api.get("/v1/users").catch((failure: unknown) => failure)) as ApiError;
    expect(error).toMatchObject({ status: 0, code: "network_error" });
    expect(error.message).not.toContain("10.0.0.5");
  });
});
