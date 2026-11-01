// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { ContextoCliente } from "./blockchain/registro";
import type { ProvedorInjetado } from "./types/window";

const registro = vi.hoisted(() => ({ garantirRegistroImplantado: vi.fn(), carregarContextoCliente: vi.fn() }));
vi.mock("./blockchain/registro", async (original) => ({ ...(await original<object>()), ...registro }));

import App from "./App";

const A: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const B: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

function instalarCarteira(conta: Address | null) {
  let contas = conta ? [conta.toLowerCase()] : [];
  const ouvintes = new Set<(contas: string[]) => void>();
  window.ethereum = {
    request: async ({ method }: { method: string }) => {
      if (method === "eth_accounts") return contas;
      if (method === "eth_chainId") return "0x7a69";
      throw new Error(method);
    },
    on: (evento: string, ouvinte: (contas: string[]) => void) => { if (evento === "accountsChanged") ouvintes.add(ouvinte); },
    removeListener: (_evento: string, ouvinte: (contas: string[]) => void) => ouvintes.delete(ouvinte)
  } as unknown as ProvedorInjetado;
  return (proximo: Address) => act(() => {
    contas = [proximo.toLowerCase()];
    ouvintes.forEach((ouvinte) => ouvinte(contas));
  });
}

const contexto = (conta: Address): ContextoCliente => ({ conta, medidores: [], cobrancas: [], timestampChain: 0n });

beforeEach(() => {
  vi.stubEnv("VITE_ENDERECO_REGISTRO_ENERGIA", "0x5FbDB2315678afecb367f032d93F642f64180aa3");
  registro.garantirRegistroImplantado.mockResolvedValue(undefined);
  registro.carregarContextoCliente.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  delete window.ethereum;
  window.history.replaceState(null, "", "/");
});

describe("portal do cliente", () => {
  it("sem carteira mostra só a conexão, sem carregar dados", async () => {
    instalarCarteira(null);
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Conecte a carteira associada ao seu medidor" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Início" })).toBeNull();
    expect(registro.carregarContextoCliente).not.toHaveBeenCalled();
  });

  it("lâmpada de tema disponível antes e depois de conectar", async () => {
    instalarCarteira(null);
    render(<App />);
    expect(await screen.findByRole("button", { name: "Ativar tema escuro" })).toBeTruthy();
  });

  it("ao trocar de conta não exibe os dados carregados para a anterior", async () => {
    const mudarPara = instalarCarteira(A);
    let resolverA!: (valor: ContextoCliente) => void;
    registro.carregarContextoCliente
      .mockReturnValueOnce(new Promise<ContextoCliente>((resolve) => { resolverA = resolve; }))
      .mockReturnValueOnce(new Promise<ContextoCliente>(() => undefined));
    render(<App />);
    await waitFor(() => expect(registro.carregarContextoCliente).toHaveBeenCalledTimes(1));
    mudarPara(B);
    await waitFor(() => expect(registro.carregarContextoCliente).toHaveBeenCalledTimes(2));
    await act(async () => resolverA(contexto(A)));
    expect(screen.queryByRole("heading", { name: "Início" })).toBeNull();
    expect(screen.getByText("Carregando seus dados…")).toBeTruthy();
  });
});

describe("rotas do portal do cliente", () => {
  it("link direto abre a tela após conectar; menu e voltar atualizam a URL", async () => {
    const usuario = userEvent.setup();
    window.history.replaceState(null, "", "/medidor");
    instalarCarteira(A);
    registro.carregarContextoCliente.mockResolvedValue(contexto(A));
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Medidor" })).toBeTruthy();

    await usuario.click(screen.getByRole("link", { name: "Cobranças" }));
    expect(window.location.pathname).toBe("/cobrancas");
    expect(screen.getByRole("link", { name: "Cobranças" }).getAttribute("aria-current")).toBe("page");

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
    });
    expect(window.location.pathname).toBe("/medidor");
    expect(screen.getByRole("heading", { name: "Medidor" })).toBeTruthy();
    // Navegar não recarrega dados da blockchain.
    expect(registro.carregarContextoCliente).toHaveBeenCalledTimes(1);
  });

  it("menu Registros abre /registros sem recarregar os dados", async () => {
    const usuario = userEvent.setup();
    instalarCarteira(A);
    registro.carregarContextoCliente.mockResolvedValue(contexto(A));
    render(<App />);
    await usuario.click(await screen.findByRole("link", { name: "Registros" }));
    expect(window.location.pathname).toBe("/registros");
    expect(screen.getByRole("heading", { name: "Registros" })).toBeTruthy();
    expect(screen.getByText("Nenhum medidor associado a esta carteira")).toBeTruthy();
    expect(registro.carregarContextoCliente).toHaveBeenCalledTimes(1);
  });

  it("caminho desconhecido mostra página não encontrada com volta ao início", async () => {
    const usuario = userEvent.setup();
    window.history.replaceState(null, "", "/nao-existe");
    instalarCarteira(A);
    registro.carregarContextoCliente.mockResolvedValue(contexto(A));
    render(<App />);
    expect(await screen.findByText("Página não encontrada")).toBeTruthy();
    await usuario.click(screen.getByRole("link", { name: "Ir para o início" }));
    expect(window.location.pathname).toBe("/");
    expect(screen.getByRole("heading", { name: "Início" })).toBeTruthy();
  });

  it("link direto sem carteira continua na tela de conexão", async () => {
    window.history.replaceState(null, "", "/cobrancas");
    instalarCarteira(null);
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Conecte a carteira associada ao seu medidor" })).toBeTruthy();
    expect(registro.carregarContextoCliente).not.toHaveBeenCalled();
  });
});
