// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CUSTOMER, HASH } from "../test/fixtures";
import { problem } from "../test/fakeApi";
import { renderAs } from "../test/renderAs";
import { Wallets } from "./Wallets";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const RELAYER = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const OWNER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

const wallet = (id: string, address: string, label: string, extra: Record<string, unknown> = {}) => ({
  id,
  address,
  label,
  createdBy: "00000000-0000-0000-0000-000000000001",
  createdAt: "2026-10-20T10:00:00Z",
  authorized: false,
  isRelayer: false,
  ...extra
});

const status = (relayer: Record<string, unknown> = { address: RELAYER, authorized: true, isOwner: false }) => ({
  json: { chainId: 31337, registryAddress: "0x5FbDB2315678afecb367f032d93F642f64180aa3", owner: OWNER, paused: false, tariffWeiPerWh: "100", relayer }
});

const routes = (wallets: unknown[], relayer?: Record<string, unknown>) => ({
  "GET /v1/wallets": { json: wallets },
  "GET /v1/chain/status": status(relayer)
});

const mount = (onGovernance = vi.fn().mockResolvedValue(true), disabled = false) => ({ onGovernance, disabled });

// Dentro da tabela: o botão e o rótulo da carteira também aparecem em outros trechos da página.
const rowOf = async (label: string) => within((await screen.findByText(label)).closest("tr") as HTMLElement);

describe("página de carteiras", () => {
  it("mostra a conta operacional da API e se o contrato a autoriza", async () => {
    const props = mount();
    renderAs("admin", <Wallets {...props} />, routes([wallet("1", RELAYER, "API (relayer)", { authorized: true, isRelayer: true })]));
    expect(await screen.findByText(RELAYER)).toBeTruthy();
    expect(screen.getByText(OWNER)).toBeTruthy();
    expect(screen.queryByText("A conta operacional não está autorizada")).toBeNull();
    const row = await rowOf("API (relayer)");
    expect(row.getByText("Autorizada")).toBeTruthy();
    expect(row.getByText("Conta operacional da API")).toBeTruthy();
  });

  it("avisa quando a conta operacional não está autorizada ou não foi configurada", async () => {
    renderAs("admin", <Wallets {...mount()} />, routes([], { address: RELAYER, authorized: false, isOwner: false }));
    expect(await screen.findByText("A conta operacional não está autorizada")).toBeTruthy();
    cleanup();

    renderAs("admin", <Wallets {...mount()} />, routes([], { address: null, authorized: false, isOwner: false }));
    expect(await screen.findByText(/A API não tem conta operacional configurada/)).toBeTruthy();
  });

  it("cadastrar não autoriza nada: só envia endereço e rótulo e recarrega a lista", async () => {
    const user = userEvent.setup();
    const fake = renderAs("admin", <Wallets {...mount()} />, { ...routes([]), "POST /v1/wallets": { status: 201, json: wallet("2", CUSTOMER, "Reserva") } });
    await user.type(await screen.findByLabelText(/Endereço/), `  ${CUSTOMER} `);
    await user.type(screen.getByLabelText(/Rótulo/), "Reserva");
    await user.click(screen.getByRole("button", { name: "Cadastrar" }));
    await waitFor(() => expect(fake.callsTo("POST", "/v1/wallets")).toHaveLength(1));
    expect(fake.callsTo("POST", "/v1/wallets")[0].body).toEqual({ address: CUSTOMER, label: "Reserva" });
    await waitFor(() => expect(fake.callsTo("GET", "/v1/wallets")).toHaveLength(2));
  });

  it("endereço recusado pelo servidor (checksum) aparece como erro", async () => {
    const user = userEvent.setup();
    renderAs("admin", <Wallets {...mount()} />, { ...routes([]), "POST /v1/wallets": problem(422, "validation_error", "Endereço inválido.") });
    await user.type(await screen.findByLabelText(/Endereço/), "0xabc");
    await user.type(screen.getByLabelText(/Rótulo/), "Teste");
    await user.click(screen.getByRole("button", { name: "Cadastrar" }));
    expect(await screen.findByText("Os dados informados não foram aceitos pelo servidor.")).toBeTruthy();
  });

  it("autorizar outra carteira avisa do acesso direto e só assina depois da confirmação; recarrega ao confirmar", async () => {
    const user = userEvent.setup();
    const props = mount();
    const fake = renderAs("admin", <Wallets {...props} />, routes([wallet("2", CUSTOMER, "Reserva")]));
    await user.click(await screen.findByRole("button", { name: "Autorizar Reserva" }));
    expect(screen.getByText(/fora das permissões do portal/)).toBeTruthy();
    expect(props.onGovernance).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Continuar e assinar na carteira" }));
    await waitFor(() => expect(props.onGovernance).toHaveBeenCalledWith({ functionName: "authorizeOperator", args: [CUSTOMER] }));
    await waitFor(() => expect(fake.callsTo("GET", "/v1/chain/status")).toHaveLength(2));
    expect(fake.callsTo("GET", "/v1/wallets")).toHaveLength(2);
  });

  it("transação não confirmada não recarrega a lista", async () => {
    const user = userEvent.setup();
    const props = mount(vi.fn().mockResolvedValue(false));
    const fake = renderAs("admin", <Wallets {...props} />, routes([wallet("2", CUSTOMER, "Reserva")]));
    await user.click(await screen.findByRole("button", { name: "Autorizar Reserva" }));
    await user.click(screen.getByRole("button", { name: "Continuar e assinar na carteira" }));
    await waitFor(() => expect(props.onGovernance).toHaveBeenCalled());
    expect(fake.callsTo("GET", "/v1/wallets")).toHaveLength(1);
  });

  it("revogar a conta operacional avisa que as operações do portal param", async () => {
    const user = userEvent.setup();
    const props = mount();
    renderAs("admin", <Wallets {...props} />, routes([wallet("1", RELAYER, "API (relayer)", { authorized: true, isRelayer: true })]));
    await user.click(await screen.findByRole("button", { name: "Revogar API (relayer)" }));
    expect(screen.getByText(/nenhuma operação do portal será executada/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Continuar e assinar na carteira" }));
    await waitFor(() => expect(props.onGovernance).toHaveBeenCalledWith({ functionName: "revokeOperator", args: [RELAYER] }));
  });

  it("com outra operação em andamento, as ações de governança ficam desabilitadas", async () => {
    renderAs("admin", <Wallets {...mount(vi.fn(), true)} />, routes([wallet("2", CUSTOMER, "Reserva")]));
    expect((await screen.findByRole("button", { name: "Autorizar Reserva" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("registra pelo código uma transação do owner que não ficou registrada", async () => {
    const user = userEvent.setup();
    const fake = renderAs("admin", <Wallets {...mount()} />, { ...routes([]), "POST /v1/governance/transactions": { status: 201, json: { id: "x" } } });
    const field = await screen.findByLabelText(/Código da transação/);
    const submit = screen.getByRole("button", { name: "Registrar" }) as HTMLButtonElement;
    await user.type(field, "0x123");
    expect(submit.disabled).toBe(true);
    await user.clear(field);
    await user.type(field, HASH(0xcd));
    await user.click(submit);
    expect(await screen.findByText("Transação registrada no portal.")).toBeTruthy();
    expect(fake.callsTo("POST", "/v1/governance/transactions")[0].body).toEqual({ txHash: HASH(0xcd) });
  });

  it("evidência recusada pelo servidor (transação de outra conta) aparece como erro", async () => {
    const user = userEvent.setup();
    renderAs("admin", <Wallets {...mount()} />, { ...routes([]), "POST /v1/governance/transactions": problem(422, "not_owner_transaction", "A transação não foi assinada pelo owner.") });
    await user.type(await screen.findByLabelText(/Código da transação/), HASH(0xcd));
    await user.click(screen.getByRole("button", { name: "Registrar" }));
    expect(await screen.findByText("A transação não foi assinada pelo owner.")).toBeTruthy();
  });
});
