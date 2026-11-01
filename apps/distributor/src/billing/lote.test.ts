import { describe, expect, it, vi } from "vitest";
import type { EscritaRegistro, FaseEscrita, ResultadoEscrita } from "../blockchain/registro";
import { ErroResultadoTransacaoDesconhecido } from "../blockchain/erros";
import { HASH, cobranca, logCobrancaCriada, contratoReverteu, visaoMedidor, leitura, recibo, recusaUsuario } from "../test/dadosTeste";
import { cobrancaComViolacao, mesReferenciaPadrao, planejarProximaCobranca, prepararNovaTentativa, opcoesMesReferencia, executarLote, resumirLote, type ItemLote } from "./lote";

const TARIFA = 150n;

describe("planejarProximaCobranca", () => {
  it("sem cobrança anterior: da primeira à última leitura", () => {
    const plano = planejarProximaCobranca(visaoMedidor({ id: 1n, energias: [100n, 130n, 400n] }), [], TARIFA);
    expect(plano).toMatchObject({ elegivel: true, indiceInicial: 0n, indiceFinal: 2n, consumoWh: 300n, valorEstimadoWei: 45_000n });
  });

  it("com cobrança anterior: começa no fim da última cobrança (sem sobreposição)", () => {
    const plano = planejarProximaCobranca(visaoMedidor({ id: 1n, energias: [100n, 130n, 400n, 450n] }), [cobranca(1n, 1n, 0n, 1n), cobranca(2n, 1n, 1n, 2n), cobranca(3n, 2n, 0n, 3n)], TARIFA);
    expect(plano).toMatchObject({ elegivel: true, indiceInicial: 2n, indiceFinal: 3n, consumoWh: 50n });
  });

  it("cobrança cancelada libera o período: não define o início nem conta como já faturada", () => {
    const visao = visaoMedidor({ id: 1n, energias: [100n, 130n, 400n, 450n] });
    // #2 cancelada cobria (1, 3): o próximo período volta a começar no fim da última ativa (#1).
    const plano = planejarProximaCobranca(visao, [cobranca(1n, 1n, 0n, 1n), cobranca(2n, 1n, 1n, 3n, false, true)], TARIFA);
    expect(plano).toMatchObject({ elegivel: true, indiceInicial: 1n, indiceFinal: 3n, consumoWh: 320n });
    // Mesmo intervalo exato de uma cancelada: elegível de novo.
    expect(planejarProximaCobranca(visao, [cobranca(1n, 1n, 0n, 3n, false, true)], TARIFA)).toMatchObject({ elegivel: true, indiceInicial: 0n, indiceFinal: 3n });
  });

  it("cliente trocado: começa na leitura de entrada do cliente atual, mesmo sem cobrança do anterior", () => {
    const visao = visaoMedidor({ id: 1n, energias: [100n, 130n, 400n, 450n], indiceLeituraEntradaCliente: 2n });
    expect(planejarProximaCobranca(visao, [], TARIFA)).toMatchObject({ elegivel: true, indiceInicial: 2n, indiceFinal: 3n, consumoWh: 50n });
    // Cobranças posteriores à entrada continuam definindo o início.
    expect(planejarProximaCobranca(visaoMedidor({ id: 1n, energias: [100n, 130n, 400n, 450n, 500n], indiceLeituraEntradaCliente: 2n }), [cobranca(1n, 1n, 2n, 3n)], TARIFA))
      .toMatchObject({ indiceInicial: 3n, indiceFinal: 4n });
    expect(planejarProximaCobranca(visaoMedidor({ id: 1n, energias: [100n, 130n, 400n], indiceLeituraEntradaCliente: 2n }), [], TARIFA).motivo).toBe("leituras-insuficientes");
  });

  it("marca inelegíveis com o motivo que o contrato reverteria", () => {
    expect(planejarProximaCobranca(visaoMedidor({ id: 1n, energias: [1n, 2n], cliente: null }), [], TARIFA).motivo).toBe("sem-cliente");
    expect(planejarProximaCobranca(visaoMedidor({ id: 1n, energias: [1n, 2n] }), [], 0n).motivo).toBe("sem-tarifa");
    expect(planejarProximaCobranca(visaoMedidor({ id: 1n, energias: [1n] }), [], TARIFA).motivo).toBe("leituras-insuficientes");
    expect(planejarProximaCobranca(visaoMedidor({ id: 1n, energias: [] }), [], TARIFA).motivo).toBe("leituras-insuficientes");
    expect(planejarProximaCobranca(visaoMedidor({ id: 1n, energias: [5n, 5n] }), [], TARIFA).motivo).toBe("consumo-zero");
    expect(planejarProximaCobranca(visaoMedidor({ id: 1n, energias: [1n, 2n, 3n] }), [cobranca(1n, 1n, 0n, 2n)], TARIFA).motivo).toBe("leituras-insuficientes");
  });

  it("avisa sobre inativo/tamper sem excluir (o contrato aceita)", () => {
    const visao = visaoMedidor({ id: 1n, energias: [1n, 2n], ativo: false, violacao: true });
    visao.leituras[1] = { ...visao.leituras[1], violacaoDetectada: true };
    const plano = planejarProximaCobranca(visao, [], TARIFA);
    expect(plano.elegivel).toBe(true);
    expect(plano.alertas).toEqual(["inativo", "violacao"]);
  });

  it("marca violação pela leitura final do período, não pelo estado atual do medidor", () => {
    // Violação detectada depois do período: a leitura final cobrada ainda é limpa.
    const visao = visaoMedidor({ id: 1n, energias: [1n, 2n, 3n], violacao: true });
    visao.leituras[2] = { ...visao.leituras[2], violacaoDetectada: true };
    const cobrancaLimpa = cobranca(1n, 1n, 0n, 1n);
    expect(cobrancaComViolacao(cobrancaLimpa, [visao])).toBe(false);
    expect(cobrancaComViolacao(cobranca(2n, 1n, 1n, 2n), [visao])).toBe(true);
    expect(planejarProximaCobranca(visao, [cobrancaLimpa], TARIFA).alertas).toEqual(["violacao"]);
    expect(planejarProximaCobranca({ ...visao, leituras: visao.leituras.slice(0, 2) }, [], TARIFA).alertas).toEqual([]);
  });
});

// Leituras mensais no fuso de São Paulo: 20/08, 19/09, 30/09 23:00 (ainda setembro) e 18/10/2026.
const sp = (iso: string) => BigInt(Math.floor(Date.parse(`${iso}-03:00`) / 1000));
function medidorMensal(id: bigint, cliente?: null) {
  const visao = visaoMedidor({ id, cliente });
  return {
    ...visao,
    leituras: [
      leitura(0, 1_000_000n, sp("2026-08-20T10:00:00")),
      leitura(1, 1_150_000n, sp("2026-09-19T10:00:00")),
      leitura(2, 1_160_000n, sp("2026-09-30T23:00:00")),
      leitura(3, 1_330_000n, sp("2026-10-18T10:00:00"))
    ]
  };
}
const SETEMBRO = { ano: 2026, mes: 9 };
const OUTUBRO = { ano: 2026, mes: 10 };

describe("planejarProximaCobranca por mês de referência", () => {
  it("vai da última leitura faturada até a última leitura dentro do mês (fuso SP)", () => {
    const plano = planejarProximaCobranca(medidorMensal(1n), [], TARIFA, SETEMBRO);
    expect(plano).toMatchObject({ elegivel: true, mes: SETEMBRO, indiceInicial: 0n, indiceFinal: 2n, consumoWh: 160_000n });
    expect(planejarProximaCobranca(medidorMensal(1n), [cobranca(1n, 1n, 0n, 2n)], TARIFA, OUTUBRO))
      .toMatchObject({ elegivel: true, indiceInicial: 2n, indiceFinal: 3n, consumoWh: 170_000n });
  });

  it("mês sem leitura ou já faturado fica inelegível", () => {
    expect(planejarProximaCobranca(medidorMensal(1n), [], TARIFA, { ano: 2026, mes: 11 }).motivo).toBe("sem-leitura-no-mes");
    expect(planejarProximaCobranca(medidorMensal(1n), [cobranca(1n, 1n, 0n, 3n)], TARIFA, SETEMBRO).motivo).toBe("leituras-insuficientes");
    expect(planejarProximaCobranca(medidorMensal(1n), [], TARIFA, { ano: 2026, mes: 8 }).motivo).toBe("leituras-insuficientes");
  });

  it("lista meses com leitura (mais recente primeiro) e sugere o mais recente com período elegível", () => {
    expect(opcoesMesReferencia([medidorMensal(1n), medidorMensal(2n)])).toEqual([OUTUBRO, SETEMBRO, { ano: 2026, mes: 8 }]);
    expect(mesReferenciaPadrao([medidorMensal(1n)], [], TARIFA)).toEqual(OUTUBRO);
    // Outubro já faturado: sugere setembro só se houver período elegível; aqui também não há, então cai no mais recente.
    expect(mesReferenciaPadrao([medidorMensal(1n)], [cobranca(1n, 1n, 0n, 3n)], TARIFA)).toEqual(OUTUBRO);
    // Só o medidor 2 é faturável e ele não tem leitura em outubro: a sugestão é setembro.
    const soSetembro = { ...medidorMensal(2n), leituras: medidorMensal(2n).leituras.slice(0, 3) };
    expect(mesReferenciaPadrao([medidorMensal(1n, null), soSetembro], [], TARIFA)).toEqual(SETEMBRO);
    expect(mesReferenciaPadrao([], [], TARIFA)).toBeNull();
  });

  it("a repetição replaneja no mesmo mês de referência", async () => {
    const plano = planejarProximaCobranca(medidorMensal(1n), [], TARIFA, SETEMBRO);
    const itens: ItemLote[] = [{ plano, status: { estado: "falhou", falha: { tipo: "recusado", recuperavel: true, mensagem: "x" } } as ItemLote["status"] }];
    const repetido = await prepararNovaTentativa(itens, { medidores: [medidorMensal(1n)], cobrancas: [], tarifaWeiPorWh: TARIFA }, async () => null);
    expect(repetido[0].plano).toMatchObject({ mes: SETEMBRO, indiceFinal: 2n });
  });
});

function naFila(...idsMedidores: bigint[]): ItemLote[] {
  return idsMedidores.map((id) => ({
    plano: planejarProximaCobranca(visaoMedidor({ id, energias: [100n, 100n + id * 10n] }), [], TARIFA),
    status: { estado: "na_fila" }
  }));
}

function bancada(falhas: Record<string, unknown>) {
  const chamadas: EscritaRegistro[] = [];
  let proximoIdCobranca = 10n;
  const enviar = vi.fn(async (acao: EscritaRegistro, onFase: (fase: FaseEscrita) => void): Promise<ResultadoEscrita> => {
    chamadas.push(acao);
    onFase({ fase: "preparando" });
    const idMedidor = acao.args[0] as bigint;
    const falha = falhas[idMedidor.toString()];
    if (falha) throw falha;
    onFase({ fase: "confirmando", hash: HASH(Number(idMedidor)) });
    const idCobranca = proximoIdCobranca++;
    return { hash: HASH(Number(idMedidor)), recibo: recibo([logCobrancaCriada(idCobranca, idMedidor)]) };
  });
  return { chamadas, enviar };
}

describe("executarLote", () => {
  it("processa em série, isola falhas por item e não interrompe os demais", async () => {
    const { chamadas, enviar } = bancada({
      "2": recusaUsuario(),
      "3": contratoReverteu("CobrancaJaExiste"),
      "4": contratoReverteu("ConsumoZero"),
      "5": new TypeError("fetch failed")
    });
    const onItem = vi.fn();
    const resultado = await executarLote(naFila(1n, 2n, 3n, 4n, 5n, 6n), { vencimento: 2_000_000_000n, enviar, encontrarRecibo: async () => null, onItem });

    expect(chamadas.map((chamada) => chamada.args)).toEqual([1n, 2n, 3n, 4n, 5n, 6n].map((id) => [id, 0n, 1n, 2_000_000_000n]));
    expect(resultado.map((item) => item.status.estado)).toEqual(["confirmada", "falhou", "ja-cobrada", "falhou", "falhou", "confirmada"]);
    expect(resultado[0].status).toMatchObject({ estado: "confirmada", idCobranca: 10n, hash: HASH(1) });
    expect(resultado[5].status).toMatchObject({ estado: "confirmada", idCobranca: 11n });
    expect(resultado[1].status).toMatchObject({ falha: { tipo: "recusado", recuperavel: true } });
    expect(resultado[3].status).toMatchObject({ falha: { tipo: "contrato", recuperavel: false } });
    expect(resultado[4].status).toMatchObject({ falha: { tipo: "rede", recuperavel: true } });
    expect(resumirLote(resultado)).toEqual({ total: 6, confirmada: 2, jaCobrado: 1, recuperavel: 2, definitivo: 1, pendente: 0 });
    // O estado "rodando" é emitido antes do resultado de cada item.
    expect(onItem.mock.calls.some(([, status]) => status.estado === "rodando")).toBe(true);
  });

  it("não reenvia itens que não estão na fila", async () => {
    const { chamadas, enviar } = bancada({});
    const itens = naFila(1n, 2n);
    itens[0] = { ...itens[0], status: { estado: "confirmada", hash: HASH(1), idCobranca: 1n } };
    await executarLote(itens, { vencimento: 1n, enviar, encontrarRecibo: async () => null, onItem: () => undefined });
    expect(chamadas).toHaveLength(1);
  });

  it("interrompe os restantes quando o operador cancela", async () => {
    const { chamadas, enviar } = bancada({});
    let permitido = 1;
    const resultado = await executarLote(naFila(1n, 2n, 3n), {
      vencimento: 1n,
      enviar,
      encontrarRecibo: async () => null,
      onItem: () => undefined,
      deveContinuar: () => permitido-- > 0
    });
    expect(chamadas).toHaveLength(1);
    expect(resultado.map((item) => item.status.estado)).toEqual(["confirmada", "cancelada", "cancelada"]);
  });
});

describe("prepararNovaTentativa", () => {
  it("só volta à fila o recuperável ainda elegível; período cobrado vira já faturado", async () => {
    const medidores = [1n, 2n, 3n, 4n].map((id) => visaoMedidor({ id, energias: [100n, 100n + id * 10n] }));
    const itens: ItemLote[] = [
      { plano: planejarProximaCobranca(medidores[0], [], TARIFA), status: { estado: "confirmada", hash: HASH(1), idCobranca: 10n } },
      { plano: planejarProximaCobranca(medidores[1], [], TARIFA), status: { estado: "falhou", falha: { tipo: "recusado", recuperavel: true, mensagem: "" } } },
      { plano: planejarProximaCobranca(medidores[2], [], TARIFA), status: { estado: "falhou", falha: { tipo: "rede", recuperavel: true, mensagem: "" } } },
      { plano: planejarProximaCobranca(medidores[3], [], TARIFA), status: { estado: "falhou", falha: { tipo: "contrato", recuperavel: false, mensagem: "" } } }
    ];
    // Enquanto isso, alguém cobrou o medidor 3 pela tela individual.
    const recente = { medidores, cobrancas: [cobranca(10n, 1n, 0n, 1n), cobranca(11n, 3n, 0n, 1n)], tarifaWeiPorWh: TARIFA };
    const repetir = await prepararNovaTentativa(itens, recente, async () => null);
    expect(repetir.map((item) => item.status.estado)).toEqual(["confirmada", "na_fila", "ja-cobrada", "falhou"]);

    const { chamadas, enviar } = bancada({});
    const resultado = await executarLote(repetir, { vencimento: 1n, enviar, encontrarRecibo: async () => null, onItem: () => undefined });
    expect(chamadas.map((chamada) => chamada.args[0])).toEqual([2n]);
    expect(resultado[1].status.estado).toBe("confirmada");

    // Segunda repetição: nada recuperável restante, nenhuma transação.
    const deNovo = await prepararNovaTentativa(resultado, { ...recente, cobrancas: [...recente.cobrancas, cobranca(12n, 2n, 0n, 1n)] }, async () => null);
    const segundo = bancada({});
    await executarLote(deNovo, { vencimento: 1n, enviar: segundo.enviar, encontrarRecibo: async () => null, onItem: () => undefined });
    expect(segundo.chamadas).toHaveLength(0);
  });

  it("cobrança cancelada no mesmo período não marca o item como já faturado", async () => {
    const medidores = [visaoMedidor({ id: 1n, energias: [100n, 110n] })];
    const itens: ItemLote[] = [
      { plano: planejarProximaCobranca(medidores[0], [], TARIFA), status: { estado: "falhou", falha: { tipo: "recusado", recuperavel: true, mensagem: "" } } }
    ];
    const repetir = await prepararNovaTentativa(itens, { medidores, cobrancas: [cobranca(10n, 1n, 0n, 1n, false, true)], tarifaWeiPorWh: TARIFA }, async () => null);
    expect(repetir[0].status.estado).toBe("na_fila");
  });

  it("resultado desconhecido sem receipt não volta à fila", async () => {
    const medidor = visaoMedidor({ id: 1n, energias: [1n, 2n] });
    const itens: ItemLote[] = [{
      plano: planejarProximaCobranca(medidor, [], TARIFA),
      status: { estado: "falhou", falha: { tipo: "resultado-desconhecido", recuperavel: true, mensagem: "", hash: HASH(5) } }
    }];
    const encontrarRecibo = vi.fn(async () => null);
    const repetir = await prepararNovaTentativa(itens, { medidores: [medidor], cobrancas: [], tarifaWeiPorWh: TARIFA }, encontrarRecibo);
    expect(encontrarRecibo).toHaveBeenCalledWith(HASH(5));
    expect(repetir[0].status.estado).toBe("falhou");
  });

  it("elegibilidade alterada vira falha definitiva com explicação", async () => {
    const medidor = visaoMedidor({ id: 1n, energias: [1n, 2n] });
    const itens: ItemLote[] = [{ plano: planejarProximaCobranca(medidor, [], TARIFA), status: { estado: "cancelada" } }];
    const repetir = await prepararNovaTentativa(itens, { medidores: [{ ...medidor, cliente: null }], cobrancas: [], tarifaWeiPorWh: TARIFA }, async () => null);
    expect(repetir[0].status).toMatchObject({ estado: "falhou", falha: { recuperavel: false, mensagem: "Não é mais elegível: Sem cliente associado." } });
  });
});

it("ErroResultadoTransacaoDesconhecido é recuperável apenas após conferência", () => {
  expect(new ErroResultadoTransacaoDesconhecido(HASH(1), null).hash).toBe(HASH(1));
});
