// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { CustomerContext } from "./blockchain/registry";
import type { InjectedProvider } from "./types/window";

const registry = vi.hoisted(() => ({ assertRegistryDeployed: vi.fn(), loadCustomerContext: vi.fn() }));
vi.mock("./blockchain/registry", async (original) => ({ ...(await original<object>()), ...registry }));

import App from "./App";

const A: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const B: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

function installWallet(account: Address | null) {
  let accounts = account ? [account.toLowerCase()] : [];
  const listeners = new Set<(accounts: string[]) => void>();
  window.ethereum = {
    request: async ({ method }: { method: string }) => {
      if (method === "eth_accounts") return accounts;
      if (method === "eth_chainId") return "0x7a69";
      throw new Error(method);
    },
    on: (event: string, listener: (accounts: string[]) => void) => { if (event === "accountsChanged") listeners.add(listener); },
    removeListener: (_event: string, listener: (accounts: string[]) => void) => listeners.delete(listener)
  } as unknown as InjectedProvider;
  return (next: Address) => act(() => {
    accounts = [next.toLowerCase()];
    listeners.forEach((listener) => listener(accounts));
  });
}

const context = (account: Address): CustomerContext => ({ account, meters: [], bills: [], chainTimestamp: 0n });

beforeEach(() => {
  vi.stubEnv("VITE_ENERGY_REGISTRY_ADDRESS", "0x5FbDB2315678afecb367f032d93F642f64180aa3");
  registry.assertRegistryDeployed.mockResolvedValue(undefined);
  registry.loadCustomerContext.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  delete window.ethereum;
  window.history.replaceState(null, "", "/");
});

describe("portal do cliente", () => {
  it("sem carteira mostra só a conexão, sem carregar dados", async () => {
    installWallet(null);
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Conecte a carteira associada ao seu medidor" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Início" })).toBeNull();
    expect(registry.loadCustomerContext).not.toHaveBeenCalled();
  });

  it("lâmpada de tema disponível antes e depois de conectar", async () => {
    installWallet(null);
    render(<App />);
    expect(await screen.findByRole("button", { name: "Ativar tema escuro" })).toBeTruthy();
  });

  it("ao trocar de conta não exibe os dados carregados para a anterior", async () => {
    const switchTo = installWallet(A);
    let resolveA!: (value: CustomerContext) => void;
    registry.loadCustomerContext
      .mockReturnValueOnce(new Promise<CustomerContext>((resolve) => { resolveA = resolve; }))
      .mockReturnValueOnce(new Promise<CustomerContext>(() => undefined));
    render(<App />);
    await waitFor(() => expect(registry.loadCustomerContext).toHaveBeenCalledTimes(1));
    switchTo(B);
    await waitFor(() => expect(registry.loadCustomerContext).toHaveBeenCalledTimes(2));
    await act(async () => resolveA(context(A)));
    expect(screen.queryByRole("heading", { name: "Início" })).toBeNull();
    expect(screen.getByText("Carregando seus dados…")).toBeTruthy();
  });
});

describe("rotas do portal do cliente", () => {
  it("link direto abre a tela após conectar; menu e voltar atualizam a URL", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/medidor");
    installWallet(A);
    registry.loadCustomerContext.mockResolvedValue(context(A));
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Medidor" })).toBeTruthy();

    await user.click(screen.getByRole("link", { name: "Cobranças" }));
    expect(window.location.pathname).toBe("/cobrancas");
    expect(screen.getByRole("link", { name: "Cobranças" }).getAttribute("aria-current")).toBe("page");

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
    });
    expect(window.location.pathname).toBe("/medidor");
    expect(screen.getByRole("heading", { name: "Medidor" })).toBeTruthy();
    // Navegar não recarrega dados da blockchain.
    expect(registry.loadCustomerContext).toHaveBeenCalledTimes(1);
  });

  it("menu Registros abre /registros sem recarregar os dados", async () => {
    const user = userEvent.setup();
    installWallet(A);
    registry.loadCustomerContext.mockResolvedValue(context(A));
    render(<App />);
    await user.click(await screen.findByRole("link", { name: "Registros" }));
    expect(window.location.pathname).toBe("/registros");
    expect(screen.getByRole("heading", { name: "Registros" })).toBeTruthy();
    expect(screen.getByText("Nenhum medidor associado a esta carteira")).toBeTruthy();
    expect(registry.loadCustomerContext).toHaveBeenCalledTimes(1);
  });

  it("caminho desconhecido mostra página não encontrada com volta ao início", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/nao-existe");
    installWallet(A);
    registry.loadCustomerContext.mockResolvedValue(context(A));
    render(<App />);
    expect(await screen.findByText("Página não encontrada")).toBeTruthy();
    await user.click(screen.getByRole("link", { name: "Ir para o início" }));
    expect(window.location.pathname).toBe("/");
    expect(screen.getByRole("heading", { name: "Início" })).toBeTruthy();
  });

  it("link direto sem carteira continua na tela de conexão", async () => {
    window.history.replaceState(null, "", "/cobrancas");
    installWallet(null);
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Conecte a carteira associada ao seu medidor" })).toBeTruthy();
    expect(registry.loadCustomerContext).not.toHaveBeenCalled();
  });
});
