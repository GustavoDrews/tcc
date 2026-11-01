import { beforeAll, describe, expect, it } from "vitest";
import { encodeFunctionData } from "viem";
import type { Cobranca } from "@tcc/types/src/index";
import { criarClientePublicoRegistro, abiRegistroEnergia } from "../blockchain/conexoes";
import { ErroTransacaoRevertida, classificarFalha } from "../blockchain/erros";
import { encontrarRecibo, carregarRetratoRegistro, enviarEscritaRegistro, type EscritaRegistro, type FaseEscrita } from "../blockchain/registro";
import { criarProvedorAnvil, implantarRegistro, rpc, type RegistroImplantado } from "../test/anvil";
import { planejarProximaCobranca, prepararNovaTentativa, executarLote, type ItemLote } from "./lote";

describe("Cobrança em lote contra RegistroEnergia real (Anvil)", () => {
  let chain: RegistroImplantado;
  let clientePublico: ReturnType<typeof criarClientePublicoRegistro>;
  const idsMedidores: bigint[] = [];

  beforeAll(async () => {
    chain = await implantarRegistro();
    clientePublico = criarClientePublicoRegistro(chain.config);
    await chain.escritaOwner("setTarifa", [100n]);
    const cliente = chain.accounts[1];
    // 1 e 2 elegíveis, 3 sem cliente, 4 já faturado até a última leitura, 5 elegível (falha forçada).
    idsMedidores.push(await chain.registrarMedidor("BATCH-1", { firmware: 1n, cliente }));
    idsMedidores.push(await chain.registrarMedidor("BATCH-2", { firmware: 1n, cliente }));
    idsMedidores.push(await chain.registrarMedidor("BATCH-3", { firmware: 1n }));
    idsMedidores.push(await chain.registrarMedidor("BATCH-4", { firmware: 1n, cliente }));
    idsMedidores.push(await chain.registrarMedidor("BATCH-5", { firmware: 1n, cliente }));
    const agora = await chain.blockTimestamp();
    const energias = [[1000n, 1120n], [5000n, 5300n], [200n, 260n], [700n, 800n], [10n, 50n]];
    for (const [indice, idMedidor] of idsMedidores.entries()) {
      await chain.registrarLeitura(idMedidor, agora - 7200n, energias[indice][0], 1n);
      await chain.registrarLeitura(idMedidor, agora - 3600n, energias[indice][1], 2n);
    }
    await chain.escritaOwner("criarCobranca", [idsMedidores[3], 0n, 1n, agora + 86_400n]);
  });

  const proximoIdCobranca = () => clientePublico.readContract({ address: chain.config.enderecoRegistro, abi: abiRegistroEnergia, functionName: "proximoIdCobranca" }) as Promise<bigint>;

  function enviarCom(provedor = criarProvedorAnvil()) {
    return (acao: EscritaRegistro, onFase: (fase: FaseEscrita) => void) =>
      enviarEscritaRegistro(clientePublico, chain.config, chain.owner, provedor, acao, onFase);
  }

  it("cria cobranças reais só para elegíveis, isola a falha de um item e repete sem duplicar", async () => {
    const retrato = await carregarRetratoRegistro(clientePublico, chain.config);
    const planos = retrato.medidores.map((visao) => planejarProximaCobranca(visao, retrato.cobrancas, retrato.tarifaWeiPorWh));
    expect(planos.map((plano) => plano.elegivel)).toEqual([true, true, false, false, true]);
    expect(planos[2].motivo).toBe("sem-cliente");
    expect(planos[3].motivo).toBe("leituras-insuficientes");

    const vencimento = (await chain.blockTimestamp()) + 86_400n;
    const fila: ItemLote[] = planos.filter((plano) => plano.elegivel).map((plano) => ({ plano, status: { estado: "na_fila" } }));
    // A carteira recusa a 2ª assinatura do lote (medidor 2); 1 e 5 seguem normalmente.
    const provedor = criarProvedorAnvil({ recusarEnvio: (indice) => indice === 1 });
    const cobrancasAntes = await proximoIdCobranca();
    const primeiro = await executarLote(fila, { vencimento, enviar: enviarCom(provedor), encontrarRecibo: (hash) => encontrarRecibo(clientePublico, hash), onItem: () => undefined });

    expect(primeiro.map((item) => item.status.estado)).toEqual(["confirmada", "falhou", "confirmada"]);
    expect(primeiro[1].status).toMatchObject({ falha: { tipo: "recusado", recuperavel: true } });
    expect(await proximoIdCobranca()).toBe(cobrancasAntes + 2n);

    const depoisDoPrimeiro = await carregarRetratoRegistro(clientePublico, chain.config);
    const criado = (id: bigint) => depoisDoPrimeiro.cobrancas.find((cobranca) => cobranca.id === id) as Cobranca;
    const confirmada1 = primeiro[0].status as { idCobranca: bigint };
    expect(criado(confirmada1.idCobranca)).toMatchObject({ idMedidor: idsMedidores[0], consumoWh: 120n, valorWei: 12_000n, tarifaWeiPorWh: 100n, vencimento });
    expect(depoisDoPrimeiro.cobrancas.some((cobranca) => cobranca.idMedidor === idsMedidores[1])).toBe(false);
    expect(depoisDoPrimeiro.cobrancas.some((cobranca) => cobranca.idMedidor === idsMedidores[2])).toBe(false);

    const filaRepeticao = await prepararNovaTentativa(primeiro, depoisDoPrimeiro, (hash) => encontrarRecibo(clientePublico, hash));
    expect(filaRepeticao.map((item) => item.status.estado)).toEqual(["confirmada", "na_fila", "confirmada"]);
    const segundo = await executarLote(filaRepeticao, { vencimento, enviar: enviarCom(), encontrarRecibo: (hash) => encontrarRecibo(clientePublico, hash), onItem: () => undefined });
    expect(segundo.map((item) => item.status.estado)).toEqual(["confirmada", "confirmada", "confirmada"]);
    expect(await proximoIdCobranca()).toBe(cobrancasAntes + 3n);

    // Terceira tentativa: nada recuperável, nenhuma transação nova.
    const depoisDoSegundo = await carregarRetratoRegistro(clientePublico, chain.config);
    const terceiro = await executarLote(await prepararNovaTentativa(segundo, depoisDoSegundo, (hash) => encontrarRecibo(clientePublico, hash)), {
      vencimento, enviar: enviarCom(), encontrarRecibo: (hash) => encontrarRecibo(clientePublico, hash), onItem: () => undefined
    });
    expect(terceiro.map((item) => item.status.estado)).toEqual(["confirmada", "confirmada", "confirmada"]);
    expect(await proximoIdCobranca()).toBe(cobrancasAntes + 3n);
  });

  it("reenvio de período já cobrado vira 'já faturado' (CobrancaJaExiste) sem criar cobrança", async () => {
    const retrato = await carregarRetratoRegistro(clientePublico, chain.config);
    const visao = retrato.medidores.find((entrada) => entrada.medidor.id === idsMedidores[0])!;
    // Plano antigo (antes da cobrança) reenviado por engano.
    const defasada: ItemLote[] = [{ plano: planejarProximaCobranca(visao, [], retrato.tarifaWeiPorWh), status: { estado: "na_fila" } }];
    const antes = await proximoIdCobranca();
    const resultado = await executarLote(defasada, { vencimento: (await chain.blockTimestamp()) + 86_400n, enviar: enviarCom(), encontrarRecibo: (hash) => encontrarRecibo(clientePublico, hash), onItem: () => undefined });
    expect(resultado[0].status.estado).toBe("ja-cobrada");
    expect(await proximoIdCobranca()).toBe(antes);
  });

  it("transação incluída em bloco mas revertida é reportada como revertida, com hash", async () => {
    const retrato = await carregarRetratoRegistro(clientePublico, chain.config);
    const visao = retrato.medidores.find((entrada) => entrada.medidor.id === idsMedidores[2])!;
    await chain.escritaOwner("setClienteMedidor", [visao.medidor.id, chain.accounts[1]]);
    const vencimento = (await chain.blockTimestamp()) + 86_400n;
    const args = [visao.medidor.id, 0n, 1n, vencimento] as const;

    // Sem automine: a primeira criarCobranca fica pendente; a segunda (mesmo par) passa na simulação contra o bloco
    // atual e só reverte quando as duas entram no mesmo bloco.
    await rpc("evm_setAutomine", [false]);
    try {
      await rpc("eth_sendTransaction", [{
        from: chain.owner,
        to: chain.config.enderecoRegistro,
        data: encodeFunctionData({ abi: abiRegistroEnergia, functionName: "criarCobranca", args }),
        gas: "0x100000"
      }]);
      const resultado = enviarEscritaRegistro(clientePublico, chain.config, chain.owner, criarProvedorAnvil(), { functionName: "criarCobranca", args }, (fase) => {
        if (fase.fase === "enviada") void rpc("evm_mine");
      });
      const erro = await resultado.catch((capturado: unknown) => capturado);
      expect(erro).toBeInstanceOf(ErroTransacaoRevertida);
      expect(classificarFalha(erro)).toMatchObject({ tipo: "recusada", recuperavel: false });
      const recibo = await encontrarRecibo(clientePublico, (erro as ErroTransacaoRevertida).hash);
      expect(recibo?.status).toBe("reverted");
    } finally {
      await rpc("evm_setAutomine", [true]);
    }
  });
});
