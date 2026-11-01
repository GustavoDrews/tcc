import { describe, expect, it, vi } from "vitest";
import { stringToHex, type Address } from "viem";
import { ErroApi, type ClienteApi } from "../auth/api";
import { ErroResultadoTransacaoDesconhecido, ErroTransacaoRevertida } from "../blockchain/erros";
import type { EscritaRegistro, FaseEscrita } from "../blockchain/registro";
import { HASH, CLIENTE, recibo } from "../test/dadosTeste";
import { isEscritaGovernanca, escritaRelay, requisicaoPara, type EscritaRelay } from "./relay";

const texto = (valor: string) => stringToHex(valor, { size: 32 });
const OUTRO: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

const operacao = (estado: string, hashTransacao: string | null = HASH(5)) => ({ id: "op-1", estado, hashTransacao });

function preparar(respostas: Array<unknown | Error>, esperarRecibo: () => unknown = async () => recibo([])) {
  const requisicao = vi.fn();
  for (const resposta of respostas) {
    if (resposta instanceof Error) requisicao.mockRejectedValueOnce(resposta);
    else requisicao.mockResolvedValueOnce({ status: 201, dados: resposta });
  }
  const clientePublico = { waitForTransactionReceipt: vi.fn(esperarRecibo) };
  const fases: FaseEscrita[] = [];
  const chaves = new Map<string, string>();
  const dependencias = { api: { requisitar: requisicao } as unknown as ClienteApi, clientePublico: clientePublico as never, chaves };
  const acao: EscritaRelay = { functionName: "ativarMedidor", args: [4n] };
  return { requisicao, clientePublico, fases, chaves, executar: (escrever: EscritaRelay = acao) => escritaRelay(dependencias, escrever, (fase) => fases.push(fase)) };
}

describe("tradução das escritas para a API", () => {
  const casos: Array<[EscritaRelay, string, string, unknown]> = [
    [{ functionName: "registrarMedidor", args: [texto("ESP32-001"), texto("lumen-001"), 10_500n] }, "POST", "/v1/medidores", { idDispositivo: "ESP32-001", identidadeDispositivo: "lumen-001", versaoFirmware: 10_500 }],
    [{ functionName: "setClienteMedidor", args: [3n, CLIENTE] }, "PUT", "/v1/medidores/3/cliente", { cliente: CLIENTE }],
    [{ functionName: "proporClienteMedidor", args: [3n, CLIENTE] }, "POST", "/v1/medidores/3/troca-cliente", { cliente: CLIENTE }],
    [{ functionName: "aplicarTrocaCliente", args: [3n] }, "POST", "/v1/medidores/3/troca-cliente/aplicar", undefined],
    [{ functionName: "cancelarTrocaCliente", args: [3n] }, "DELETE", "/v1/medidores/3/troca-cliente", undefined],
    [{ functionName: "ativarMedidor", args: [3n] }, "POST", "/v1/medidores/3/ativar", undefined],
    [{ functionName: "desativarMedidor", args: [3n] }, "POST", "/v1/medidores/3/desativar", undefined],
    [{ functionName: "setVersaoFirmware", args: [3n, 10_600n] }, "PUT", "/v1/medidores/3/versao-firmware", { versaoFirmware: 10_600 }],
    [{ functionName: "regularizarViolacao", args: [3n, "OS 123"] }, "POST", "/v1/medidores/3/violacao/regularizar", { motivo: "OS 123" }],
    [{ functionName: "criarCobranca", args: [3n, 0n, 2n, 1_900_000_000n] }, "POST", "/v1/cobrancas", { idMedidor: 3, indiceLeituraInicial: 0, indiceLeituraFinal: 2, vencimento: 1_900_000_000 }],
    [{ functionName: "cancelarCobranca", args: [9n, "Cobrança duplicada"] }, "POST", "/v1/cobrancas/9/cancelar", { motivo: "Cobrança duplicada" }]
  ];

  for (const [acao, metodo, caminho, corpo] of casos) {
    it(`${acao.functionName} → ${metodo} ${caminho}`, () => {
      expect(requisicaoPara(acao)).toEqual({ metodo, caminho, ...(corpo === undefined ? {} : { corpo }) });
    });
  }

  it("cobre todas as funções do registro, exceto as de governança do owner", () => {
    const retransmitido = new Set(casos.map(([acao]) => acao.functionName));
    const governanca: EscritaRegistro["functionName"][] = ["setTarifa", "autorizarOperador", "revogarOperador"];
    expect(governanca.every((nome) => isEscritaGovernanca({ functionName: nome, args: [1n] } as EscritaRegistro))).toBe(true);
    expect([...retransmitido].every((nome) => !governanca.includes(nome))).toBe(true);
    expect(retransmitido.size).toBe(11);
  });

  it("recusa valor fora do intervalo seguro em vez de arredondar", () => {
    expect(() => requisicaoPara({ functionName: "ativarMedidor", args: [2n ** 60n] })).toThrow(/fora do intervalo/);
  });
});

describe("escritaRelay", () => {
  it("operação confirmada: informa as fases e devolve o receipt conferido no RPC público", async () => {
    const t = preparar([operacao("confirmada")]);
    const resultado = await t.executar();
    expect(resultado.hash).toBe(HASH(5));
    expect(t.fases.map((fase) => fase.fase)).toEqual(["preparando", "enviada", "confirmando"]);
    expect(t.clientePublico.waitForTransactionReceipt).toHaveBeenCalledWith({ hash: HASH(5), timeout: 15_000 });
    expect(t.requisicao.mock.calls[0][2].chaveIdempotencia).toMatch(/^[0-9a-f]{32}$/);
  });

  it("falha de rede mantém a chave: o mesmo pedido repetido não vira outra transação", async () => {
    const t = preparar([new ErroApi(0, "erro_rede", "sem rede"), operacao("confirmada")]);
    await expect(t.executar()).rejects.toMatchObject({ codigo: "erro_rede" });
    await t.executar();
    const [primeiro, segundo] = t.requisicao.mock.calls.map((chamada) => chamada[2].chaveIdempotencia);
    expect(segundo).toBe(primeiro);
    expect(t.chaves.size).toBe(0); // confirmada: a chave é liberada
  });

  it("resposta definitiva da API libera a chave: repetir depois é um pedido novo", async () => {
    const t = preparar([new ErroApi(409, "contrato_reverteu", "recusada", { erroContrato: "MedidorInvalido" }), operacao("confirmada")]);
    await expect(t.executar()).rejects.toMatchObject({ erroContrato: "MedidorInvalido" });
    expect(t.chaves.size).toBe(0);
    await t.executar();
    const [primeiro, segundo] = t.requisicao.mock.calls.map((chamada) => chamada[2].chaveIdempotencia);
    expect(segundo).not.toBe(primeiro);
  });

  it("pedidos diferentes não compartilham chave", async () => {
    const t = preparar([new ErroApi(503, "chain_indisponivel", "fora"), new ErroApi(503, "chain_indisponivel", "fora")]);
    await expect(t.executar({ functionName: "ativarMedidor", args: [1n] })).rejects.toBeInstanceOf(ErroApi);
    await expect(t.executar({ functionName: "ativarMedidor", args: [2n] })).rejects.toBeInstanceOf(ErroApi);
    expect(new Set(t.chaves.values()).size).toBe(2);
  });

  it("202 com hash: resultado desconhecido, para conferir antes de repetir", async () => {
    const t = preparar([operacao("desconhecida")]);
    const falha = await t.executar().catch((erro) => erro);
    expect(falha).toBeInstanceOf(ErroResultadoTransacaoDesconhecido);
    expect(falha.hash).toBe(HASH(5));
    expect(t.clientePublico.waitForTransactionReceipt).not.toHaveBeenCalled();
  });

  it("202 sem hash: o pedido existe mas nada foi enviado; mantém a chave para repetir", async () => {
    const t = preparar([operacao("pendente", null)]);
    await expect(t.executar()).rejects.toMatchObject({ codigo: "operacao_pendente" });
    expect(t.chaves.size).toBe(1);
  });

  it("receipt com falha no RPC público vira transação revertida", async () => {
    const t = preparar([operacao("confirmada")], async () => recibo([], "reverted"));
    await expect(t.executar()).rejects.toBeInstanceOf(ErroTransacaoRevertida);
  });

  it("RPC público indisponível depois da confirmação da API vira resultado desconhecido", async () => {
    const t = preparar([operacao("confirmada")], async () => { throw new Error("timeout"); });
    await expect(t.executar()).rejects.toBeInstanceOf(ErroResultadoTransacaoDesconhecido);
  });

  it("não deixa uma carteira de outro endereço participar: nada é assinado no navegador", async () => {
    const t = preparar([operacao("confirmada")]);
    await t.executar({ functionName: "setClienteMedidor", args: [1n, OUTRO] });
    expect(t.requisicao.mock.calls[0].slice(0, 2)).toEqual(["PUT", "/v1/medidores/1/cliente"]);
  });
});
