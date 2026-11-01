// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Leitura, Medidor } from "@tcc/types/src/index";
import type { Hex } from "viem";
import type { LogLeituraChain } from "../records/registros";
import { Registros } from "./Registros";

afterEach(cleanup);

function leitura(sequencia: bigint, energiaWh: bigint, violacaoDetectada = false): Leitura {
  const hashDados = `0x${sequencia.toString(16).padStart(64, "0")}` as Hex;
  return { timestamp: 1_800_000_000n + sequencia * 86_400n, tensaoMv: 220_000n, correnteMa: 1_000n, potenciaAtivaMw: 220_000n, energiaWh, fatorPotencia: 950, sequencia, violacaoDetectada, hashDados };
}
const TX = `0x${"ab".repeat(32)}` as const;
const r1 = leitura(1n, 1_000_000n);
const r2 = leitura(2n, 1_005_500n);
const r3 = leitura(3n, 1_004_000n, true); // contador menor que o anterior e violação
const medidores = [
  { medidor: { id: 1n } as Medidor, leituras: [r1, r2, r3] },
  { medidor: { id: 2n } as Medidor, leituras: [] }
];
const log: LogLeituraChain = {
  ultimoBloco: 40n,
  eventos: [r1, r3].map((r, indice) => ({ sequencia: r.sequencia, timestamp: r.timestamp, hashDados: r.hashDados, violacaoDetectada: r.violacaoDetectada, blockNumber: 10n + BigInt(indice) * 20n, blockTimestamp: r.timestamp + 7n, transactionHash: TX, logIndex: 0 }))
};

const linha = (texto: string) => screen.getAllByRole("row").find((elemento) => elemento.textContent?.includes(texto))!;

describe("Registros on-chain", () => {
  it("mostra bloco, confirmações, transação, consumo, violação e estado do registro por leitura", async () => {
    const carregarRegistros = vi.fn(async (idMedidor: bigint) => (idMedidor === 1n ? log : { ultimoBloco: 40n, eventos: [] }));
    render(<Registros carregarRegistros={carregarRegistros} medidores={medidores} />);
    expect(screen.getByText("Consultando os registros…")).toBeTruthy();
    await screen.findByText("#10");

    const primeiro = within(linha("#10"));
    expect(primeiro.getByText("· 31 confirmações")).toBeTruthy();
    expect(primeiro.getByText("Registrado")).toBeTruthy();
    expect(primeiro.getByText("—", { selector: "span" })).toBeTruthy(); // primeira leitura: sem período anterior
    expect(primeiro.getAllByTitle(TX).length).toBe(1);

    const segundo = within(linha("1.005,500 kWh")); // seq. 2: sem evento na consulta
    expect(segundo.getByText("Não localizado")).toBeTruthy();
    expect(segundo.getByText("5,500 kWh")).toBeTruthy();

    const terceiro = within(linha("#30"));
    expect(terceiro.getByText("Contador regrediu")).toBeTruthy();
    expect(terceiro.getByText("Detectada")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Exportar/ })).toBeTruthy();
    expect(carregarRegistros).toHaveBeenCalledWith(1n);
  });

  it("filtra por estado do registro", async () => {
    const usuario = userEvent.setup();
    render(<Registros carregarRegistros={async () => log} medidores={medidores.slice(0, 1)} />);
    await screen.findByText("#10");
    await usuario.selectOptions(screen.getByRole("combobox", { name: "Registro" }), "nao-encontrado");
    expect(screen.queryByText("#10")).toBeNull();
    expect(screen.getByText("Não localizado", { selector: "span" })).toBeTruthy();
  });

  it("trocar de medidor ignora a resposta atrasada do anterior e mostra lista vazia", async () => {
    const usuario = userEvent.setup();
    let resolverPrimeiro!: (valor: LogLeituraChain) => void;
    const carregarRegistros = vi.fn()
      .mockReturnValueOnce(new Promise<LogLeituraChain>((resolve) => { resolverPrimeiro = resolve; }))
      .mockResolvedValueOnce({ ultimoBloco: 40n, eventos: [] });
    render(<Registros carregarRegistros={carregarRegistros} medidores={medidores} />);
    await usuario.selectOptions(screen.getByRole("combobox", { name: "Medidor" }), "2");
    expect(await screen.findByText("Ainda não há leituras deste medidor")).toBeTruthy();
    await act(async () => resolverPrimeiro(log));
    expect(screen.queryByText("#10")).toBeNull();
  });

  it("falha de RPC não vira 'não localizado' e permite tentar de novo", async () => {
    const usuario = userEvent.setup();
    const carregarRegistros = vi.fn().mockRejectedValueOnce(new Error("HTTP 502")).mockResolvedValueOnce(log);
    render(<Registros carregarRegistros={carregarRegistros} medidores={medidores.slice(0, 1)} />);
    expect(await screen.findByText("Falha de comunicação com o serviço")).toBeTruthy();
    expect(screen.queryByText("Não localizado")).toBeNull();
    await usuario.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(screen.getByText("#10")).toBeTruthy());
  });

  it("aponta eventos sem leitura correspondente e mostra estado sem medidor", async () => {
    const orfao = { ...log, eventos: [...log.eventos, { ...log.eventos[0], sequencia: 99n }] };
    render(<Registros carregarRegistros={async () => orfao} medidores={medidores.slice(0, 1)} />);
    expect(await screen.findByText("Dados inconsistentes")).toBeTruthy();
    cleanup();
    render(<Registros carregarRegistros={vi.fn()} medidores={[]} />);
    expect(screen.getByText("Nenhum medidor associado a esta carteira")).toBeTruthy();
  });
});
