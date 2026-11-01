import { beforeAll, describe, expect, it } from "vitest";
import type { Leitura } from "@tcc/types/src/index";
import type { Hash } from "viem";
import { criarClientePublicoRegistro, abiRegistroEnergia } from "../blockchain/conexoes";
import { carregarRegistrosLeitura } from "../blockchain/registro";
import { implantarRegistro, type RegistroImplantado } from "../test/anvil";
import { montarRegistros } from "./registros";

// Contrato próprio no Anvil efêmero: bloco e transação vêm de transações reais desta execução.
describe("Registros on-chain (Anvil)", () => {
  let chain: RegistroImplantado;
  let idMedidor: bigint;
  let idMedidorVazio: bigint;
  let idOutroMedidor: bigint;
  let txs: Hash[];

  beforeAll(async () => {
    chain = await implantarRegistro();
    idMedidor = await chain.registrarMedidor("RECORDS-1", { firmware: 1n, cliente: chain.accounts[1] });
    idMedidorVazio = await chain.registrarMedidor("RECORDS-2", { firmware: 1n, cliente: chain.accounts[1] });
    idOutroMedidor = await chain.registrarMedidor("RECORDS-3", { firmware: 1n, cliente: chain.accounts[2] });
    const agora = await chain.blockTimestamp();
    txs = [await chain.registrarLeitura(idMedidor, agora - 7_200n, 10_000n, 1n)];
    // Leitura de outro medidor, com a mesma sequencia, entre as duas do medidor consultado.
    await chain.registrarLeitura(idOutroMedidor, agora - 5_000n, 50_000n, 1n);
    txs.push(await chain.registrarLeitura(idMedidor, agora - 3_600n, 10_270n, 3n));
  });

  const lido = <T,>(functionName: string, args: readonly unknown[]) =>
    chain.publicClient.readContract({ address: chain.config.enderecoRegistro, abi: abiRegistroEnergia, functionName, args }) as Promise<T>;

  it("localiza bloco, transação e horário do bloco reais, só do medidor consultado", async () => {
    const log = await carregarRegistrosLeitura(criarClientePublicoRegistro(chain.config), chain.config, idMedidor);
    const recibos = await Promise.all(txs.map((hash) => chain.publicClient.getTransactionReceipt({ hash })));
    expect(log.ultimoBloco).toBeGreaterThanOrEqual(recibos[1].blockNumber);
    expect(log.eventos.map((evento) => evento.sequencia)).toEqual([1n, 3n]);
    expect(log.eventos.map((evento) => evento.transactionHash)).toEqual(txs);
    expect(log.eventos.map((evento) => evento.blockNumber)).toEqual(recibos.map((recibo) => recibo.blockNumber));
    for (const evento of log.eventos) {
      expect(evento.blockTimestamp).toBe((await chain.publicClient.getBlock({ blockNumber: evento.blockNumber })).timestamp);
    }

    const leituras = await Promise.all([0n, 1n].map((indice) => lido<Leitura>("getLeitura", [idMedidor, indice])));
    expect(log.eventos.map((evento) => evento.hashDados)).toEqual(leituras.map((leitura) => leitura.hashDados));

    const { registros, eventosOrfaos } = montarRegistros(leituras, log);
    expect(eventosOrfaos).toEqual([]);
    expect(registros.map((lancamento) => lancamento.status)).toEqual(["encontrado", "encontrado"]);
    expect(registros.map((lancamento) => lancamento.consumo)).toEqual([{ tipo: "primeiro" }, { tipo: "ok", wh: 270n }]);
    expect(registros[1].confirmacoes).toBe(log.ultimoBloco - recibos[1].blockNumber + 1n);
  });

  it("medidor sem leituras não traz eventos; leitura sem evento correspondente fica como não localizada", async () => {
    expect((await carregarRegistrosLeitura(criarClientePublicoRegistro(chain.config), chain.config, idMedidorVazio)).eventos).toEqual([]);
    const leitura = await lido<Leitura>("getLeitura", [idMedidor, 0n]);
    const [lancamento] = montarRegistros([leitura], { ultimoBloco: await chain.publicClient.getBlockNumber(), eventos: [] }).registros;
    expect(lancamento).toMatchObject({ status: "nao-encontrado", confirmacoes: null });
  });
});
