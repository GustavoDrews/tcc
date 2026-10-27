// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnergyReading, Meter } from "@tcc/types/src/index";
import type { Hex } from "viem";
import type { ChainReadingLog } from "../records/records";
import { Records } from "./Records";

afterEach(cleanup);

function reading(sequence: bigint, energyWh: bigint, tamperDetected = false): EnergyReading {
  const dataHash = `0x${sequence.toString(16).padStart(64, "0")}` as Hex;
  return { timestamp: 1_800_000_000n + sequence * 86_400n, voltageMv: 220_000n, currentMa: 1_000n, activePowerMw: 220_000n, energyWh, powerFactor: 950, sequence, tamperDetected, dataHash };
}
const TX = `0x${"ab".repeat(32)}` as const;
const r1 = reading(1n, 1_000_000n);
const r2 = reading(2n, 1_005_500n);
const r3 = reading(3n, 1_004_000n, true); // contador menor que o anterior e violação
const meters = [
  { meter: { id: 1n } as Meter, readings: [r1, r2, r3] },
  { meter: { id: 2n } as Meter, readings: [] }
];
const log: ChainReadingLog = {
  latestBlock: 40n,
  events: [r1, r3].map((r, index) => ({ sequence: r.sequence, timestamp: r.timestamp, dataHash: r.dataHash, tamperDetected: r.tamperDetected, blockNumber: 10n + BigInt(index) * 20n, blockTimestamp: r.timestamp + 7n, transactionHash: TX, logIndex: 0 }))
};

const row = (text: string) => screen.getAllByRole("row").find((element) => element.textContent?.includes(text))!;

describe("Registros on-chain", () => {
  it("mostra bloco, confirmações, transação, consumo, violação e estado do registro por leitura", async () => {
    const loadRecords = vi.fn(async (meterId: bigint) => (meterId === 1n ? log : { latestBlock: 40n, events: [] }));
    render(<Records loadRecords={loadRecords} meters={meters} />);
    expect(screen.getByText("Consultando os registros…")).toBeTruthy();
    await screen.findByText("#10");

    const first = within(row("#10"));
    expect(first.getByText("· 31 confirmação(ões)")).toBeTruthy();
    expect(first.getByText("Registrado")).toBeTruthy();
    expect(first.getByText("—", { selector: "span" })).toBeTruthy(); // primeira leitura: sem período anterior
    expect(first.getAllByTitle(TX).length).toBe(1);

    const second = within(row("1.005,500 kWh")); // seq. 2: sem evento na consulta
    expect(second.getByText("Não localizado")).toBeTruthy();
    expect(second.getByText("5,500 kWh")).toBeTruthy();

    const third = within(row("#30"));
    expect(third.getByText("Contador regrediu")).toBeTruthy();
    expect(third.getByText("Detectada")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Exportar/ })).toBeTruthy();
    expect(loadRecords).toHaveBeenCalledWith(1n);
  });

  it("filtra por estado do registro", async () => {
    const user = userEvent.setup();
    render(<Records loadRecords={async () => log} meters={meters.slice(0, 1)} />);
    await screen.findByText("#10");
    await user.selectOptions(screen.getByRole("combobox", { name: "Registro" }), "not-found");
    expect(screen.queryByText("#10")).toBeNull();
    expect(screen.getByText("Não localizado", { selector: "span" })).toBeTruthy();
  });

  it("trocar de medidor ignora a resposta atrasada do anterior e mostra lista vazia", async () => {
    const user = userEvent.setup();
    let resolveFirst!: (value: ChainReadingLog) => void;
    const loadRecords = vi.fn()
      .mockReturnValueOnce(new Promise<ChainReadingLog>((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce({ latestBlock: 40n, events: [] });
    render(<Records loadRecords={loadRecords} meters={meters} />);
    await user.selectOptions(screen.getByRole("combobox", { name: "Medidor" }), "2");
    expect(await screen.findByText("Ainda não há leituras deste medidor")).toBeTruthy();
    await act(async () => resolveFirst(log));
    expect(screen.queryByText("#10")).toBeNull();
  });

  it("falha de RPC não vira 'não localizado' e permite tentar de novo", async () => {
    const user = userEvent.setup();
    const loadRecords = vi.fn().mockRejectedValueOnce(new Error("HTTP 502")).mockResolvedValueOnce(log);
    render(<Records loadRecords={loadRecords} meters={meters.slice(0, 1)} />);
    expect(await screen.findByText("Falha de comunicação com o serviço")).toBeTruthy();
    expect(screen.queryByText("Não localizado")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(screen.getByText("#10")).toBeTruthy());
  });

  it("aponta eventos sem leitura correspondente e mostra estado sem medidor", async () => {
    const orphan = { ...log, events: [...log.events, { ...log.events[0], sequence: 99n }] };
    render(<Records loadRecords={async () => orphan} meters={meters.slice(0, 1)} />);
    expect(await screen.findByText("Dados inconsistentes")).toBeTruthy();
    cleanup();
    render(<Records loadRecords={vi.fn()} meters={[]} />);
    expect(screen.getByText("Nenhum medidor associado a esta carteira")).toBeTruthy();
  });
});
