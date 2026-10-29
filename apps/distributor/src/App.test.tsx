// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { RegistrySnapshot, WritePhase, WriteResult } from "./blockchain/registry";
import { CUSTOMER, HASH, bill, meterView, receipt } from "./test/fixtures";
import type { InjectedProvider } from "./types/window";

const registry = vi.hoisted(() => ({
  verifyAdminAccess: vi.fn(),
  loadRegistrySnapshot: vi.fn(),
  submitRegistryWrite: vi.fn()
}));
vi.mock("./blockchain/registry", async (original) => ({ ...(await original<object>()), ...registry }));

import App from "./App";

const OWNER: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const LOCAL = "0x7a69";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function snapshot(owner: Address, overrides: Partial<RegistrySnapshot> = {}): RegistrySnapshot {
  return {
    owner,
    tariffWeiPerWh: 100n,
    meters: [],
    bills: [],
    chainTimestamp: 1_700_000_000n,
    ...overrides
  };
}

function installWallet(initial: { account?: Address; chainId?: string } = {}) {
  let accounts = initial.account ? [initial.account.toLowerCase()] : [];
  let chainId = initial.chainId ?? LOCAL;
  const listeners = { accountsChanged: new Set<(accounts: string[]) => void>(), chainChanged: new Set<(id: string) => void>() };
  const provider = {
    request: async ({ method }: { method: string }) => {
      if (method === "eth_accounts") return accounts;
      if (method === "eth_chainId") return chainId;
      if (method === "wallet_requestPermissions") return [{ parentCapability: "eth_accounts" }];
      throw new Error(`método inesperado ${method}`);
    },
    on: (event: "accountsChanged" | "chainChanged", listener: never) => listeners[event].add(listener),
    removeListener: (event: "accountsChanged" | "chainChanged", listener: never) => listeners[event].delete(listener)
  } as unknown as InjectedProvider;
  window.ethereum = provider;
  return {
    switchAccount: (account: Address | null) => act(() => {
      accounts = account ? [account.toLowerCase()] : [];
      listeners.accountsChanged.forEach((listener) => listener(accounts));
    }),
    switchChain: (id: string) => act(() => {
      chainId = id;
      listeners.chainChanged.forEach((listener) => listener(id));
    })
  };
}

const panel = () => screen.queryByRole("navigation", { name: "Navegação principal" });

beforeEach(() => {
  vi.stubEnv("VITE_ENERGY_REGISTRY_ADDRESS", "0x5FbDB2315678afecb367f032d93F642f64180aa3");
  registry.verifyAdminAccess.mockReset();
  registry.loadRegistrySnapshot.mockReset();
  registry.submitRegistryWrite.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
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
  it("sem carteira conectada não renderiza o painel nem carrega dados", async () => {
    installWallet();
    render(<App />);
    expect(await screen.findByRole("button", { name: "Conectar carteira" })).toBeTruthy();
    expect(panel()).toBeNull();
    expect(screen.queryByText("Visão geral")).toBeNull();
    expect(registry.verifyAdminAccess).not.toHaveBeenCalled();
    expect(registry.loadRegistrySnapshot).not.toHaveBeenCalled();
  });

  it("a lâmpada de tema funciona na tela de entrada e no painel, sem liberar o painel", async () => {
    const user = userEvent.setup();
    installWallet({ account: CUSTOMER });
    registry.verifyAdminAccess.mockResolvedValue(OWNER);
    render(<App />);
    await screen.findByText("Esta carteira não é a administradora do registro");
    await user.click(screen.getByRole("button", { name: "Ativar tema escuro" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(panel()).toBeNull();
    cleanup();

    installWallet({ account: OWNER });
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot(OWNER));
    render(<App />);
    await screen.findByRole("navigation", { name: "Navegação principal" });
    await user.click(screen.getByRole("button", { name: "Ativar tema claro" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    localStorage.clear();
  });

  it("sem extensão de carteira orienta a instalar, sem painel", async () => {
    render(<App />);
    expect(await screen.findByText("Nenhuma carteira encontrada")).toBeTruthy();
    expect(panel()).toBeNull();
  });

  it("carteira owner na rede certa abre o painel e só então carrega o snapshot", async () => {
    installWallet({ account: OWNER });
    registry.verifyAdminAccess.mockResolvedValue(OWNER);
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot(OWNER));
    render(<App />);
    expect(await screen.findByRole("navigation", { name: "Navegação principal" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Visão geral" })).toBeTruthy();
    await waitFor(() => expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(1));
  });

  it("carteira sem permissão vê acesso não autorizado, sem painel e sem o endereço do owner", async () => {
    installWallet({ account: CUSTOMER });
    registry.verifyAdminAccess.mockResolvedValue(OWNER);
    render(<App />);
    expect(await screen.findByText("Esta carteira não é a administradora do registro")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Trocar conta" })).toBeTruthy();
    expect(panel()).toBeNull();
    expect(document.body.textContent).not.toContain(OWNER);
    expect(registry.loadRegistrySnapshot).not.toHaveBeenCalled();
  });

  it("carteira em outra rede não verifica owner nem abre o painel", async () => {
    installWallet({ account: OWNER, chainId: "0x1" });
    render(<App />);
    expect(await screen.findByText("Rede incorreta")).toBeTruthy();
    expect(panel()).toBeNull();
    expect(registry.verifyAdminAccess).not.toHaveBeenCalled();
  });

  it("falha na verificação (RPC em outra rede, contrato ausente) mostra erro sem painel", async () => {
    installWallet({ account: OWNER });
    registry.verifyAdminAccess.mockRejectedValue(new Error("Registro não encontrado no endereço configurado."));
    render(<App />);
    expect(await screen.findByText("Não foi possível verificar o acesso")).toBeTruthy();
    expect(screen.getByText(/Registro não encontrado/)).toBeTruthy();
    expect(panel()).toBeNull();
  });

  it("trocar para uma conta sem permissão fecha o painel; desconectar volta à conexão", async () => {
    const wallet = installWallet({ account: OWNER });
    registry.verifyAdminAccess.mockResolvedValue(OWNER);
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot(OWNER));
    render(<App />);
    await screen.findByRole("navigation", { name: "Navegação principal" });

    wallet.switchAccount(CUSTOMER);
    expect(panel()).toBeNull();
    expect(await screen.findByText("Esta carteira não é a administradora do registro")).toBeTruthy();

    wallet.switchAccount(null);
    expect(await screen.findByRole("button", { name: "Conectar carteira" })).toBeTruthy();
    expect(panel()).toBeNull();
  });

  it("trocar de rede fecha o painel imediatamente", async () => {
    const wallet = installWallet({ account: OWNER });
    registry.verifyAdminAccess.mockResolvedValue(OWNER);
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot(OWNER));
    render(<App />);
    await screen.findByRole("navigation", { name: "Navegação principal" });
    wallet.switchChain("0x1");
    expect(panel()).toBeNull();
    expect(screen.getByText("Rede incorreta")).toBeTruthy();
  });
});

describe("filtros e exportação não tocam a blockchain", () => {
  it("filtrar, buscar, ordenar e exportar cobranças não recarrega o snapshot nem envia transação", async () => {
    const user = userEvent.setup();
    installWallet({ account: OWNER });
    registry.verifyAdminAccess.mockResolvedValue(OWNER);
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot(OWNER, { bills: [bill(1n, 1n, 0n, 1n), bill(2n, 2n, 0n, 1n, true)] }));
    stubDownload();
    render(<App />);
    await user.click(await screen.findByRole("link", { name: "Cobranças" }));
    await waitFor(() => expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(1));
    const verifications = registry.verifyAdminAccess.mock.calls.length;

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
  });
});

describe("respostas atrasadas", () => {
  it("verificação de owner da conta anterior não autoriza a conta nova", async () => {
    const wallet = installWallet({ account: OWNER });
    const first = deferred<Address>();
    const second = deferred<Address>();
    registry.verifyAdminAccess.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot(OWNER));
    render(<App />);
    await waitFor(() => expect(registry.verifyAdminAccess).toHaveBeenCalledTimes(1));

    wallet.switchAccount(CUSTOMER);
    await waitFor(() => expect(registry.verifyAdminAccess).toHaveBeenCalledTimes(2));
    // A resposta antiga diria "owner"; ela pertence a outra conta e é descartada.
    await act(async () => first.resolve(OWNER));
    expect(panel()).toBeNull();
    expect(screen.getByText("Verificando permissões…")).toBeTruthy();

    await act(async () => second.resolve(OWNER));
    expect(screen.getByText("Esta carteira não é a administradora do registro")).toBeTruthy();
    expect(panel()).toBeNull();
    expect(registry.loadRegistrySnapshot).not.toHaveBeenCalled();
  });

  it("resposta antiga que chega por último não sobrescreve a verificação da conta atual", async () => {
    const wallet = installWallet({ account: OWNER });
    const first = deferred<Address>();
    const second = deferred<Address>();
    registry.verifyAdminAccess.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(<App />);
    await waitFor(() => expect(registry.verifyAdminAccess).toHaveBeenCalledTimes(1));
    wallet.switchAccount(CUSTOMER);
    await waitFor(() => expect(registry.verifyAdminAccess).toHaveBeenCalledTimes(2));
    await act(async () => second.resolve(OWNER));
    await act(async () => first.resolve(OWNER));
    expect(screen.getByText("Esta carteira não é a administradora do registro")).toBeTruthy();
    expect(panel()).toBeNull();
  });

  it("verificação iniciada antes da troca de rede não abre o painel", async () => {
    const wallet = installWallet({ account: OWNER });
    const check = deferred<Address>();
    registry.verifyAdminAccess.mockReturnValueOnce(check.promise);
    render(<App />);
    await waitFor(() => expect(registry.verifyAdminAccess).toHaveBeenCalledTimes(1));
    wallet.switchChain("0x1");
    await act(async () => check.resolve(OWNER));
    expect(screen.getByText("Rede incorreta")).toBeTruthy();
    expect(panel()).toBeNull();
  });

  it("snapshot carregado para a conta anterior não repovoa o painel da conta nova", async () => {
    const NEW_OWNER = CUSTOMER;
    const wallet = installWallet({ account: OWNER });
    const firstLoad = deferred<RegistrySnapshot>();
    const secondLoad = deferred<RegistrySnapshot>();
    registry.verifyAdminAccess.mockResolvedValueOnce(OWNER).mockResolvedValueOnce(NEW_OWNER);
    registry.loadRegistrySnapshot.mockReturnValueOnce(firstLoad.promise).mockReturnValueOnce(secondLoad.promise);
    render(<App />);
    await waitFor(() => expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(1));

    // A propriedade do registro mudou para a outra conta (ex.: novo deploy): ela também é autorizada.
    wallet.switchAccount(NEW_OWNER);
    await waitFor(() => expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(2));
    await act(async () => firstLoad.resolve(snapshot(OWNER, { meters: [meterView({ id: 77n, active: false })] })));
    expect(screen.queryByText("Medidor #77")).toBeNull();

    await act(async () => secondLoad.resolve(snapshot(NEW_OWNER, { meters: [meterView({ id: 88n, active: false })] })));
    expect(await screen.findByText("Medidor #88")).toBeTruthy();
    expect(screen.queryByText("Medidor #77")).toBeNull();
  });

  it("snapshot antigo que chega depois do atual não substitui os dados da conta nova", async () => {
    const NEW_OWNER = CUSTOMER;
    const wallet = installWallet({ account: OWNER });
    const firstLoad = deferred<RegistrySnapshot>();
    const secondLoad = deferred<RegistrySnapshot>();
    registry.verifyAdminAccess.mockResolvedValueOnce(OWNER).mockResolvedValueOnce(NEW_OWNER);
    registry.loadRegistrySnapshot.mockReturnValueOnce(firstLoad.promise).mockReturnValueOnce(secondLoad.promise);
    render(<App />);
    await waitFor(() => expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(1));
    wallet.switchAccount(NEW_OWNER);
    await waitFor(() => expect(registry.loadRegistrySnapshot).toHaveBeenCalledTimes(2));
    await act(async () => secondLoad.resolve(snapshot(NEW_OWNER, { meters: [meterView({ id: 88n, active: false })] })));
    await act(async () => firstLoad.resolve(snapshot(OWNER, { meters: [meterView({ id: 77n, active: false })] })));
    expect(screen.getByText("Medidor #88")).toBeTruthy();
    expect(screen.queryByText("Medidor #77")).toBeNull();
  });

  it("snapshot cujo owner não é mais a conta conectada fecha o painel", async () => {
    installWallet({ account: OWNER });
    registry.verifyAdminAccess.mockResolvedValue(OWNER);
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot(CUSTOMER));
    render(<App />);
    expect(await screen.findByText("Esta carteira não é a administradora do registro")).toBeTruthy();
    expect(panel()).toBeNull();
  });
});

describe("transações durante troca de conta", () => {
  // Escrita controlada pelo teste: cada fase só avança quando o teste libera.
  function controlledWrite() {
    const approved = deferred<void>();
    const mined = deferred<void>();
    let phase: (next: WritePhase) => void = () => undefined;
    registry.submitRegistryWrite.mockImplementation(async (_c: unknown, _cfg: unknown, _a: unknown, _p: unknown, _action: unknown, onPhase: (next: WritePhase) => void): Promise<WriteResult> => {
      phase = onPhase;
      onPhase({ phase: "preparing" });
      onPhase({ phase: "awaiting-wallet" });
      await approved.promise;
      onPhase({ phase: "submitted", hash: HASH(7) });
      onPhase({ phase: "confirming", hash: HASH(7) });
      await mined.promise;
      return { hash: HASH(7), receipt: receipt([]) };
    });
    return { approve: () => act(async () => approved.resolve()), mine: () => act(async () => mined.resolve()), phase: () => phase };
  }

  // Escrita administrativa qualquer (desativar o medidor #1), iniciada pela tela de medidores.
  async function startWriteAsOwner() {
    const wallet = installWallet({ account: OWNER });
    registry.verifyAdminAccess.mockImplementation(async () => OWNER);
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot(OWNER, { meters: [meterView({ id: 1n })] }));
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("link", { name: "Medidores" }));
    await user.click(await screen.findByRole("button", { name: "Detalhes" }));
    await user.click(await screen.findByRole("button", { name: "Desativar medidor" }));
    await user.click(await screen.findByRole("button", { name: "Confirmar" }));
    return wallet;
  }

  it("transação já enviada continua acompanhada até a confirmação mesmo após trocar para conta sem permissão", async () => {
    const write = controlledWrite();
    const wallet = await startWriteAsOwner();
    await write.approve();
    const loadsBefore = registry.loadRegistrySnapshot.mock.calls.length;

    wallet.switchAccount(CUSTOMER);
    expect(panel()).toBeNull();
    expect(await screen.findByText("Esta carteira não é a administradora do registro")).toBeTruthy();
    expect(document.querySelector('[data-phase="confirming"]')?.textContent).toContain(HASH(7));

    await write.mine();
    expect(document.querySelector('[data-phase="confirmed"]')?.textContent).toContain(HASH(7));
    expect(screen.queryByText(/interrompida/)).toBeNull();
    // A confirmação não recarrega dados para a conta nova, que não é administradora.
    expect(registry.loadRegistrySnapshot.mock.calls.length).toBe(loadsBefore);
  });

  it("operação ainda não enviada é marcada como interrompida; se a carteira enviar depois, o hash é acompanhado", async () => {
    const write = controlledWrite();
    const wallet = await startWriteAsOwner();
    await waitFor(() => expect(document.querySelector('[data-phase="awaiting-wallet"]')).toBeTruthy());

    wallet.switchAccount(CUSTOMER);
    expect(await screen.findByText(/Operação interrompida pela troca de conta/)).toBeTruthy();
    expect(panel()).toBeNull();

    await write.approve();
    expect(await screen.findByText(/Desativação de medidor enviada por/)).toBeTruthy();
    await write.mine();
    expect(await screen.findByText(/Desativação de medidor confirmada/)).toBeTruthy();
  });
});

describe("rotas do portal da distribuidora", () => {
  it("link direto sem permissão de owner fica no bloqueio de acesso", async () => {
    window.history.replaceState(null, "", "/medidores");
    installWallet({ account: CUSTOMER });
    registry.verifyAdminAccess.mockResolvedValue(OWNER);
    render(<App />);
    expect(await screen.findByText("Esta carteira não é a administradora do registro")).toBeTruthy();
    expect(panel()).toBeNull();
    expect(registry.loadRegistrySnapshot).not.toHaveBeenCalled();
  });

  it("link direto abre a tela; menu e voltar atualizam a URL sem recarregar o snapshot", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/cobrancas/");
    installWallet({ account: OWNER });
    registry.verifyAdminAccess.mockResolvedValue(OWNER);
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot(OWNER));
    render(<App />);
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
    installWallet({ account: OWNER });
    registry.verifyAdminAccess.mockResolvedValue(OWNER);
    registry.loadRegistrySnapshot.mockResolvedValue(snapshot(OWNER));
    render(<App />);
    expect(await screen.findByText("Página não encontrada")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ir para a visão geral" }).getAttribute("href")).toBe("/");
  });
});
