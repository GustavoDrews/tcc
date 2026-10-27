// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import { QuoteProvider, QuoteError, type EthBrlQuote } from "@tcc/ui";
import type { AdminActions } from "../App";
import type { RegistrySnapshot, RegistryWrite, WritePhase, WriteResult } from "../blockchain/registry";
import { Bills } from "../pages/Bills";
import { Dashboard } from "../pages/Dashboard";
import { Meters } from "../pages/Meters";
import { CUSTOMER, HASH, bill, billCreatedLog, firmware, meterRegisteredLog, meterView, reading, receipt, userRejection } from "../test/fixtures";
import { BatchBilling, parseDueDate } from "./BatchBilling";
import { MeterWizard } from "./MeterWizard";

afterEach(cleanup);

function snapshotWith(overrides: Partial<RegistrySnapshot> = {}): RegistrySnapshot {
  return {
    owner: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    tariffWeiPerWh: 100n,
    meters: [],
    bills: [],
    firmwareCatalog: { all: [firmware(1n), firmware(2n, false)], authorized: [firmware(1n)] },
    chainTimestamp: 1_700_000_000n,
    ...overrides
  };
}

function actionsWith(submitImpl?: (action: RegistryWrite) => Promise<WriteResult> | WriteResult) {
  const calls: RegistryWrite[] = [];
  const submit = vi.fn(async (action: RegistryWrite, onPhase: (phase: WritePhase) => void) => {
    calls.push(action);
    onPhase({ phase: "awaiting-wallet" });
    if (submitImpl) return submitImpl(action);
    const logs = action.functionName === "registerMeter" ? [meterRegisteredLog(4n)] : [];
    return { hash: HASH(calls.length), receipt: receipt(logs) };
  });
  const chain = { firmwareVersion: 0n, customer: null as Address | null };
  const actions: AdminActions = {
    submit,
    findReceipt: vi.fn(async () => null),
    readMeterState: vi.fn(async () => ({ ...chain })),
    refresh: vi.fn(async () => null),
    setOperationRunning: vi.fn()
  };
  return { actions, calls, submit, chain };
}

async function fillIdentification(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/ID do dispositivo/), "DEV-NEW");
  await user.type(screen.getByLabelText(/Identidade do dispositivo/), "identity-new");
  await user.click(screen.getByRole("button", { name: "Continuar" }));
}

describe("MeterWizard", () => {
  it("mostra erros junto aos campos obrigatórios e não avança", async () => {
    const user = userEvent.setup();
    render(<MeterWizard actions={actionsWith().actions} disabled={false} onClose={() => undefined} open resume={null} snapshot={snapshotWith()} />);
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    expect(screen.getByLabelText(/ID do dispositivo/).getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Informe o ID do dispositivo.")).toBeTruthy();
    expect(screen.getByText("Informe a identidade do dispositivo.")).toBeTruthy();
    expect(screen.getByRole("listitem", { current: "step" }).textContent).toContain("Identificação");
  });

  it("lista apenas firmware autorizado e exige seleção", async () => {
    const user = userEvent.setup();
    render(<MeterWizard actions={actionsWith().actions} disabled={false} onClose={() => undefined} open resume={null} snapshot={snapshotWith()} />);
    await fillIdentification(user);
    expect(screen.getByRole("radio", { name: /v0\.0\.1/ })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: /v0\.0\.2/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    expect(screen.getByRole("alert").textContent).toContain("Selecione a versão");
  });

  it("sem firmware autorizado bloqueia o cadastro com explicação", async () => {
    const user = userEvent.setup();
    const snapshot = snapshotWith({ firmwareCatalog: { all: [firmware(2n, false)], authorized: [] } });
    render(<MeterWizard actions={actionsWith().actions} disabled={false} onClose={() => undefined} open resume={null} snapshot={snapshot} />);
    await fillIdentification(user);
    expect(screen.getByText("Nenhuma versão de firmware liberada")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Continuar" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("revisa e executa registro + firmware + cliente; clique duplo envia uma única vez", async () => {
    const user = userEvent.setup();
    const { actions, calls } = actionsWith();
    render(<MeterWizard actions={actions} disabled={false} onClose={() => undefined} open resume={null} snapshot={snapshotWith()} />);
    await fillIdentification(user);
    await user.click(screen.getByRole("radio", { name: /v0\.0\.1/ }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.type(screen.getByLabelText(/Carteira do cliente/), CUSTOMER);
    await user.click(screen.getByRole("button", { name: "Continuar" }));

    expect(screen.getByText("Aprovações que serão solicitadas à carteira")).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(expect.arrayContaining([
      "Registrar medidor", "Definir versão de firmware", "Associar cliente"
    ]));
    const confirm = screen.getByRole("button", { name: "Confirmar e enviar" });
    await user.dblClick(confirm);

    await screen.findByText("Medidor #4 registrado e configurado");
    expect(calls.map((call) => call.functionName)).toEqual(["registerMeter", "setMeterFirmware", "setMeterCustomer"]);
    // Cada etapa confirmada mostra o hash com botão de copiar (só leitura: nenhuma escrita extra).
    await user.click(screen.getAllByRole("button", { name: "Copiar código" })[0]);
    expect(await navigator.clipboard.readText()).toMatch(/^0x[0-9a-f]{64}$/);
    expect(calls).toHaveLength(3);
    expect(calls[1].args).toEqual([4n, 1n]);
    // Mesmo configurado, o texto deixa claro que só fica operacional após o enrollment.
    expect(screen.getByText(/passa a operacional depois que o dispositivo for ativado/)).toBeTruthy();
    expect(actions.setOperationRunning).toHaveBeenCalledWith(true);
    expect(actions.setOperationRunning).toHaveBeenLastCalledWith(false);
  });

  it("falha no firmware: medidor pendente de configuração, dados preservados e retomada sem novo registro", async () => {
    const user = userEvent.setup();
    let rejectFirmware = true;
    const { actions, calls } = actionsWith((action) => {
      if (action.functionName === "setMeterFirmware" && rejectFirmware) {
        rejectFirmware = false;
        throw userRejection();
      }
      return { hash: HASH(9), receipt: receipt(action.functionName === "registerMeter" ? [meterRegisteredLog(4n)] : []) };
    });
    render(<MeterWizard actions={actions} disabled={false} onClose={() => undefined} open resume={null} snapshot={snapshotWith()} />);
    await fillIdentification(user);
    await user.click(screen.getByRole("radio", { name: /v0\.0\.1/ }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.click(screen.getByRole("button", { name: "Confirmar e enviar" }));

    await screen.findByText("Medidor #4 registrado, pendente de configuração");
    expect(screen.getByText("Operação recusada na carteira.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await screen.findByText("Medidor #4 registrado e configurado");
    expect(calls.map((call) => call.functionName)).toEqual(["registerMeter", "setMeterFirmware", "setMeterFirmware"]);
  });

  it("modo Concluir configuração não pede registro", async () => {
    const user = userEvent.setup();
    const { actions, calls } = actionsWith();
    const pending = meterView({ id: 7n, firmware: null, provisioned: false });
    render(<MeterWizard actions={actions} disabled={false} onClose={() => undefined} open resume={pending} snapshot={snapshotWith({ meters: [pending] })} />);
    expect(screen.queryByLabelText(/ID do dispositivo/)).toBeNull();
    await user.click(screen.getByRole("radio", { name: /v0\.0\.1/ }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.clear(screen.getByLabelText(/Carteira do cliente/));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.click(screen.getByRole("button", { name: "Confirmar e enviar" }));
    await screen.findByText("Medidor #7 registrado e configurado");
    expect(calls).toEqual([{ functionName: "setMeterFirmware", args: [7n, 1n] }]);
  });
});

describe("MeterWizard: navegação entre etapas", () => {
  it("Voltar preserva os dados já preenchidos em cada etapa", async () => {
    const user = userEvent.setup();
    render(<MeterWizard actions={actionsWith().actions} disabled={false} onClose={() => undefined} open resume={null} snapshot={snapshotWith()} />);
    await fillIdentification(user);
    await user.click(screen.getByRole("radio", { name: /v0\.0\.1/ }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.type(screen.getByLabelText(/Carteira do cliente/), CUSTOMER);
    await user.click(screen.getByRole("button", { name: "Voltar" }));
    expect((screen.getByRole("radio", { name: /v0\.0\.1/ }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole("button", { name: "Voltar" }));
    expect((screen.getByLabelText(/ID do dispositivo/) as HTMLInputElement).value).toBe("DEV-NEW");
    expect((screen.getByLabelText(/Identidade do dispositivo/) as HTMLInputElement).value).toBe("identity-new");
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    expect((screen.getByLabelText(/Carteira do cliente/) as HTMLInputElement).value).toBe(CUSTOMER);
    // Etapas anteriores aparecem como concluídas por texto, não só por cor.
    expect(screen.getByRole("list", { name: "Etapas" }).textContent).toContain("Identificação (concluída)");
  });

  it("Editar na revisão volta à etapa com os dados e não envia nada", async () => {
    const user = userEvent.setup();
    const { actions, calls } = actionsWith();
    render(<MeterWizard actions={actions} disabled={false} onClose={() => undefined} open resume={null} snapshot={snapshotWith()} />);
    await fillIdentification(user);
    await user.click(screen.getByRole("radio", { name: /v0\.0\.1/ }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.click(screen.getByRole("button", { name: "Editar identificação" }));
    expect((screen.getByLabelText(/ID do dispositivo/) as HTMLInputElement).value).toBe("DEV-NEW");
    expect(calls).toHaveLength(0);
  });

  it("retomada nunca permite editar a identificação de um medidor já cadastrado", async () => {
    const user = userEvent.setup();
    const { actions } = actionsWith();
    const pending = meterView({ id: 7n, firmware: null, provisioned: false });
    render(<MeterWizard actions={actions} disabled={false} onClose={() => undefined} open resume={pending} snapshot={snapshotWith({ meters: [pending] })} />);
    expect(screen.getByRole("list", { name: "Etapas" }).textContent).not.toContain("Identificação");
    await user.click(screen.getByRole("radio", { name: /v0\.0\.1/ }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    expect(screen.getByText("#7")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Editar identificação" })).toBeNull();
    expect(screen.queryByLabelText(/ID do dispositivo/)).toBeNull();
    // Firmware é a primeira etapa da retomada: antes dela não há etapa de identificação para onde voltar.
    await user.click(screen.getByRole("button", { name: "Editar firmware" }));
    expect(screen.queryByLabelText(/ID do dispositivo/)).toBeNull();
    expect((screen.getByRole("radio", { name: /v0\.0\.1/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeTruthy();
  });
});

describe("status operacional nas telas", () => {
  it("medidor sem firmware aparece como pendente e com ação Concluir configuração, nunca operacional", () => {
    const meters = [
      meterView({ id: 1n }),
      meterView({ id: 2n, firmware: null, customer: null }),
      meterView({ id: 3n, provisioned: false }),
      // Com cliente, a versão só muda por proposta: a ação leva à página Firmware.
      meterView({ id: 4n, firmware: null })
    ];
    render(
      <Meters
        actions={actionsWith().actions}
        disabled={false}
        loading={false}
        meters={meters}
        onAssociate={() => undefined}
        onCustomerChange={() => undefined}
        onOpenFirmware={() => undefined}
        onClearTamper={() => undefined}
        onSetActive={() => undefined}
        snapshot={snapshotWith({ meters })}
      />
    );
    const rows = screen.getAllByRole("row").slice(1);
    expect(within(rows[0]).getByText("Operacional")).toBeTruthy();
    expect(within(rows[1]).getByText("Pendente de configuração")).toBeTruthy();
    expect(within(rows[1]).queryByText("Operacional")).toBeNull();
    expect(within(rows[1]).getByRole("button", { name: "Concluir configuração" })).toBeTruthy();
    expect(within(rows[2]).getByText("Aguardando ativação")).toBeTruthy();
    expect(within(rows[3]).getByRole("button", { name: "Propor firmware" })).toBeTruthy();
    expect(within(rows[3]).queryByRole("button", { name: "Concluir configuração" })).toBeNull();
  });

  it("troca de cliente em aviso: mostra a nova carteira e só permite aplicar após o prazo", async () => {
    const user = userEvent.setup();
    const NEW = "0x00000000000000000000000000000000000000Ab";
    const meters = [meterView({ id: 1n, customerChange: { customer: NEW, proposedAt: 100n, effectiveAt: 1_000n } })];
    const changes: Array<[bigint, string]> = [];
    const renderAt = (chainTimestamp: bigint) => render(
      <Meters
        actions={actionsWith().actions}
        disabled={false}
        loading={false}
        meters={meters}
        onAssociate={() => undefined}
        onCustomerChange={(meterId, action) => changes.push([meterId, action])}
        onOpenFirmware={() => undefined}
        onClearTamper={() => undefined}
        onSetActive={() => undefined}
        snapshot={snapshotWith({ meters, chainTimestamp })}
      />
    );
    const { unmount } = renderAt(999n);
    await user.click(screen.getByRole("button", { name: "Detalhes" }));
    expect(screen.getByText("Troca de cliente em aviso")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Aplicar troca" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Propor troca" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancelar troca" }));
    unmount();

    renderAt(1_000n);
    await user.click(screen.getByRole("button", { name: "Detalhes" }));
    await user.click(screen.getByRole("button", { name: "Aplicar troca" }));
    expect(changes).toEqual([[1n, "cancel"], [1n, "apply"]]);
  });

  it("regularização de violação: exige motivo e confirmação antes de chamar clearTamper", async () => {
    const user = userEvent.setup();
    const onClearTamper = vi.fn();
    const meters = [meterView({ id: 1n, tamper: true }), meterView({ id: 2n })];
    render(
      <Meters
        actions={actionsWith().actions}
        disabled={false}
        loading={false}
        meters={meters}
        onAssociate={() => undefined}
        onCustomerChange={() => undefined}
        onOpenFirmware={() => undefined}
        onClearTamper={onClearTamper}
        onSetActive={() => undefined}
        snapshot={snapshotWith({ meters })}
      />
    );
    await user.click(screen.getAllByRole("button", { name: "Detalhes" })[0]);
    const regularize = screen.getByRole("button", { name: "Regularizar após vistoria" }) as HTMLButtonElement;
    expect(regularize.disabled).toBe(true);
    await user.type(screen.getByLabelText(/Motivo da regularização/), "  OS 123: lacre conferido ");
    await user.click(regularize);
    expect(onClearTamper).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("group", { name: "Confirmar regularização" })).getByRole("button", { name: "Confirmar regularização" }));
    expect(onClearTamper).toHaveBeenCalledWith(1n, "OS 123: lacre conferido");

    // Medidor sem violação não oferece a ação.
    await user.click(screen.getByRole("button", { name: /Fechar/ }));
    await user.click(screen.getAllByRole("button", { name: "Detalhes" })[1]);
    expect(screen.queryByRole("button", { name: "Regularizar após vistoria" })).toBeNull();
  });

  it("dashboard conta apenas medidores realmente operacionais", () => {
    const meters = [meterView({ id: 1n }), meterView({ id: 2n, firmware: null }), meterView({ id: 3n, firmware: firmware(1n, false) })];
    render(<Dashboard bills={[]} loading={false} meters={meters} onNavigate={() => undefined} snapshot={snapshotWith({ meters })} />);
    expect(screen.getByText("1 de 3")).toBeTruthy();
    expect(screen.getByText(/Sem uma versão de firmware liberada, o medidor não aceita novas leituras/)).toBeTruthy();
    expect(screen.getByText(/A versão vigente foi suspensa/)).toBeTruthy();
  });
});

describe("BatchBilling", () => {
  const meters = [
    meterView({ id: 1n, energies: [100n, 200n] }),
    meterView({ id: 2n, energies: [100n, 300n] }),
    meterView({ id: 3n, energies: [100n, 150n], customer: null }),
    meterView({ id: 4n, energies: [100n, 180n] })
  ];
  const snapshot = snapshotWith({ meters, bills: [bill(1n, 4n, 0n, 1n)] });

  it("valida vencimento futuro", () => {
    expect(parseDueDate("", 0).error).toContain("Informe");
    expect(parseDueDate("2020-01-01T00:00", Date.now()).error).toContain("data futura");
    expect(parseDueDate("2999-01-01T00:00", Date.now()).dueDate).toBeTypeOf("bigint");
  });

  it("seleciona elegíveis, revisa, processa com resultado individual e repete só o recuperável", async () => {
    const user = userEvent.setup();
    let rejectMeter2 = true;
    const { actions, calls } = actionsWith((action) => {
      const meterId = action.args[0] as bigint;
      if (meterId === 2n && rejectMeter2) {
        rejectMeter2 = false;
        throw userRejection();
      }
      return { hash: HASH(Number(meterId)), receipt: receipt([billCreatedLog(10n + meterId, meterId)]) };
    });
    actions.refresh = vi.fn(async () => snapshot);
    render(<BatchBilling actions={actions} disabled={false} onClose={() => undefined} open snapshot={snapshot} />);

    expect(screen.getByText("0 selecionado(s) de 2 elegível(is)")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Selecionar medidor 3" }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Selecionar medidor 4" }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Sem cliente associado")).toBeTruthy();

    await user.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    expect(screen.getByText("2 selecionado(s) de 2 elegível(is)")).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "Selecionar medidor 1" }));
    expect(screen.getByText("1 selecionado(s) de 2 elegível(is)")).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "Selecionar medidor 1" }));

    await user.click(screen.getByRole("button", { name: /Revisar 2/ }));
    expect(screen.getByText("Total estimado")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Confirmar e gerar 2 cobrança(s)" }));

    await screen.findByText("Criada #11");
    await screen.findByText("Falha recuperável");
    expect(calls.map((call) => call.args[0])).toEqual([1n, 2n]);

    await user.click(screen.getByRole("button", { name: "Repetir 1 recuperável(is)" }));
    await screen.findByText("Criada #12");
    expect(calls.map((call) => call.args[0])).toEqual([1n, 2n, 2n]);
    await waitFor(() => expect(screen.queryByRole("button", { name: /Repetir/ })).toBeNull());
  });
});

describe("BatchBilling e Dashboard com equivalente em R$", () => {
  const nowS = () => BigInt(Math.floor(Date.now() / 1000));
  const quote: EthBrlQuote = { priceBrlE8: 12_000n * 10n ** 8n, sourceUpdatedAt: nowS(), fetchedAt: nowS(), source: "CoinGecko" };
  // 10^14 wei/Wh: medidor 1 = 100 Wh (0,01 ETH), medidor 2 = 200 Wh (0,02 ETH).
  const snapshot = snapshotWith({
    tariffWeiPerWh: 10n ** 14n,
    meters: [meterView({ id: 1n, energies: [100n, 200n] }), meterView({ id: 2n, energies: [100n, 300n] })]
  });

  async function reviewAll(fetchQuote: () => Promise<EthBrlQuote>) {
    const user = userEvent.setup();
    const { actions, calls } = actionsWith((action) => ({ hash: HASH(1), receipt: receipt([billCreatedLog(1n, action.args[0] as bigint)]) }));
    render(<QuoteProvider fetchQuote={fetchQuote}><BatchBilling actions={actions} disabled={false} onClose={() => undefined} open snapshot={snapshot} /></QuoteProvider>);
    await waitFor(() => expect(fetchQuote).toHaveBeenCalled());
    // Tabela de seleção sem conversão por linha; só a tarifa vigente aparece em R$/kWh no cabeçalho.
    expect(within(screen.getByRole("table")).queryByText(/≈ R\$/)).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    await user.click(screen.getByRole("button", { name: /Revisar 2/ }));
    return { user, calls };
  }

  it("prévia mostra o total em ETH e o equivalente em R$ com a cotação de referência", async () => {
    const { user, calls } = await reviewAll(vi.fn(async () => quote));
    // 10^14 wei/Wh × 1000 = 0,1 ETH/kWh × R$ 12.000
    expect(screen.getByText(/Tarifa vigente: 100000000000000 wei\/Wh/).textContent).toContain("≈ R$ 1.200,00/kWh");
    const total = screen.getByText("Total estimado").closest("tr")!;
    expect(within(total).getByText("0.03 ETH")).toBeTruthy();
    expect(within(total).getByText(/≈ R\$ 360,00/)).toBeTruthy();
    const block = screen.getByRole("region", { name: "Equivalente aproximado do lote em reais" });
    expect(within(block).getByText(/cotação de referência disponível no momento desta visualização/)).toBeTruthy();
    expect(within(block).getByText(/Cotação de referência: R\$ 12\.000,00 \/ ETH/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Confirmar e gerar 2 cobrança(s)" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    // createBill não recebe valor: o contrato calcula amountWei; a cotação não entra na transação.
    expect(calls.every((call) => call.functionName === "createBill" && call.args.length === 4)).toBe(true);
  });

  it("cotação indisponível não bloqueia a geração do lote", async () => {
    const { user, calls } = await reviewAll(vi.fn(async () => { throw new QuoteError("http", "503"); }));
    expect(within(screen.getByText("Total estimado").closest("tr")!).getByText("0.03 ETH")).toBeTruthy();
    expect(screen.getByText(/Equivalente em reais indisponível/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Confirmar e gerar 2 cobrança(s)" }));
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it("dashboard mostra R$ nos totais em aberto e recebido", async () => {
    const bills = [{ ...bill(1n, 1n, 0n, 1n), amountWei: 10n ** 16n }, { ...bill(2n, 2n, 0n, 1n, true), amountWei: 2n * 10n ** 16n }];
    render(<QuoteProvider fetchQuote={async () => quote}><Dashboard bills={bills} loading={false} meters={[]} snapshot={snapshot} onNavigate={() => undefined} /></QuoteProvider>);
    expect(await screen.findByText(/≈ R\$ 120,00/)).toBeTruthy();
    expect(screen.getByText(/≈ R\$ 240,00/)).toBeTruthy();
    expect(screen.getByText("0.01 ETH")).toBeTruthy();
  });
});

describe("Dashboard com cobrança cancelada", () => {
  it("cancelada não entra em aberto, vencidas nem recebido", () => {
    const bills = [
      { ...bill(1n, 1n, 0n, 1n), amountWei: 7n },
      { ...bill(2n, 2n, 0n, 1n, true), amountWei: 5n },
      { ...bill(3n, 1n, 0n, 1n, false, true), amountWei: 1_000n, dueDate: 1n }
    ];
    render(<Dashboard bills={bills} loading={false} meters={[]} snapshot={snapshotWith()} onNavigate={() => undefined} />);
    const metric = (label: string) => screen.getByText(label).closest(".ui-metric")!.textContent ?? "";
    expect(metric("Cobranças em aberto")).toMatch(/^Cobranças em aberto1/);
    expect(metric("Cobranças em aberto")).not.toContain("vencida");
    expect(metric("Recebido")).toContain("1 cobrança(s) paga(s)");
  });
});

describe("Assistente de tarifa em R$/kWh", () => {
  const nowS = () => BigInt(Math.floor(Date.now() / 1000));
  const quoteAged = (ageS: bigint): EthBrlQuote => ({ priceBrlE8: 12_000n * 10n ** 8n, sourceUpdatedAt: nowS() - ageS, fetchedAt: nowS(), source: "CoinGecko" });
  function renderBills(quote: EthBrlQuote, onSetTariff = vi.fn()) {
    const { actions } = actionsWith();
    render(
      <QuoteProvider fetchQuote={async () => quote}>
        <Bills actions={actions} bills={[]} disabled={false} meters={[]} onCreateBill={vi.fn()} onCancelBill={vi.fn()} onSetTariff={onSetTariff} snapshot={snapshotWith()} tariffWeiPerWh={100n} />
      </QuoteProvider>
    );
    return onSetTariff;
  }

  it("converte 0,98 R$/kWh pela cotação, preenche wei/Wh e só grava após confirmar", async () => {
    const user = userEvent.setup();
    const onSetTariff = renderBills(quoteAged(30n));
    await user.click(screen.getByRole("button", { name: "Alterar tarifa" }));
    const convert = await screen.findByRole("button", { name: "Converter para wei/Wh" });
    await waitFor(() => expect((convert as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByLabelText(/Referência em R\$\/kWh/) as HTMLInputElement).value).toBe("0,98");
    await user.click(convert);
    expect((screen.getByLabelText(/Wei por Wh/) as HTMLInputElement).value).toBe("81666666667");
    expect(onSetTariff).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Salvar tarifa" }));
    expect(screen.getByText(/≈ R\$ 0,98\/kWh/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(onSetTariff).toHaveBeenCalledTimes(1);
    expect(onSetTariff).toHaveBeenCalledWith(81_666_666_667n);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("abrir, cancelar a confirmação e fechar o diálogo de tarifa não grava nada", async () => {
    const user = userEvent.setup();
    const onSetTariff = renderBills(quoteAged(30n));
    await user.click(screen.getByRole("button", { name: "Alterar tarifa" }));
    const field = screen.getByLabelText(/Wei por Wh/);
    await user.clear(field);
    await user.type(field, "250");
    await user.click(screen.getByRole("button", { name: "Salvar tarifa" }));
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    await user.click(screen.getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onSetTariff).not.toHaveBeenCalled();
  });

  it("cotação desatualizada não gera sugestão de tarifa", async () => {
    const user = userEvent.setup();
    renderBills(quoteAged(20n * 60n));
    await user.click(screen.getByRole("button", { name: "Alterar tarifa" }));
    expect(await screen.findByText("Conversão indisponível sem cotação ETH/BRL atualizada.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Converter para wei/Wh" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Mês de referência na geração de cobranças", () => {
  const sp = (iso: string) => BigInt(Math.floor(Date.parse(`${iso}-03:00`) / 1000));
  // Medidor 1: leituras em ago, set e out/2026; medidor 2: só ago e set.
  const monthly = (id: bigint, energies: bigint[], dates: string[]) =>
    ({ ...meterView({ id }), readings: energies.map((energy, index) => reading(index, energy, sp(dates[index]))) });
  const meters = [
    monthly(1n, [1_000_000n, 1_150_000n, 1_330_000n], ["2026-08-20T10:00:00", "2026-09-19T10:00:00", "2026-10-18T10:00:00"]),
    monthly(2n, [5_000_000n, 5_200_000n], ["2026-08-20T10:00:00", "2026-09-19T10:00:00"])
  ];
  const billed = { ...bill(1n, 1n, 0n, 1n), periodStart: meters[0].readings[0].timestamp, periodEnd: meters[0].readings[1].timestamp };
  const snapshot = snapshotWith({ meters, bills: [billed], tariffWeiPerWh: 81_000_000_000n });

  it("lote sugere o mês mais recente com período elegível e recalcula ao trocar o mês", async () => {
    const user = userEvent.setup();
    const { actions } = actionsWith();
    render(<BatchBilling actions={actions} disabled={false} onClose={() => undefined} open snapshot={snapshot} />);
    const monthSelect = screen.getByLabelText(/Mês de referência/) as HTMLSelectElement;
    expect([...monthSelect.options].map((option) => option.textContent)).toEqual(["10/2026", "09/2026", "08/2026"]);
    expect(monthSelect.value).toBe("2026-10");
    const table = screen.getByRole("table");
    expect(within(table).getByText("10/2026")).toBeTruthy();
    expect(within(table).getByText("Sem leitura no mês")).toBeTruthy(); // medidor 2 não tem leitura em outubro
    expect(screen.getByText("0 selecionado(s) de 1 elegível(is)")).toBeTruthy();

    await user.selectOptions(monthSelect, "2026-09");
    expect(within(screen.getByRole("table")).getByText("09/2026")).toBeTruthy();
    expect(within(screen.getByRole("table")).getByText("Sem leitura nova")).toBeTruthy(); // medidor 1 já faturado até setembro
    expect(screen.getByText("0 selecionado(s) de 1 elegível(is)")).toBeTruthy();
    expect(screen.getByText(/última leitura do mês de\s+referência \(09\/2026\)/)).toBeTruthy();
  });

  it("cobrança individual: escolhe medidor e mês e envia o período resolvido", async () => {
    const user = userEvent.setup();
    const onCreateBill = vi.fn();
    const { actions } = actionsWith();
    render(<Bills actions={actions} bills={snapshot.bills} disabled={false} meters={meters} onCreateBill={onCreateBill} onCancelBill={vi.fn()} onSetTariff={vi.fn()} snapshot={snapshot} tariffWeiPerWh={snapshot.tariffWeiPerWh} />);
    expect(within(screen.getByRole("row", { name: /#1/ })).getByText("09/2026")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cobrança individual" }));
    await user.selectOptions(within(screen.getByRole("dialog")).getByLabelText(/^Medidor/), "1");
    expect((screen.getByLabelText(/Mês de referência/) as HTMLSelectElement).value).toBe("2026-10");
    const summary = screen.getByRole("region", { name: "Resumo da cobrança" });
    expect(within(summary).getByText("Ref. 10/2026")).toBeTruthy();
    expect(within(summary).getByText("1.150.000 Wh")).toBeTruthy();
    expect(within(summary).getByText("1.330.000 Wh")).toBeTruthy();
    expect(within(summary).getByText("29")).toBeTruthy(); // 19/09 → 18/10
    expect(within(summary).getByText("180,000 kWh")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Gerar cobrança" }));
    expect(onCreateBill).toHaveBeenCalledWith(1n, 1n, 2n, expect.any(BigInt));

    await user.click(screen.getByRole("button", { name: "Cobrança individual" }));
    await user.selectOptions(within(screen.getByRole("dialog")).getByLabelText(/^Medidor/), "1");
    await user.selectOptions(screen.getByLabelText(/Mês de referência/), "2026-09");
    expect(screen.getByRole("alert").textContent).toBe("Sem leitura nova");
    expect((screen.getByRole("button", { name: "Gerar cobrança" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("violação: aviso na cobrança individual e badge só na cobrança cujo período termina em leitura com tamper", async () => {
    const user = userEvent.setup();
    const { actions } = actionsWith();
    // Tamper registrado na leitura de outubro do medidor 1: a cobrança já emitida (até setembro) segue limpa.
    const tampered = [{ ...meters[0], readings: meters[0].readings.map((r, index) => (index === 2 ? { ...r, tamperDetected: true } : r)) }, meters[1]];
    const october = { ...bill(2n, 1n, 1n, 2n), periodStart: tampered[0].readings[1].timestamp, periodEnd: tampered[0].readings[2].timestamp };
    const snap = snapshotWith({ meters: tampered, bills: [billed, october], tariffWeiPerWh: snapshot.tariffWeiPerWh });
    render(<Bills actions={actions} bills={snap.bills} disabled={false} meters={tampered} onCreateBill={vi.fn()} onCancelBill={vi.fn()} onSetTariff={vi.fn()} snapshot={snap} tariffWeiPerWh={snap.tariffWeiPerWh} />);
    const billRow = (id: string) => screen.getByText(id, { selector: "strong" }).closest("tr")!;
    expect(within(billRow("#2")).getByText("Violação")).toBeTruthy();
    expect(within(billRow("#1")).queryByText("Violação")).toBeNull();

    // Sem a cobrança de outubro, a individual de 10/2026 ainda é elegível e mostra o aviso.
    cleanup();
    render(<Bills actions={actions} bills={[billed]} disabled={false} meters={tampered} onCreateBill={vi.fn()} onCancelBill={vi.fn()} onSetTariff={vi.fn()} snapshot={snap} tariffWeiPerWh={snap.tariffWeiPerWh} />);
    await user.click(screen.getByRole("button", { name: "Cobrança individual" }));
    await user.selectOptions(within(screen.getByRole("dialog")).getByLabelText(/^Medidor/), "1");
    expect(within(screen.getByRole("dialog")).getByText("Violação registrada")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Gerar cobrança" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("tarifa: referência em R$/kWh e wei por Wh lado a lado", async () => {
    const user = userEvent.setup();
    const { actions } = actionsWith();
    render(<Bills actions={actions} bills={[]} disabled={false} meters={[]} onCreateBill={vi.fn()} onCancelBill={vi.fn()} onSetTariff={vi.fn()} snapshot={snapshotWith()} tariffWeiPerWh={100n} />);
    expect(screen.getByText(/Tarifa vigente:/).textContent).toContain("100 wei");
    await user.click(screen.getByRole("button", { name: "Alterar tarifa" }));
    const grid = screen.getByLabelText(/Referência em R\$\/kWh/).closest(".tariff-grid")!;
    expect(within(grid as HTMLElement).getByLabelText(/Wei por Wh/)).toBeTruthy();
  });
});
