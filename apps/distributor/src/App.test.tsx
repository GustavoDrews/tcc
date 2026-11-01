// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { Perfil } from "./auth/permissoes";
import type { RetratoRegistro, FaseEscrita } from "./blockchain/registro";
import { CLIENTE, HASH, cobranca, visaoMedidor, recibo } from "./test/dadosTeste";
import { instalarApiFalsa, problema, payloadSessao, type RespostaFalsa, type RotaFalsa } from "./test/apiFalsa";
import type { ProvedorInjetado } from "./types/window";

const registro = vi.hoisted(() => ({
  verificarAcessoAdministrador: vi.fn(),
  carregarRetratoRegistro: vi.fn(),
  enviarEscritaRegistro: vi.fn()
}));
vi.mock("./blockchain/registro", async (original) => ({ ...(await original<object>()), ...registro }));
// O RPC público é simulado: o receipt de uma operação feita pela API é conferido nele.
const chain = vi.hoisted(() => ({ waitForTransactionReceipt: vi.fn() }));
vi.mock("./blockchain/conexoes", async (original) => ({ ...(await original<object>()), criarClientePublicoRegistro: () => chain }));

import App from "./App";

const OWNER: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const LOCAL = "0x7a69";

function adiado<T>() {
  let resolve!: (valor: T) => void;
  const promessa = new Promise<T>((res) => { resolve = res; });
  return { promessa, resolve };
}

function retrato(alteracoes: Partial<RetratoRegistro> = {}): RetratoRegistro {
  return { owner: OWNER, tarifaWeiPorWh: 100n, medidores: [], cobrancas: [], timestampChain: 1_700_000_000n, ...alteracoes };
}

// Carteira do owner (só usada na governança: tarifa e operadores).
function instalarCarteira(conta: Address | null = OWNER) {
  window.ethereum = {
    request: async ({ method }: { method: string }) => {
      if (method === "eth_accounts") return conta ? [conta.toLowerCase()] : [];
      if (method === "eth_chainId") return LOCAL;
      if (method === "wallet_requestPermissions") return [{ capacidadePai: "eth_accounts" }];
      throw new Error(`método inesperado ${method}`);
    },
    on: () => undefined,
    removeListener: () => undefined
  } as unknown as ProvedorInjetado;
}

const operacao = (estado: "confirmada" | "desconhecida" | "pendente", hash = HASH(7)) => ({
  id: "00000000-0000-0000-0000-0000000000aa",
  tipo: "desativar_medidor",
  estado,
  solicitadoPor: "00000000-0000-0000-0000-000000000002",
  usuarioSolicitante: "gerente.teste",
  parametros: {},
  enderecoAssinante: null,
  nonce: null,
  hashTransacao: estado === "pendente" ? null : hash,
  numeroBloco: null,
  resultado: null,
  codigoErro: null,
  mensagemErro: null,
  criadoEm: "2026-10-29T12:00:00Z",
  atualizadoEm: "2026-10-29T12:00:00Z",
  confirmadoEm: null
});

function montarComo(perfil: Perfil | null, rotas: Record<string, RotaFalsa | RespostaFalsa> = {}) {
  const falso = instalarApiFalsa({
    "GET /v1/autenticacao/eu": perfil ? { json: payloadSessao(perfil) } : problema(401, "nao_autenticado", "Sem sessão."),
    "POST /v1/autenticacao/sair": { status: 204 },
    ...rotas
  });
  render(<App />);
  return falso;
}

const quadro = () => screen.queryByRole("navigation", { name: "Navegação principal" });
const portal = () => screen.findByRole("navigation", { name: "Navegação principal" });
const nomesLink = () => screen.getAllByRole("link").map((link) => link.textContent);

beforeEach(() => {
  vi.stubEnv("VITE_ENDERECO_REGISTRO_ENERGIA", "0x5FbDB2315678afecb367f032d93F642f64180aa3");
  registro.verificarAcessoAdministrador.mockReset().mockResolvedValue(OWNER);
  registro.carregarRetratoRegistro.mockReset().mockResolvedValue(retrato());
  registro.enviarEscritaRegistro.mockReset();
  chain.waitForTransactionReceipt.mockReset().mockResolvedValue(recibo([]));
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
function simularDownload() {
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:csv"), revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
}

describe("acesso ao portal da distribuidora", () => {
  it("sem sessão mostra só o login: não monta o portal, não pede carteira e não lê a blockchain", async () => {
    montarComo(null);
    expect(await screen.findByRole("heading", { name: "Entrar no portal" })).toBeTruthy();
    expect(quadro()).toBeNull();
    expect(registro.verificarAcessoAdministrador).not.toHaveBeenCalled();
    expect(registro.carregarRetratoRegistro).not.toHaveBeenCalled();
  });

  it("a lâmpada de tema funciona no login e no portal", async () => {
    const usuario = userEvent.setup();
    montarComo(null);
    // O entrar só existe depois da verificação da sessão; antes dela há uma tela de espera com outra lâmpada.
    await screen.findByRole("heading", { name: "Entrar no portal" });
    await usuario.click(screen.getByRole("button", { name: "Ativar tema escuro" }));
    expect(document.documentElement.dataset.tema).toBe("escuro");
    cleanup();

    montarComo("administrador");
    await portal();
    await usuario.click(screen.getByRole("button", { name: "Ativar tema claro" }));
    expect(document.documentElement.dataset.tema).toBe("claro");
    localStorage.clear();
  });

  it("administrador abre o portal com todas as telas e carrega o contrato uma vez", async () => {
    montarComo("administrador");
    await portal();
    expect(screen.getByRole("heading", { name: "Visão geral" })).toBeTruthy();
    expect(nomesLink()).toEqual(["Visão geral", "Medidores", "Cobranças", "Consumo", "Dispositivos", "Operações", "Carteiras", "Usuários", "Auditoria"]);
    expect(screen.getByText("Administrador")).toBeTruthy();
    await waitFor(() => expect(registro.carregarRetratoRegistro).toHaveBeenCalledTimes(1));
    expect(registro.verificarAcessoAdministrador).toHaveBeenCalledTimes(1);
  });

  it("gerente não vê Carteiras, Usuários nem Auditoria", async () => {
    montarComo("gerente");
    await portal();
    expect(nomesLink()).toEqual(["Visão geral", "Medidores", "Cobranças", "Consumo", "Dispositivos", "Operações"]);
  });

  it("funcionário não tem visão geral nem relatórios e abre direto em Medidores", async () => {
    montarComo("funcionario");
    await portal();
    expect(nomesLink()).toEqual(["Medidores", "Cobranças", "Operações"]);
    expect(screen.getByRole("heading", { name: "Medidores" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Visão geral" })).toBeNull();
  });

  it("link direto para uma tela sem permissão mostra o aviso e não consulta a API da tela", async () => {
    window.history.replaceState(null, "", "/usuarios");
    const falso = montarComo("gerente");
    expect(await screen.findByText("Sem permissão para esta tela")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Usuários" })).toBeNull();
    expect(falso.chamadasPara("GET", "/v1/usuarios")).toHaveLength(0);
  });

  it("senha provisória bloqueia o portal inteiro até ser trocada", async () => {
    instalarApiFalsa({ "GET /v1/autenticacao/eu": { json: payloadSessao("funcionario", { precisaTrocarSenha: true }) } });
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Defina a sua senha" })).toBeTruthy();
    expect(quadro()).toBeNull();
    expect(registro.carregarRetratoRegistro).not.toHaveBeenCalled();
  });

  it("Sair encerra a sessão no servidor e volta ao login", async () => {
    const usuario = userEvent.setup();
    const falso = montarComo("administrador");
    await portal();
    await usuario.click(screen.getByRole("button", { name: "Sair" }));
    expect(await screen.findByRole("heading", { name: "Entrar no portal" })).toBeTruthy();
    expect(quadro()).toBeNull();
    expect(falso.chamadasPara("POST", "/v1/autenticacao/sair")).toHaveLength(1);
  });

  it("sessão revogada no servidor volta ao login com aviso, sem manter o portal aberto", async () => {
    window.history.replaceState(null, "", "/operacoes");
    montarComo("administrador", { "GET /v1/operacoes": problema(401, "nao_autenticado", "Sessão ausente ou expirada.") });
    expect(await screen.findByRole("heading", { name: "Entrar no portal" })).toBeTruthy();
    expect(screen.getByText(/Sua sessão terminou/)).toBeTruthy();
    expect(quadro()).toBeNull();
  });
});

describe("filtros e exportação não tocam a blockchain", () => {
  it("filtrar, buscar, ordenar e exportar cobranças não recarrega o snapshot nem envia transação ou pedido à API", async () => {
    const usuario = userEvent.setup();
    registro.carregarRetratoRegistro.mockResolvedValue(retrato({ cobrancas: [cobranca(1n, 1n, 0n, 1n), cobranca(2n, 2n, 0n, 1n, true)] }));
    simularDownload();
    const falso = montarComo("administrador");
    await usuario.click(await screen.findByRole("link", { name: "Cobranças" }));
    await waitFor(() => expect(registro.carregarRetratoRegistro).toHaveBeenCalledTimes(1));
    const verificacoes = registro.verificarAcessoAdministrador.mock.calls.length;
    const chamadasApi = falso.chamadas.length;

    await usuario.selectOptions(await screen.findByLabelText("Status"), "paga");
    await usuario.selectOptions(screen.getByLabelText("Medidor"), "2");
    await usuario.type(screen.getByPlaceholderText(/Buscar por cobrança/), "#2");
    await usuario.click(screen.getByRole("button", { name: /Valor/ }));
    await usuario.click(screen.getByRole("button", { name: "Exportar para Excel" }));
    await usuario.click(screen.getByRole("button", { name: "Alterar tarifa" }));
    await usuario.click(screen.getByRole("button", { name: "Fechar" }));

    expect(registro.carregarRetratoRegistro).toHaveBeenCalledTimes(1);
    expect(registro.verificarAcessoAdministrador).toHaveBeenCalledTimes(verificacoes);
    expect(registro.enviarEscritaRegistro).not.toHaveBeenCalled();
    expect(falso.chamadas).toHaveLength(chamadasApi);
  });
});

describe("carga do contrato", () => {
  it("falha na verificação (RPC em outra rede, contrato ausente) mostra o erro e permite tentar de novo", async () => {
    const usuario = userEvent.setup();
    registro.verificarAcessoAdministrador.mockRejectedValueOnce(new Error("Registro não encontrado no endereço configurado."));
    montarComo("administrador");
    expect(await screen.findByText("Não foi possível carregar os dados")).toBeTruthy();
    expect(screen.getByText(/Registro não encontrado/)).toBeTruthy();
    expect(registro.carregarRetratoRegistro).not.toHaveBeenCalled();

    await usuario.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(registro.carregarRetratoRegistro).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Não foi possível carregar os dados")).toBeNull();
  });

  it("resposta antiga que chega depois da atual não sobrescreve os dados (StrictMode dispara duas cargas)", async () => {
    const primeiro = adiado<RetratoRegistro>();
    const segundo = adiado<RetratoRegistro>();
    registro.carregarRetratoRegistro.mockReturnValueOnce(primeiro.promessa).mockReturnValueOnce(segundo.promessa);
    instalarApiFalsa({ "GET /v1/autenticacao/eu": { json: payloadSessao("administrador") } });
    render(<StrictMode><App /></StrictMode>);
    await waitFor(() => expect(registro.carregarRetratoRegistro).toHaveBeenCalledTimes(2));

    await act(async () => segundo.resolve(retrato({ medidores: [visaoMedidor({ id: 88n, ativo: false })] })));
    await act(async () => primeiro.resolve(retrato({ medidores: [visaoMedidor({ id: 77n, ativo: false })] })));
    expect(await screen.findByText("Medidor #88")).toBeTruthy();
    expect(screen.queryByText("Medidor #77")).toBeNull();
  });

  it("sessão encerrada durante a carga descarta a resposta e não reabre o portal", async () => {
    const usuario = userEvent.setup();
    const carregar = adiado<RetratoRegistro>();
    registro.carregarRetratoRegistro.mockReturnValueOnce(carregar.promessa);
    montarComo("administrador");
    await portal();
    await usuario.click(screen.getByRole("button", { name: "Sair" }));
    expect(await screen.findByRole("heading", { name: "Entrar no portal" })).toBeTruthy();

    await act(async () => carregar.resolve(retrato({ medidores: [visaoMedidor({ id: 77n, ativo: false })] })));
    expect(screen.queryByText("Medidor #77")).toBeNull();
    expect(quadro()).toBeNull();
  });
});

describe("escritas do dia a dia pela API", () => {
  async function abrirDetalheMedidor(perfil: Perfil, rotas: Record<string, RotaFalsa | RespostaFalsa> = {}, visao = visaoMedidor({ id: 1n })) {
    const usuario = userEvent.setup();
    registro.carregarRetratoRegistro.mockResolvedValue(retrato({ medidores: [visao] }));
    const falso = montarComo(perfil, rotas);
    await usuario.click(await screen.findByRole("link", { name: "Medidores" }));
    await usuario.click(await screen.findByRole("button", { name: "Detalhes" }));
    return { usuario, falso };
  }

  async function desativar(usuario: ReturnType<typeof userEvent.setup>) {
    await usuario.click(await screen.findByRole("button", { name: "Desativar medidor" }));
    await usuario.click(await screen.findByRole("button", { name: "Confirmar" }));
  }

  it("gerente desativa o medidor pela API (CSRF e chave de idempotência), confere o receipt e não usa a carteira", async () => {
    const { usuario, falso } = await abrirDetalheMedidor("gerente", { "POST /v1/medidores/1/desativar": { status: 201, json: operacao("confirmada") } });
    await desativar(usuario);

    await waitFor(() => expect(document.querySelector('[data-fase="confirmada"]')?.textContent).toContain(HASH(7)));
    const [chamada] = falso.chamadasPara("POST", "/v1/medidores/1/desativar");
    expect(chamada.cabecalhos["X-CSRF-Token"]).toBe("csrf-de-teste");
    expect(chamada.cabecalhos["Idempotency-Key"]).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
    expect(chain.waitForTransactionReceipt).toHaveBeenCalledWith(expect.objectContaining({ hash: HASH(7) }));
    expect(registro.enviarEscritaRegistro).not.toHaveBeenCalled();
    // Depois de confirmar, os dados são lidos de novo do contrato.
    await waitFor(() => expect(registro.carregarRetratoRegistro).toHaveBeenCalledTimes(2));
  });

  it("erro de regra do contrato devolvido pela API aparece traduzido, sem transação", async () => {
    const { usuario } = await abrirDetalheMedidor("gerente", {
      "POST /v1/medidores/1/desativar": problema(409, "contrato_reverteu", "Operação recusada pelo contrato.", { erroContrato: "MedidorInvalido" })
    });
    await desativar(usuario);
    expect(await screen.findByText("Medidor não encontrado.")).toBeTruthy();
    expect(chain.waitForTransactionReceipt).not.toHaveBeenCalled();
  });

  it("conta operacional da API sem autorização no contrato orienta a avisar um administrador", async () => {
    const { usuario } = await abrirDetalheMedidor("gerente", {
      "POST /v1/medidores/1/desativar": problema(503, "relayer_nao_autorizado", "A conta operacional não está autorizada.")
    });
    await desativar(usuario);
    expect(await screen.findByText(/conta operacional da API não está autorizada/)).toBeTruthy();
  });

  it("perfil sem permissão (API responde 403) mostra o aviso e nada é enviado à rede", async () => {
    const { usuario } = await abrirDetalheMedidor("gerente", { "POST /v1/medidores/1/desativar": problema(403, "proibido", "Sem permissão para esta operação.") });
    await desativar(usuario);
    expect(await screen.findByText("Seu perfil não tem permissão para esta operação.")).toBeTruthy();
    expect(chain.waitForTransactionReceipt).not.toHaveBeenCalled();
  });

  it("resultado desconhecido (202 com hash) pede conferência em vez de repetir a operação", async () => {
    const { usuario, falso } = await abrirDetalheMedidor("gerente", { "POST /v1/medidores/1/desativar": { status: 202, json: operacao("desconhecida") } });
    await desativar(usuario);
    expect(await screen.findByText(/confirmação não pôde ser verificada/)).toBeTruthy();
    expect(falso.chamadasPara("POST", "/v1/medidores/1/desativar")).toHaveLength(1);
  });

  it("funcionário vê só o que pode: associa o primeiro cliente, mas não desativa nem corrige versão", async () => {
    await abrirDetalheMedidor("funcionario", {}, visaoMedidor({ id: 1n, cliente: null }));
    expect(screen.getByRole("button", { name: "Associar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Desativar medidor" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Corrigir versão" })).toBeNull();
    expect(screen.getByRole("button", { name: "Cadastrar medidor" })).toBeTruthy();
  });

  it("funcionário gera cobranças, mas não vê tarifa nem cancelamento; gerente cancela, mas não altera a tarifa", async () => {
    registro.carregarRetratoRegistro.mockResolvedValue(retrato({ cobrancas: [cobranca(1n, 1n, 0n, 1n)] }));
    window.history.replaceState(null, "", "/cobrancas");
    montarComo("funcionario");
    await screen.findByRole("button", { name: "Gerar em lote" });
    expect(screen.queryByRole("button", { name: "Alterar tarifa" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Cancelar cobrança/ })).toBeNull();
    cleanup();

    montarComo("gerente");
    await screen.findByRole("button", { name: /Cancelar cobrança #1/ });
    expect(screen.queryByRole("button", { name: "Alterar tarifa" })).toBeNull();
  });
});

describe("governança assinada pela carteira do owner", () => {
  async function abrirFormularioTarifa(rotas: Record<string, RotaFalsa | RespostaFalsa> = {}) {
    const usuario = userEvent.setup();
    window.history.replaceState(null, "", "/cobrancas");
    const falso = montarComo("administrador", rotas);
    await usuario.click(await screen.findByRole("button", { name: "Alterar tarifa" }));
    const entrada = screen.getByLabelText(/Wei por Wh/);
    await usuario.clear(entrada);
    await usuario.type(entrada, "200");
    await usuario.click(screen.getByRole("button", { name: "Salvar tarifa" }));
    await usuario.click(screen.getByRole("button", { name: "Confirmar" }));
    return { usuario, falso };
  }

  const assinado = () => registro.enviarEscritaRegistro.mockImplementation(async (_c: unknown, _cfg: unknown, _a: unknown, _p: unknown, _acao: unknown, onFase: (fase: FaseEscrita) => void) => {
    onFase({ fase: "aguardando-carteira" });
    onFase({ fase: "enviada", hash: HASH(9) });
    return { hash: HASH(9), receipt: recibo([]) };
  });

  it("tarifa é assinada na carteira do owner e só depois registrada na API; o relayer não participa", async () => {
    instalarCarteira(OWNER);
    assinado();
    const { falso } = await abrirFormularioTarifa({ "POST /v1/governanca/transacoes": { status: 201, json: { id: "x" } } });

    await waitFor(() => expect(falso.chamadasPara("POST", "/v1/governanca/transacoes")).toHaveLength(1));
    expect(registro.enviarEscritaRegistro).toHaveBeenCalledTimes(1);
    const [, , conta, , acao] = registro.enviarEscritaRegistro.mock.calls[0];
    expect(conta).toBe(OWNER);
    expect(acao).toEqual({ functionName: "setTarifa", args: [200n] });
    expect(falso.chamadasPara("POST", "/v1/governanca/transacoes")[0].corpo).toEqual({ hashTransacao: HASH(9) });
    expect(falso.chamadas.filter((chamada) => chamada.metodo !== "GET" && !chamada.caminho.startsWith("/v1/governanca") && !chamada.caminho.startsWith("/v1/autenticacao"))).toHaveLength(0);
  });

  it("transação minerada que a API não registrou fica visível e pode ser registrada de novo", async () => {
    instalarCarteira(OWNER);
    assinado();
    let tentativas = 0;
    const { usuario, falso } = await abrirFormularioTarifa({
      "POST /v1/governanca/transacoes": () => (++tentativas === 1 ? problema(503, "chain_indisponivel", "Rede fora do ar.") : { status: 201, json: { id: "x" } })
    });

    expect(await screen.findByText("Transação confirmada, mas ainda não registrada no portal")).toBeTruthy();
    await usuario.click(screen.getByRole("button", { name: "Registrar agora" }));
    await waitFor(() => expect(screen.queryByText("Transação confirmada, mas ainda não registrada no portal")).toBeNull());
    expect(falso.chamadasPara("POST", "/v1/governanca/transacoes")).toHaveLength(2);
  });

  it("carteira que não é a do owner não envia nada e explica o motivo", async () => {
    instalarCarteira(CLIENTE);
    const { falso } = await abrirFormularioTarifa();
    expect(await screen.findByText(/Esta operação é do owner do registro/)).toBeTruthy();
    expect(registro.enviarEscritaRegistro).not.toHaveBeenCalled();
    expect(falso.chamadasPara("POST", "/v1/governanca/transacoes")).toHaveLength(0);
  });

  it("sem extensão de carteira, a tarifa não é enviada por nenhum outro caminho", async () => {
    const { falso } = await abrirFormularioTarifa();
    expect(await screen.findByText(/Nenhuma carteira digital encontrada/)).toBeTruthy();
    expect(registro.enviarEscritaRegistro).not.toHaveBeenCalled();
    expect(falso.chamadas.filter((chamada) => chamada.metodo === "POST" && chamada.caminho !== "/v1/autenticacao/sair")).toHaveLength(0);
  });
});

describe("rotas do portal da distribuidora", () => {
  it("link direto abre a tela; menu e voltar atualizam a URL sem recarregar o snapshot", async () => {
    const usuario = userEvent.setup();
    window.history.replaceState(null, "", "/cobrancas/");
    montarComo("administrador");
    expect(await screen.findByRole("heading", { name: "Cobranças" })).toBeTruthy();

    await usuario.click(screen.getByRole("link", { name: "Visão geral" }));
    expect(window.location.pathname).toBe("/");
    expect(screen.getByRole("heading", { name: "Visão geral" })).toBeTruthy();

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
    });
    expect(screen.getByRole("heading", { name: "Cobranças" })).toBeTruthy();
    expect(registro.carregarRetratoRegistro).toHaveBeenCalledTimes(1);
  });

  it("caminho desconhecido mostra página não encontrada", async () => {
    window.history.replaceState(null, "", "/medidores/1");
    montarComo("administrador");
    expect(await screen.findByText("Página não encontrada")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ir para o início" }).getAttribute("href")).toBe("/");
  });
});
