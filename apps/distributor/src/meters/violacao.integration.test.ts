import { decodeEventLog } from "viem";
import { beforeAll, describe, expect, it } from "vitest";
import { criarClientePublicoRegistro, abiRegistroEnergia } from "../blockchain/conexoes";
import { classificarFalha } from "../blockchain/erros";
import { carregarRetratoRegistro, enviarEscritaRegistro, type EscritaRegistro } from "../blockchain/registro";
import { criarProvedorAnvil, implantarRegistro, type RegistroImplantado } from "../test/anvil";
import { estadoMedidor } from "./estadoMedidor";

describe("Distribuidora: regularização de violação no Anvil", () => {
  let chain: RegistroImplantado;
  let clientePublico: ReturnType<typeof criarClientePublicoRegistro>;
  let idMedidor: bigint;

  const envioOwner = (acao: EscritaRegistro) => enviarEscritaRegistro(clientePublico, chain.config, chain.owner, criarProvedorAnvil(), acao);
  const violacaoMedidor = async () => (await carregarRetratoRegistro(clientePublico, chain.config)).medidores.find(({ medidor }) => medidor.id === idMedidor)!;
  const falha = (promessa: Promise<unknown>) => promessa.then(() => null, (erro: unknown) => classificarFalha(erro).mensagem);

  beforeAll(async () => {
    chain = await implantarRegistro();
    clientePublico = criarClientePublicoRegistro(chain.config);
    idMedidor = await chain.registrarMedidor("TAMPER-1", { firmware: 1n, cliente: chain.accounts[1] });
    const agora = await chain.blockTimestamp();
    await chain.registrarLeitura(idMedidor, agora - 3_600n, 1_000n, 1n);
    await chain.registrarLeitura(idMedidor, agora - 1_800n, 1_100n, 2n, true);
  });

  it("owner regulariza com motivo; histórico mantém a marcação e leituras normais voltam a ser aceitas", async () => {
    expect(estadoMedidor(await violacaoMedidor()).violacao).toBe(true);
    expect(await falha(envioOwner({ functionName: "regularizarViolacao", args: [idMedidor, ""] }))).toBe("Informe o motivo da regularização.");

    // Conta sem permissão: o contrato rejeita (a UI não é a autorização).
    const naoOperador = await falha(enviarEscritaRegistro(clientePublico, chain.config, chain.accounts[1], criarProvedorAnvil(), {
      functionName: "regularizarViolacao", args: [idMedidor, "tentativa do cliente"]
    }));
    expect(naoOperador).toBe("Esta conta não está autorizada a operar o registro.");

    const { recibo } = await envioOwner({ functionName: "regularizarViolacao", args: [idMedidor, "OS 123: lacre conferido"] });
    const evento = recibo.logs
      .map((log) => { try { return decodeEventLog({ abi: abiRegistroEnergia, data: log.data, topics: log.topics }); } catch { return null; } })
      .find((decodificado) => decodificado?.eventName === "ViolacaoRegularizada");
    expect(evento?.args).toMatchObject({ idMedidor, motivo: "OS 123: lacre conferido" });

    const visao = await violacaoMedidor();
    expect(estadoMedidor(visao).violacao).toBe(false);
    expect(visao.leituras.map((leitura) => leitura.violacaoDetectada)).toEqual([false, true]);
    expect(await falha(envioOwner({ functionName: "regularizarViolacao", args: [idMedidor, "de novo"] }))).toBe("O medidor não tem violação registrada para regularizar.");

    await chain.registrarLeitura(idMedidor, await chain.blockTimestamp(), 1_200n, 3n);
    expect((await violacaoMedidor()).leituras.at(-1)?.violacaoDetectada).toBe(false);
  });
});
