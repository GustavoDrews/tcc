// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { Role } from "./auth/permissions";
import type { RegistrySnapshot, WritePhase } from "./blockchain/registry";
import { CUSTOMER, HASH, bill, meterView, receipt } from "./test/fixtures";
import { installFakeApi, problem, sessionPayload, type FakeReply, type FakeRoute } from "./test/fakeApi";
import type { InjectedProvider } from "./types/window";

const registry = vi.hoisted(() => ({
  verifyAdminAccess: vi.fn(),
  loadRegistrySnapshot: vi.fn(),
  submitRegistryWrite: vi.fn()
}));
vi.mock("./blockchain/registry", async (original) => ({ ...(await original<object>()), ...registry }));
// O RPC público é simulado: o receipt de uma operação feita pela API é conferido nele.
const chain = vi.hoisted(() => ({ waitForTransactionReceipt: vi.fn() }));
vi.mock("./blockchain/clients", async (original) => ({ ...(await original<object>()), createRegistryPublicClient: () => chain }));

import App from "./App";

const OWNER: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const LOCAL = "0x7a69";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function snapshot(overrides: Partial<RegistrySnapshot> = {}): RegistrySnapshot {
  return { owner: OWNER, tariffWeiPerWh: 100n, meters: [], bills: [], chainTimestamp: 1_700_000_000n, ...overrides };
}

// Carteira do owner (só usada na governança: tarifa e operadores).
function installWallet(account: Address | null = OWNER) {
  window.ethereum = {
    request: async ({ method }: { method: string }) => {
      if (method === "eth_accounts") return account ? [account.toLowerCase()] : [];
      if (method === "eth_chainId") return LOCAL;
      if (method === "wallet_requestPermissions") return [{ parentCapability: "eth_accounts" }];
      throw new Error(`método inesperado ${method}`);
    },
    on: () => undefined,
    removeListener: () => undefined
  } as unknown as InjectedProvider;
}

const operation = (state: "confirmed" | "unknown" | "pending", hash = HASH(7)) => ({
  id: "00000000-0000-0000-0000-0000000000aa",
  kind: "deactivate_meter",
  state,
  requestedBy: "00000000-0000-0000-0000-000000000002",
  requestedByUsername: "gerente.teste",
  params: {},
  signerAddress: null,
  nonce: null,
  txHash: state === "pending" ? null : hash,
  blockNumber: null,
  result: null,
  errorCode: null,
  errorMessage: null,
  createdAt: "2026-10-29T12:00:00Z",
  updatedAt: "2026-10-29T12:00:00Z",
  confirmedAt: null
});

function mountAs(role: Role | null, routes: Record<string, FakeRoute | FakeReply> = {}) {
  const fake = installFakeApi({
    "GET /v1/auth/me": role ? { json: sessionPayload(role) } : problem(401, "unauthenticated", "Sem sessão."),
    "POST /v1/auth/logout": { status: 204 },
    ...routes
  });
  render(<App />);
  return fake;
}

const panel = () => screen.queryByRole("navigation", { name: "Navegação principal" });
const portal = () => screen.findByRole("navigation", { name: "Navegação principal" });
const linkNames = () => screen.getAllByRole("link").map((link) => link.textContent);

beforeEach(() => {
  vi.stubEnv("VITE_ENERGY_REGISTRY_ADDRESS", "0x5FbDB2315678afecb367f032d93F642f64180aa3");
  registry.verifyAdminAccess.mockReset().mockResolvedValue(OWNER);
  registry.loadRegistrySnapshot.mockReset().mockResolvedValue(snapshot());
  registry.submitRegistryWrite.mockReset();
  chain.waitForTransactionReceipt.mockReset().mockResolvedValue(receipt([]));
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.ethereum;
  window.history.replaceState(null, "", "/");
});

// Só os métodos de download: o construtor URL continua o real (o viem depende dele).
function stubDownload() {
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:csv"), revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
}

describe("acesso ao portal da distribuidora", () => {
  it("sem sessão mostra só o login: não monta o portal, não pede carteira e não lê a blockchain", async () => {
    mountAs(null);
    expect(await screen.findByRole("heading", { name: "Entrar no portal" })).toBeTruthy();
    expect(panel()).toBeNull();
    expect(registry.verifyAdminAccess).not.toHaveBeenCalled();
    expect(registry.loadRegistrySnapshot).not.toHaveBeenCalled();
  });

  it("a lâmpada de tema funciona no login e no portal", async () => {
    const user = userEvent.setup();
    mountAs(null);
    // O login só existe depois da verificação da sessão; antes dela há uma tela de espera com outra lâmpada.
    await screen.findByRole("heading", { name: "Entrar no portal" });
    await user.click(screen.getByRole("button", { name: "Ativar tema escuro" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    cleanup();

    mountAs("admin");
    await portal();
    await user.click(screen.getByRole("button", { name: "Ativar tema claro" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    localStorage.clear();
  });

  it("administrador abre o portal com todas as telas e carrega o contrato uma vez", async () => {
    mountAs("admin");
    await portal();
    expect(screen.getByRole("heading", { name: "Visão geral" })).toBeTruthy();
    expect(linkNames()).toEqual(["Visão geral", "Medidores", "Cobranças", "Consumo", "Dispositivos", "Operações", "Carteiras", "Usuários", "Auditoria"]);
    expect(screen.getByText("Administrador")).toBeTruthy();
    await waitFor(() => expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(1));
    expect(registry.verifyAdminAccess).toHaveBeenCalledTimes(1);
  });

  it("gerente não vê Carteiras, Usuários nem Auditoria", async () => {
    mountAs("manager");
    await portal();
    expect(linkNames()).toEqual(["Visão geral", "Medidores", "Cobranças", "Consumo", "Dispositivos", "Operações"]);
  });

  it("funcionário não tem visão geral nem relatórios e abre direto em Medidores", async () => {
    mountAs("employee");
    await portal();
    expect(linkNames()).toEqual(["Medidores", "Cobranças", "Operações"]);
    expect(screen.getByRole("heading", { name: "Medidores" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Visão geral" })).toBeNull();
  });

  it("link direto para uma tela sem permissão mostra o aviso e não consulta a API da tela", async () => {
    window.history.replaceState(null, "", "/usuarios");
    const fake = mountAs("manager");
    expect(await screen.findByText("Sem permissão para esta tela")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Usuários" })).toBeNull();
    expect(fake.callsTo("GET", "/v1/users")).toHaveLength(0);
  });

  it("senha provisória bloqueia o portal inteiro até ser trocada", async () => {
    installFakeApi({ "GET /v1/auth/me": { json: sessionPayload("employee", { mustChangePassword: true }) } });
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Defina a sua senha" })).toBeTruthy();
    expect(panel()).toBeNull();
    expect(registry.loadRegistrySnapshot).not.toHaveBeenCalled();
  });

  it("Sair encerra a sessão no servidor e volta ao login", async () => {
    const user = userEvent.setup();
    const fake = mountAs("admin");
    await portal();
    await user.click(screen.getByRole("button", { name: "Sair" }));
    expect(await screen.findByRole("heading", { name: "Entrar no portal" })).toBeTruthy();
    expect(panel()).toBeNull();
    expect(fake.callsTo("POST", "/v1/auth/logout")).toHaveLength(1);
  });

  it("sessão revogada no servidor volta ao login com aviso, sem manter o portal aberto", async () => {
    window.history.replaceState(null, "", "/operacoes");
    mountAs("admin", { "GET /v1/operations": problem(401, "unauthenticated", "Sessão ausente ou expirada.") });
    expect(await screen.findByRole("heading", { name: "Entrar no portal" })).toBeTruthy();
    expect(screen.getByText(/Sua sessão terminou/)).toBeTruthy();
    expect(panel()).toBeNull();
  });
});

describe("filtros e exportação não tocam a blockchain", () => {
  it("filtrar, buscar, ordenar e exportar cobranças não recarrega o snapshot nem envia transação ou pedido à API", async () => {
    const user = userEvent.setup();
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot({ bills: [bill(1n, 1n, 0n, 1n), bill(2n, 2n, 0n, 1n, true)] }));
    stubDownload();
    const fake = mountAs("admin");
    await user.click(await screen.findByRole("link", { name: "Cobranças" }));
    await waitFor(() => expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(1));
    const verifications = registry.verifyAdminAccess.mock.calls.length;
    const apiCalls = fake.calls.length;

    await user.selectOptions(await screen.findByLabelText("Status"), "paid");
    await user.selectOptions(screen.getByLabelText("Medidor"), "2");
    await user.type(screen.getByPlaceholderText(/Buscar por cobrança/), "#2");
    await user.click(screen.getByRole("button", { name: /Valor/ }));
    await user.click(screen.getByRole("button", { name: "Exportar para Excel" }));
    await user.click(screen.getByRole("button", { name: "Alterar tarifa" }));
    await user.click(screen.getByRole("button", { name: "Fechar" }));

    expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(1);
    expect(registry.verifyAdminAccess).toHaveBeenCalledTimes(verifications);
    expect(registry.submitRegistryWrite).not.toHaveBeenCalled();
    expect(fake.calls).toHaveLength(apiCalls);
  });
});

describe("carga do contrato", () => {
  it("falha na verificação (RPC em outra rede, contrato ausente) mostra o erro e permite tentar de novo", async () => {
    const user = userEvent.setup();
    registry.verifyAdminAccess.mockRejectedValueOnce(new Error("Registro não encontrado no endereço configurado."));
    mountAs("admin");
    expect(await screen.findByText("Não foi possível carregar os dados")).toBeTruthy();
    expect(screen.getByText(/Registro não encontrado/)).toBeTruthy();
    expect(registry.loadRegistrySnapshot).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Não foi possível carregar os dados")).toBeNull();
  });

  it("resposta antiga que chega depois da atual não sobrescreve os dados (StrictMode dispara duas cargas)", async () => {
    const first = deferred<RegistrySnapshot>();
    const second = deferred<RegistrySnapshot>();
    registry.loadRegistrySnapshot.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    installFakeApi({ "GET /v1/auth/me": { json: sessionPayload("admin") } });
    render(<StrictMode><App /></StrictMode>);
    await waitFor(() => expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(2));

    await act(async () => second.resolve(snapshot({ meters: [meterView({ id: 88n, active: false })] })));
    await act(async () => first.resolve(snapshot({ meters: [meterView({ id: 77n, active: false })] })));
    expect(await screen.findByText("Medidor #88")).toBeTruthy();
    expect(screen.queryByText("Medidor #77")).toBeNull();
  });

  it("sessão encerrada durante a carga descarta a resposta e não reabre o portal", async () => {
    const user = userEvent.setup();
    const load = deferred<RegistrySnapshot>();
    registry.loadRegistrySnapshot.mockReturnValueOnce(load.promise);
    mountAs("admin");
    await portal();
    await user.click(screen.getByRole("button", { name: "Sair" }));
    expect(await screen.findByRole("heading", { name: "Entrar no portal" })).toBeTruthy();

    await act(async () => load.resolve(snapshot({ meters: [meterView({ id: 77n, active: false })] })));
    expect(screen.queryByText("Medidor #77")).toBeNull();
    expect(panel()).toBeNull();
  });
});

describe("escritas do dia a dia pela API", () => {
  async function openMeterDetail(role: Role, routes: Record<string, FakeRoute | FakeReply> = {}, view = meterView({ id: 1n })) {
    const user = userEvent.setup();
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot({ meters: [view] }));
    const fake = mountAs(role, routes);
    await user.click(await screen.findByRole("link", { name: "Medidores" }));
    await user.click(await screen.findByRole("button", { name: "Detalhes" }));
    return { user, fake };
  }

  async function deactivate(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole("button", { name: "Desativar medidor" }));
    await user.click(await screen.findByRole("button", { name: "Confirmar" }));
  }

  it("gerente desativa o medidor pela API (CSRF e chave de idempotência), confere o receipt e não usa a carteira", async () => {
    const { user, fake } = await openMeterDetail("manager", { "POST /v1/meters/1/deactivate": { status: 201, json: operation("confirmed") } });
    await deactivate(user);

    await waitFor(() => expect(document.querySelector('[data-phase="confirmed"]')?.textContent).toContain(HASH(7)));
    const [call] = fake.callsTo("POST", "/v1/meters/1/deactivate");
    expect(call.headers["X-CSRF-Token"]).toBe("csrf-de-teste");
    expect(call.headers["Idempotency-Key"]).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
    expect(chain.waitForTransactionReceipt).toHaveBeenCalledWith(expect.objectContaining({ hash: HASH(7) }));
    expect(registry.submitRegistryWrite).not.toHaveBeenCalled();
    // Depois de confirmar, os dados são lidos de novo do contrato.
    await waitFor(() => expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(2));
  });

  it("erro de regra do contrato devolvido pela API aparece traduzido, sem transação", async () => {
    const { user } = await openMeterDetail("manager", {
      "POST /v1/meters/1/deactivate": problem(409, "contract_reverted", "Operação recusada pelo contrato.", { contractError: "InvalidMeter" })
    });
    await deactivate(user);
    expect(await screen.findByText("Medidor não encontrado.")).toBeTruthy();
    expect(chain.waitForTransactionReceipt).not.toHaveBeenCalled();
  });

  it("conta operacional da API sem autorização no contrato orienta a avisar um administrador", async () => {
    const { user } = await openMeterDetail("manager", {
      "POST /v1/meters/1/deactivate": problem(503, "relayer_not_authorized", "A conta operacional não está autorizada.")
    });
    await deactivate(user);
    expect(await screen.findByText(/conta operacional da API não está autorizada/)).toBeTruthy();
  });

  it("perfil sem permissão (API responde 403) mostra o aviso e nada é enviado à rede", async () => {
    const { user } = await openMeterDetail("manager", { "POST /v1/meters/1/deactivate": problem(403, "forbidden", "Sem permissão para esta operação.") });
    await deactivate(user);
    expect(await screen.findByText("Seu perfil não tem permissão para esta operação.")).toBeTruthy();
    expect(chain.waitForTransactionReceipt).not.toHaveBeenCalled();
  });

  it("resultado desconhecido (202 com hash) pede conferência em vez de repetir a operação", async () => {
    const { user, fake } = await openMeterDetail("manager", { "POST /v1/meters/1/deactivate": { status: 202, json: operation("unknown") } });
    await deactivate(user);
    expect(await screen.findByText(/confirmação não pôde ser verificada/)).toBeTruthy();
    expect(fake.callsTo("POST", "/v1/meters/1/deactivate")).toHaveLength(1);
  });

  it("funcionário vê só o que pode: associa o primeiro cliente, mas não desativa nem corrige versão", async () => {
    await openMeterDetail("employee", {}, meterView({ id: 1n, customer: null }));
    expect(screen.getByRole("button", { name: "Associar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Desativar medidor" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Corrigir versão" })).toBeNull();
    expect(screen.getByRole("button", { name: "Cadastrar medidor" })).toBeTruthy();
  });

  it("funcionário gera cobranças, mas não vê tarifa nem cancelamento; gerente cancela, mas não altera a tarifa", async () => {
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot({ bills: [bill(1n, 1n, 0n, 1n)] }));
    window.history.replaceState(null, "", "/cobrancas");
    mountAs("employee");
    await screen.findByRole("button", { name: "Gerar em lote" });
    expect(screen.queryByRole("button", { name: "Alterar tarifa" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Cancelar cobrança/ })).toBeNull();
    cleanup();

    mountAs("manager");
    await screen.findByRole("button", { name: /Cancelar cobrança #1/ });
    expect(screen.queryByRole("button", { name: "Alterar tarifa" })).toBeNull();
  });
});

describe("governança assinada pela carteira do owner", () => {
  async function openTariffForm(routes: Record<string, FakeRoute | FakeReply> = {}) {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/cobrancas");
    const fake = mountAs("admin", routes);
    await user.click(await screen.findByRole("button", { name: "Alterar tarifa" }));
    const input = screen.getByLabelText(/Wei por Wh/);
    await user.clear(input);
    await user.type(input, "200");
    await user.click(screen.getByRole("button", { name: "Salvar tarifa" }));
    await user.click(screen.getByRole("button", { name: "Confirmar" }));
    return { user, fake };
  }

  const signed = () => registry.submitRegistryWrite.mockImplementation(async (_c: unknown, _cfg: unknown, _a: unknown, _p: unknown, _action: unknown, onPhase: (phase: WritePhase) => void) => {
    onPhase({ phase: "awaiting-wallet" });
    onPhase({ phase: "submitted", hash: HASH(9) });
    return { hash: HASH(9), receipt: receipt([]) };
  });

  it("tarifa é assinada na carteira do owner e só depois registrada na API; o relayer não participa", async () => {
    installWallet(OWNER);
    signed();
    const { fake } = await openTariffForm({ "POST /v1/governance/transactions": { status: 201, json: { id: "x" } } });

    await waitFor(() => expect(fake.callsTo("POST", "/v1/governance/transactions")).toHaveLength(1));
    expect(registry.submitRegistryWrite).toHaveBeenCalledTimes(1);
    const [, , account, , action] = registry.submitRegistryWrite.mock.calls[0];
    expect(account).toBe(OWNER);
    expect(action).toEqual({ functionName: "setTariff", args: [200n] });
    expect(fake.callsTo("POST", "/v1/governance/transactions")[0].body).toEqual({ txHash: HASH(9) });
    expect(fake.calls.filter((call) => call.method !== "GET" && !call.path.startsWith("/v1/governance") && !call.path.startsWith("/v1/auth"))).toHaveLength(0);
  });

  it("transação minerada que a API não registrou fica visível e pode ser registrada de novo", async () => {
    installWallet(OWNER);
    signed();
    let attempts = 0;
    const { user, fake } = await openTariffForm({
      "POST /v1/governance/transactions": () => (++attempts === 1 ? problem(503, "chain_unavailable", "Rede fora do ar.") : { status: 201, json: { id: "x" } })
    });

    expect(await screen.findByText("Transação confirmada, mas ainda não registrada no portal")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Registrar agora" }));
    await waitFor(() => expect(screen.queryByText("Transação confirmada, mas ainda não registrada no portal")).toBeNull());
    expect(fake.callsTo("POST", "/v1/governance/transactions")).toHaveLength(2);
  });

  it("carteira que não é a do owner não envia nada e explica o motivo", async () => {
    installWallet(CUSTOMER);
    const { fake } = await openTariffForm();
    expect(await screen.findByText(/Esta operação é do owner do registro/)).toBeTruthy();
    expect(registry.submitRegistryWrite).not.toHaveBeenCalled();
    expect(fake.callsTo("POST", "/v1/governance/transactions")).toHaveLength(0);
  });

  it("sem extensão de carteira, a tarifa não é enviada por nenhum outro caminho", async () => {
    const { fake } = await openTariffForm();
    expect(await screen.findByText(/Nenhuma carteira digital encontrada/)).toBeTruthy();
    expect(registry.submitRegistryWrite).not.toHaveBeenCalled();
    expect(fake.calls.filter((call) => call.method === "POST" && call.path !== "/v1/auth/logout")).toHaveLength(0);
  });
});

describe("rotas do portal da distribuidora", () => {
  it("link direto abre a tela; menu e voltar atualizam a URL sem recarregar o snapshot", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/cobrancas/");
    mountAs("admin");
    expect(await screen.findByRole("heading", { name: "Cobranças" })).toBeTruthy();

    await user.click(screen.getByRole("link", { name: "Visão geral" }));
    expect(window.location.pathname).toBe("/");
    expect(screen.getByRole("heading", { name: "Visão geral" })).toBeTruthy();

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
    });
    expect(screen.getByRole("heading", { name: "Cobranças" })).toBeTruthy();
    expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(1);
  });

  it("caminho desconhecido mostra página não encontrada", async () => {
    window.history.replaceState(null, "", "/medidores/1");
    mountAs("admin");
    expect(await screen.findByText("Página não encontrada")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ir para o início" }).getAttribute("href")).toBe("/");
  });
});
