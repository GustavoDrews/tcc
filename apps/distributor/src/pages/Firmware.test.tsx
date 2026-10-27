// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { MeterEvent, RegistrySnapshot, RegistryWrite } from "../blockchain/registry";
import { HASH, firmware, meterView } from "../test/fixtures";
import { Firmware, type TxLabels } from "./Firmware";

afterEach(cleanup);

// O Blob do jsdom não implementa arrayBuffer(); os navegadores sim.
if (!Blob.prototype.arrayBuffer) {
  Blob.prototype.arrayBuffer = function arrayBuffer(this: Blob) {
    return new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(this);
    });
  };
}

const NOW = 1_800_000_000n;
const CUSTOMER_B: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const meters = [
  // #1: com cliente, atualizado.
  meterView({ id: 1n, firmware: firmware(10000n), runningFirmwareVersion: 10000n }),
  // #2: com cliente, proposta de segurança em aviso e intervalo proposto.
  meterView({
    id: 2n,
    customer: CUSTOMER_B,
    firmware: firmware(10000n),
    runningFirmwareVersion: 10000n,
    reportIntervalSeconds: 300n,
    firmwareProposal: { version: 10200n, proposedAt: NOW - 10n, enforceableAt: NOW + 86_400n },
    intervalProposal: { intervalSeconds: 3600n, proposedAt: NOW - 10n, exists: true }
  }),
  // #3: em instalação (sem cliente).
  meterView({ id: 3n, customer: null, firmware: firmware(10000n) })
];
const catalog = [firmware(10000n), firmware(10100n), firmware(10200n, true, 2n), firmware(10300n, false)];
const snapshot: RegistrySnapshot = {
  owner: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  tariffWeiPerWh: 100n,
  meters,
  bills: [],
  firmwareCatalog: { all: catalog, authorized: catalog.filter((entry) => entry.authorized) },
  chainTimestamp: NOW
};
const history: MeterEvent[] = [
  { kind: "firmware-rejected", blockNumber: 3n, timestamp: NOW - 100n, hash: HASH(1), value: 10100n },
  { kind: "running-reported", blockNumber: 2n, timestamp: NOW - 200n, hash: HASH(2), value: 10000n, codeMatches: false },
  { kind: "running-reported", blockNumber: 1n, timestamp: NOW - 300n, hash: HASH(3), value: 10000n }
];

function renderPage(disabled = false) {
  const writes: Array<{ action: RegistryWrite; labels: TxLabels }> = [];
  const onWrite = vi.fn((action: RegistryWrite, labels: TxLabels) => { writes.push({ action, labels }); });
  render(<Firmware disabled={disabled} loadHistory={async () => history} loading={false} meters={meters} onWrite={onWrite} snapshot={snapshot} />);
  return writes;
}

describe("Firmware (distribuidora)", () => {
  it("mostra catálogo com notas da versão e a situação de cada medidor", () => {
    renderPage();
    const catalogTable = screen.getByRole("table", { name: "Versões de firmware" });
    expect(within(catalogTable).getByText("Notas da versão 10100")).toBeTruthy();
    expect(within(catalogTable).getByText("Não liberada")).toBeTruthy();
    const perMeter = screen.getByRole("table", { name: "Firmware por medidor" });
    expect(within(perMeter).getByText("Atualizado")).toBeTruthy();
    expect(within(perMeter).getByText("Atualização de segurança em aviso")).toBeTruthy();
    expect(within(perMeter).getByText("Em instalação")).toBeTruthy();
    expect(screen.getByText(/1 medidor\(es\) com proposta aguardando decisão/)).toBeTruthy();
  });

  it("libera versão e só suspende após confirmação, com mensagens da operação", async () => {
    const user = userEvent.setup();
    const writes = renderPage();
    await user.click(screen.getByRole("button", { name: "Liberar" }));
    expect(writes[0].action).toEqual({ functionName: "authorizeFirmware", args: [10300n] });
    expect(writes[0].labels.confirmed).toContain("v1.3.0 liberada");

    await user.click(screen.getAllByRole("button", { name: "Suspender" })[0]);
    expect(writes).toHaveLength(1);
    await user.click(within(screen.getByText(/deixam de ter leituras aceitas/).parentElement!).getByRole("button", { name: "Suspender" }));
    expect(writes[1].action.functionName).toBe("revokeFirmware");
  });

  it("registra versão em dois passos, com notas e impressão digital calculada do pacote", async () => {
    const user = userEvent.setup();
    const writes = renderPage();
    await user.click(screen.getByRole("button", { name: "Nova versão" }));
    await user.type(screen.getByLabelText(/^Versão/), "1.4.0");
    await user.upload(screen.getByLabelText(/Pacote de firmware/), new File(["abc"], "firmware.bin"));
    await screen.findByDisplayValue(/^0xba7816bf/);
    await user.type(screen.getByLabelText(/Notas da versão/), "Leituras mais estáveis.");
    await user.click(screen.getByRole("button", { name: "Revisar" }));

    // Passo de revisão: nada foi enviado ainda.
    expect(screen.getByText(/Confira antes de assinar/)).toBeTruthy();
    expect(screen.getByText("firmware.bin")).toBeTruthy();
    expect(writes).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Registrar versão" }));
    expect(writes[0].action).toEqual({
      functionName: "registerFirmware",
      args: [10400n, "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", 1n, "Leituras mais estáveis."]
    });
  });

  it("não avança para a revisão com versão duplicada ou sem notas", async () => {
    const user = userEvent.setup();
    const writes = renderPage();
    await user.click(screen.getByRole("button", { name: "Nova versão" }));
    await user.type(screen.getByLabelText(/^Versão/), "1.0.0");
    await user.type(screen.getByLabelText(/Impressão digital/), "ab".repeat(32));
    await user.click(screen.getByRole("button", { name: "Revisar" }));
    expect(screen.getByText(/já está no catálogo/)).toBeTruthy();
    expect(screen.getByText(/o cliente lê este texto antes de aprovar/)).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it("medidor com cliente: envia proposta (não aplica direto) e mostra o histórico", async () => {
    const user = userEvent.setup();
    const writes = renderPage();
    await user.click(screen.getAllByRole("button", { name: "Gerenciar" })[0]);
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(within(dialog).getByText("Cliente recusou a versão v1.1.0")).toBeTruthy());
    expect(within(dialog).getByText("Medidor informou estar executando v1.0.0 (código diferente do publicado: leituras recusadas)")).toBeTruthy();
    expect(within(dialog).getByText("Medidor informou estar executando v1.0.0 (código não informado)")).toBeTruthy();

    await user.selectOptions(within(dialog).getByLabelText(/^Versão/), "10100");
    expect(within(dialog).getByText("Notas da versão 10100")).toBeTruthy();
    await user.click(within(dialog).getAllByRole("button", { name: "Enviar proposta" })[0]);
    expect(writes[0].action).toEqual({ functionName: "proposeMeterFirmware", args: [1n, 10100n] });
    expect(writes[0].labels.confirmed).toContain("quando o cliente aprovar");
  });

  it("avisa quando a proposta é de segurança", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getAllByRole("button", { name: "Gerenciar" })[0]);
    const dialog = screen.getByRole("dialog");
    await user.selectOptions(within(dialog).getByLabelText(/^Versão/), "10200");
    expect(within(dialog).getByText(/o cliente não poderá recusar/)).toBeTruthy();
  });

  it("versão vigente suspensa: a substituta é proposta como obrigatória", async () => {
    const user = userEvent.setup();
    const suspended = [meterView({ id: 1n, firmware: firmware(10000n, false), runningFirmwareVersion: 10000n })];
    const writes: Array<{ action: RegistryWrite; labels: TxLabels }> = [];
    render(<Firmware disabled={false} loadHistory={async () => []} loading={false} meters={suspended} onWrite={(action, labels) => { writes.push({ action, labels }); }} snapshot={{ ...snapshot, meters: suspended }} />);
    await user.click(screen.getByRole("button", { name: "Gerenciar" }));
    const dialog = screen.getByRole("dialog");
    await user.selectOptions(within(dialog).getByLabelText(/^Versão/), "10100");
    expect(within(dialog).getByText(/A versão vigente está suspensa, então a substituta é obrigatória/)).toBeTruthy();
    await user.click(within(dialog).getAllByRole("button", { name: "Enviar proposta" })[0]);
    expect(writes[0].labels.confirmed).toContain("Substituição obrigatória");
  });

  it("proposta pendente: mostra prazo do aviso, permite cancelar e propor intervalo", async () => {
    const user = userEvent.setup();
    const writes = renderPage();
    await user.click(screen.getAllByRole("button", { name: "Gerenciar" })[1]);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/o cliente não pode recusá-la/)).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Aplicar agora" })).toBeNull();
    expect(within(dialog).getByText(/Aguardando aprovação do cliente\./)).toBeTruthy();
    // Nível vigente 1: a versão de nível 2 proposta não bloqueia opções de nível 1.
    await user.type(within(dialog).getByLabelText(/Intervalo \(minutos\)/), "99999");
    await user.click(within(dialog).getAllByRole("button", { name: "Enviar proposta" })[1]);
    expect(within(dialog).getByText(/Informe de 1 a 10080 minutos/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancelar propostas" }));
    expect(writes[0].action).toEqual({ functionName: "cancelMeterProposals", args: [2n] });
  });

  it("medidor sem cliente: define versão e intervalo diretamente", async () => {
    const user = userEvent.setup();
    const writes = renderPage();
    await user.click(screen.getAllByRole("button", { name: "Gerenciar" })[2]);
    let dialog = screen.getByRole("dialog");
    await user.selectOptions(within(dialog).getByLabelText(/^Versão/), "10100");
    await user.click(within(dialog).getByRole("button", { name: "Definir versão" }));
    expect(writes[0].action).toEqual({ functionName: "setMeterFirmware", args: [3n, 10100n] });

    await user.click(screen.getAllByRole("button", { name: "Gerenciar" })[2]);
    dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Intervalo \(minutos\)/), "5");
    await user.click(within(dialog).getByRole("button", { name: "Definir intervalo" }));
    expect(writes[1].action).toEqual({ functionName: "setMeterReportInterval", args: [3n, 300n] });
  });

  it("aviso de segurança encerrado: oferece aplicar a atualização", async () => {
    const user = userEvent.setup();
    const writes: RegistryWrite[] = [];
    const late = { ...snapshot, chainTimestamp: NOW + 2n * 86_400n };
    render(<Firmware disabled={false} loadHistory={async () => []} loading={false} meters={meters} onWrite={(action) => writes.push(action)} snapshot={late} />);
    await user.click(screen.getAllByRole("button", { name: "Gerenciar" })[1]);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Aplicar agora" }));
    expect(writes).toEqual([{ functionName: "enforceMeterFirmware", args: [2n] }]);
  });

  it("sem permissão de escrita, nenhuma ação de escrita fica disponível", () => {
    renderPage(true);
    for (const name of ["Nova versão", "Liberar", "Suspender"]) {
      for (const button of screen.getAllByRole("button", { name })) expect((button as HTMLButtonElement).disabled).toBe(true);
    }
  });
});

describe("Firmware: filtros locais", () => {
  it("filtra catálogo por disponibilidade e medidores por situação e proposta, sem escrever", async () => {
    const user = userEvent.setup();
    const writes = renderPage();
    const catalogTable = () => screen.getByRole("table", { name: "Versões de firmware" });
    await user.selectOptions(screen.getByLabelText("Disponibilidade"), "not-authorized");
    expect(within(catalogTable()).getAllByRole("row")).toHaveLength(2);
    expect(within(catalogTable()).getByText("Notas da versão 10300")).toBeTruthy();

    const perMeter = () => screen.getByRole("table", { name: "Firmware por medidor" });
    await user.selectOptions(screen.getByLabelText("Proposta"), "firmware");
    expect(within(perMeter()).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0].textContent)).toEqual(["#2"]);
    await user.selectOptions(screen.getByLabelText("Proposta"), "none");
    await user.selectOptions(screen.getByLabelText("Situação"), "updated");
    expect(within(perMeter()).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0].textContent)).toEqual(["#1"]);
    expect(writes).toHaveLength(0);
  });
});
