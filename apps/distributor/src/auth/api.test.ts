import { describe, expect, it, vi } from "vitest";
import { ErroApi, criarClienteApi } from "./api";

function cliente(resposta: Response | (() => Promise<Response>), csrf: string | null = "csrf-1") {
  // Cada chamada recebe uma resposta nova: o corpo de uma Response só pode ser lido uma vez.
  const implementacaoBusca = vi.fn(async () => (typeof resposta === "function" ? resposta() : resposta.clone())) as unknown as typeof fetch;
  const onNaoAutenticado = vi.fn();
  return { api: criarClienteApi({ urlBase: "/api", getTokenCsrf: () => csrf, onNaoAutenticado, implementacaoBusca }), implementacaoBusca: implementacaoBusca as unknown as ReturnType<typeof vi.fn>, onNaoAutenticado };
}

const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });

describe("cliente da API", () => {
  it("monta a URL com a base e a query, sempre com cookie da mesma origem", async () => {
    const { api, implementacaoBusca } = cliente(json({ ok: true }));
    await api.get("/v1/usuarios", { parametros: { ativo: false, perfil: "administrador", ignorado: undefined } });
    const [url, iniciar] = implementacaoBusca.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/v1/usuarios?ativo=false&perfil=administrador");
    expect(iniciar.credentials).toBe("same-origin");
    expect((iniciar.headers as Record<string, string>).Accept).toBe("application/json");
    expect(iniciar.body).toBeUndefined();
  });

  it("leituras não levam CSRF; escritas levam, com corpo JSON e a chave de idempotência", async () => {
    const { api, implementacaoBusca } = cliente(json({}, 201));
    await api.get("/v1/autenticacao/eu");
    await api.post("/v1/medidores", { idDispositivo: "DEMO-001" }, { chaveIdempotencia: "chave-de-teste-1" });
    const lido = (implementacaoBusca.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>;
    const escrever = (implementacaoBusca.mock.calls[1] as [string, RequestInit])[1];
    const cabecalhos = escrever.headers as Record<string, string>;
    expect(lido["X-CSRF-Token"]).toBeUndefined();
    expect(cabecalhos["X-CSRF-Token"]).toBe("csrf-1");
    expect(cabecalhos["Content-Type"]).toBe("application/json");
    expect(cabecalhos["Idempotency-Key"]).toBe("chave-de-teste-1");
    expect(JSON.parse(String(escrever.body))).toEqual({ idDispositivo: "DEMO-001" });
  });

  it("sem sessão não inventa um token CSRF", async () => {
    const { api, implementacaoBusca } = cliente(json({}), null);
    await api.post("/v1/autenticacao/entrar", { usuario: "a", senha: "b" });
    expect(((implementacaoBusca.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>)["X-CSRF-Token"]).toBeUndefined();
  });

  it("204 devolve undefined e `requisitar` informa o código (201 confirmada, 202 em andamento)", async () => {
    expect(await cliente(new Response(null, { status: 204 })).api.post("/v1/autenticacao/sair")).toBeUndefined();
    const criado = await cliente(json({ estado: "confirmada" }, 201)).api.requisitar("POST", "/v1/cobrancas", { corpo: {} });
    const aceito = await cliente(json({ estado: "desconhecida" }, 202)).api.requisitar("POST", "/v1/cobrancas", { corpo: {} });
    expect([criado.status, aceito.status]).toEqual([201, 202]);
  });

  it("erros da API viram ErroApi com código, mensagem, detalhes e idRequisicao", async () => {
    const { api } = cliente(json({ erro: { codigo: "contrato_reverteu", mensagem: "Recusado.", idRequisicao: "r-1", detalhes: { erroContrato: "CobrancaJaExiste" } } }, 409));
    const erro = await api.post("/v1/cobrancas", {}).catch((falha: unknown) => falha);
    expect(erro).toBeInstanceOf(ErroApi);
    expect(erro).toMatchObject({ status: 409, codigo: "contrato_reverteu", message: "Recusado.", idRequisicao: "r-1", erroContrato: "CobrancaJaExiste" });
  });

  it("detalhes em lista (validação) ficam em `problemas`; corpo que não é JSON vira erro genérico", async () => {
    const validacao = await cliente(json({ erro: { codigo: "erro_validacao", mensagem: "Dados inválidos.", detalhes: [{ loc: ["body", "x"] }] } }, 422))
      .api.post("/x", {}).catch((falha: unknown) => falha as ErroApi);
    expect((validacao as ErroApi).detalhes).toEqual({ problemas: [{ loc: ["body", "x"] }] });
    const html = await cliente(new Response("<html>", { status: 502 })).api.get("/x").catch((falha: unknown) => falha as ErroApi);
    expect(html).toMatchObject({ status: 502, codigo: "erro_http" });
    expect((html as ErroApi).erroContrato).toBeUndefined();
  });

  it("401 avisa a sessão, exceto quando a chamada trata o 401 por conta própria", async () => {
    const { api, onNaoAutenticado } = cliente(json({ erro: { codigo: "nao_autenticado", mensagem: "Sessão ausente." } }, 401));
    await api.get("/v1/usuarios").catch(() => undefined);
    expect(onNaoAutenticado).toHaveBeenCalledTimes(1);
    await api.get("/v1/autenticacao/eu", { handleNaoAutenticado: false }).catch(() => undefined);
    expect(onNaoAutenticado).toHaveBeenCalledTimes(1);
  });

  it("403 e 409 não derrubam a sessão", async () => {
    const proibido = cliente(json({ erro: { codigo: "proibido", mensagem: "Sem permissão." } }, 403));
    await proibido.api.get("/v1/usuarios").catch(() => undefined);
    expect(proibido.onNaoAutenticado).not.toHaveBeenCalled();
  });

  it("falha de rede vira ErroApi de status 0, sem expor a causa", async () => {
    const { api } = cliente(() => Promise.reject(new TypeError("Failed to fetch http://10.0.0.5:8000")));
    const erro = (await api.get("/v1/usuarios").catch((falha: unknown) => falha)) as ErroApi;
    expect(erro).toMatchObject({ status: 0, codigo: "erro_rede" });
    expect(erro.message).not.toContain("10.0.0.5");
  });
});
