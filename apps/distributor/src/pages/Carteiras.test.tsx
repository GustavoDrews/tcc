// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENTE, HASH } from "../test/dadosTeste";
import { problema } from "../test/apiFalsa";
import { renderizarComo } from "../test/renderizarComo";
import { Carteiras } from "./Carteiras";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const RELAYER = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const OWNER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

const carteira = (id: string, endereco: string, rotulo: string, extra: Record<string, unknown> = {}) => ({
  id,
  endereco,
  rotulo,
  criadoPor: "00000000-0000-0000-0000-000000000001",
  criadoEm: "2026-10-20T10:00:00Z",
  autorizada: false,
  isRelayer: false,
  ...extra
});

const status = (relayer: Record<string, unknown> = { endereco: RELAYER, autorizada: true, isOwner: false }) => ({
  json: { chainId: 31337, enderecoRegistro: "0x5FbDB2315678afecb367f032d93F642f64180aa3", owner: OWNER, pausado: false, tarifaWeiPorWh: "100", relayer }
});

const rotas = (carteiras: unknown[], relayer?: Record<string, unknown>) => ({
  "GET /v1/carteiras": { json: carteiras },
  "GET /v1/blockchain/estado": status(relayer)
});

const montar = (onGovernanca = vi.fn().mockResolvedValue(true), desativado = false) => ({ onGovernanca, disabled: desativado });

// Dentro da tabela: o botão e o rótulo da carteira também aparecem em outros trechos da página.
const linhaDe = async (rotulo: string) => within((await screen.findByText(rotulo)).closest("tr") as HTMLElement);

describe("página de carteiras", () => {
  it("mostra a conta operacional da API e se o contrato a autoriza", async () => {
    const props = montar();
    renderizarComo("administrador", <Carteiras {...props} />, rotas([carteira("1", RELAYER, "API (relayer)", { autorizada: true, isRelayer: true })]));
    expect(await screen.findByText(RELAYER)).toBeTruthy();
    expect(screen.getByText(OWNER)).toBeTruthy();
    expect(screen.queryByText("A conta operacional não está autorizada")).toBeNull();
    const linha = await linhaDe("API (relayer)");
    expect(linha.getByText("Autorizada")).toBeTruthy();
    expect(linha.getByText("Conta operacional da API")).toBeTruthy();
  });

  it("avisa quando a conta operacional não está autorizada ou não foi configurada", async () => {
    renderizarComo("administrador", <Carteiras {...montar()} />, rotas([], { endereco: RELAYER, autorizada: false, isOwner: false }));
    expect(await screen.findByText("A conta operacional não está autorizada")).toBeTruthy();
    cleanup();

    renderizarComo("administrador", <Carteiras {...montar()} />, rotas([], { endereco: null, autorizada: false, isOwner: false }));
    expect(await screen.findByText(/A API não tem conta operacional configurada/)).toBeTruthy();
  });

  it("cadastrar não autoriza nada: só envia endereço e rótulo e recarrega a lista", async () => {
    const usuario = userEvent.setup();
    const falso = renderizarComo("administrador", <Carteiras {...montar()} />, { ...rotas([]), "POST /v1/carteiras": { status: 201, json: carteira("2", CLIENTE, "Reserva") } });
    await usuario.type(await screen.findByLabelText(/Endereço/), `  ${CLIENTE} `);
    await usuario.type(screen.getByLabelText(/Rótulo/), "Reserva");
    await usuario.click(screen.getByRole("button", { name: "Cadastrar" }));
    await waitFor(() => expect(falso.chamadasPara("POST", "/v1/carteiras")).toHaveLength(1));
    expect(falso.chamadasPara("POST", "/v1/carteiras")[0].corpo).toEqual({ endereco: CLIENTE, rotulo: "Reserva" });
    await waitFor(() => expect(falso.chamadasPara("GET", "/v1/carteiras")).toHaveLength(2));
  });

  it("endereço recusado pelo servidor (checksum) aparece como erro", async () => {
    const usuario = userEvent.setup();
    renderizarComo("administrador", <Carteiras {...montar()} />, { ...rotas([]), "POST /v1/carteiras": problema(422, "erro_validacao", "Endereço inválido.") });
    await usuario.type(await screen.findByLabelText(/Endereço/), "0xabc");
    await usuario.type(screen.getByLabelText(/Rótulo/), "Teste");
    await usuario.click(screen.getByRole("button", { name: "Cadastrar" }));
    expect(await screen.findByText("Os dados informados não foram aceitos pelo servidor.")).toBeTruthy();
  });

  it("autorizar outra carteira avisa do acesso direto e só assina depois da confirmação; recarrega ao confirmar", async () => {
    const usuario = userEvent.setup();
    const props = montar();
    const falso = renderizarComo("administrador", <Carteiras {...props} />, rotas([carteira("2", CLIENTE, "Reserva")]));
    await usuario.click(await screen.findByRole("button", { name: "Autorizar Reserva" }));
    expect(screen.getByText(/fora das permissões do portal/)).toBeTruthy();
    expect(props.onGovernanca).not.toHaveBeenCalled();

    await usuario.click(screen.getByRole("button", { name: "Continuar e assinar na carteira" }));
    await waitFor(() => expect(props.onGovernanca).toHaveBeenCalledWith({ functionName: "autorizarOperador", args: [CLIENTE] }));
    await waitFor(() => expect(falso.chamadasPara("GET", "/v1/blockchain/estado")).toHaveLength(2));
    expect(falso.chamadasPara("GET", "/v1/carteiras")).toHaveLength(2);
  });

  it("transação não confirmada não recarrega a lista", async () => {
    const usuario = userEvent.setup();
    const props = montar(vi.fn().mockResolvedValue(false));
    const falso = renderizarComo("administrador", <Carteiras {...props} />, rotas([carteira("2", CLIENTE, "Reserva")]));
    await usuario.click(await screen.findByRole("button", { name: "Autorizar Reserva" }));
    await usuario.click(screen.getByRole("button", { name: "Continuar e assinar na carteira" }));
    await waitFor(() => expect(props.onGovernanca).toHaveBeenCalled());
    expect(falso.chamadasPara("GET", "/v1/carteiras")).toHaveLength(1);
  });

  it("revogar a conta operacional avisa que as operações do portal param", async () => {
    const usuario = userEvent.setup();
    const props = montar();
    renderizarComo("administrador", <Carteiras {...props} />, rotas([carteira("1", RELAYER, "API (relayer)", { autorizada: true, isRelayer: true })]));
    await usuario.click(await screen.findByRole("button", { name: "Revogar API (relayer)" }));
    expect(screen.getByText(/nenhuma operação do portal será executada/)).toBeTruthy();
    await usuario.click(screen.getByRole("button", { name: "Continuar e assinar na carteira" }));
    await waitFor(() => expect(props.onGovernanca).toHaveBeenCalledWith({ functionName: "revogarOperador", args: [RELAYER] }));
  });

  it("com outra operação em andamento, as ações de governança ficam desabilitadas", async () => {
    renderizarComo("administrador", <Carteiras {...montar(vi.fn(), true)} />, rotas([carteira("2", CLIENTE, "Reserva")]));
    expect((await screen.findByRole("button", { name: "Autorizar Reserva" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("registra pelo código uma transação do owner que não ficou registrada", async () => {
    const usuario = userEvent.setup();
    const falso = renderizarComo("administrador", <Carteiras {...montar()} />, { ...rotas([]), "POST /v1/governanca/transacoes": { status: 201, json: { id: "x" } } });
    const campo = await screen.findByLabelText(/Código da transação/);
    const enviar = screen.getByRole("button", { name: "Registrar" }) as HTMLButtonElement;
    await usuario.type(campo, "0x123");
    expect(enviar.disabled).toBe(true);
    await usuario.clear(campo);
    await usuario.type(campo, HASH(0xcd));
    await usuario.click(enviar);
    expect(await screen.findByText("Transação registrada no portal.")).toBeTruthy();
    expect(falso.chamadasPara("POST", "/v1/governanca/transacoes")[0].corpo).toEqual({ hashTransacao: HASH(0xcd) });
  });

  it("evidência recusada pelo servidor (transação de outra conta) aparece como erro", async () => {
    const usuario = userEvent.setup();
    renderizarComo("administrador", <Carteiras {...montar()} />, { ...rotas([]), "POST /v1/governanca/transacoes": problema(422, "transacao_nao_e_do_owner", "A transação não foi assinada pelo owner.") });
    await usuario.type(await screen.findByLabelText(/Código da transação/), HASH(0xcd));
    await usuario.click(screen.getByRole("button", { name: "Registrar" }));
    expect(await screen.findByText("A transação não foi assinada pelo owner.")).toBeTruthy();
  });
});
