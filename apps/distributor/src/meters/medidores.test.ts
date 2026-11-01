import { describe, expect, it, vi } from "vitest";
import { stringToHex, type Address } from "viem";
import { classificarFalha, ErroResultadoTransacaoDesconhecido, ErroTransacaoRevertida } from "../blockchain/erros";
import type { EscritaRegistro, FaseEscrita, ResultadoEscrita } from "../blockchain/registro";
import { CLIENTE, HASH, contratoReverteu, logMedidorRegistrado, visaoMedidor, recibo, recusaUsuario } from "../test/dadosTeste";
import { lerVersaoFirmware } from "./firmware";
import { estadoMedidor, resumoEstado } from "./estadoMedidor";
import {
  rascunhoVazio,
  isCadastroCompleto,
  planejarCadastro,
  executarCadastro,
  validarCliente,
  validarFirmware,
  validarIdentificacao,
  type DependenciasCadastro,
  type ProgressoCadastro
} from "./cadastro";

describe("estadoMedidor", () => {
  it("só é operacional com medidor ativo e dispositivo ativado (enrollment)", () => {
    const status = estadoMedidor(visaoMedidor({ id: 1n }));
    expect(status.operacional).toBe(true);
    expect(resumoEstado(status)).toEqual({ rotulo: "Operacional", tom: "sucesso" });
  });

  it("a versão do firmware é só informativa: nem a ausência dela impede o medidor de ser operacional", () => {
    expect(estadoMedidor(visaoMedidor({ id: 1n, versaoFirmware: 0n })).operacional).toBe(true);
    expect(estadoMedidor(visaoMedidor({ id: 1n, versaoFirmware: 20_000n })).pendencias).toEqual([]);
  });

  it("sem chavePublica aguarda ativação, inativo é inativo e as causas se acumulam", () => {
    expect(resumoEstado(estadoMedidor(visaoMedidor({ id: 1n, provisionado: false }))).rotulo).toBe("Aguardando ativação");
    expect(resumoEstado(estadoMedidor(visaoMedidor({ id: 1n, ativo: false }))).rotulo).toBe("Inativo");
    const recente = estadoMedidor(visaoMedidor({ id: 2n, ativo: false, provisionado: false, cliente: null }));
    expect(recente.operacional).toBe(false);
    expect(recente.pendencias).toEqual(["inativo", "aguardando-ativacao"]);
    expect(recente.cobravel).toBe(false);
  });

  it("violação tem prioridade no resumo", () => {
    expect(resumoEstado(estadoMedidor(visaoMedidor({ id: 1n, violacao: true, provisionado: false }))).rotulo).toBe("Violação detectada");
  });

  it("sem cliente continua operacional, mas não faturável", () => {
    const status = estadoMedidor(visaoMedidor({ id: 1n, cliente: null }));
    expect(status.operacional).toBe(true);
    expect(status.cobravel).toBe(false);
  });
});

describe("lerVersaoFirmware", () => {
  it("usa a codificação major * 10000 + minor * 100 + patch", () => {
    expect(lerVersaoFirmware("1.5.0")).toBe(10_500n);
    expect(lerVersaoFirmware(" v1.4.0 ")).toBe(10_400n);
    expect(lerVersaoFirmware("12.34.56")).toBe(123_456n);
  });

  it.each(["", "1", "1.2", "1.2.3.4", "0.0.0", "1.100.0", "1.0.100", "a.b.c"])("recusa %j", (texto) => {
    expect(lerVersaoFirmware(texto)).toBeNull();
  });
});

describe("validação do cadastro", () => {
  it("exige campos obrigatórios", () => {
    expect(validarIdentificacao(rascunhoVazio, [])).toEqual({
      idDispositivo: "Informe o ID do dispositivo.",
      identidadeDispositivo: "Informe a identidade do dispositivo."
    });
  });

  it("limita a 32 bytes UTF-8, não a 32 caracteres", () => {
    const multibyte = "ç".repeat(17); // 17 caracteres, 34 bytes
    const erros = validarIdentificacao({ ...rascunhoVazio, idDispositivo: multibyte, identidadeDispositivo: "x".repeat(32) }, []);
    expect(erros.idDispositivo).toContain("excede o tamanho máximo");
    expect(erros.identidadeDispositivo).toBeUndefined();
  });

  // Mesma lista de services/oracle/test/validacao.test.ts: o cadastro recusa o que o Oracle recusaria no enrollment.
  it.each(["ESP32-001", "a.b_c-1", "A".repeat(32)])("aceita o ID de dispositivo %s", (idDispositivo) => {
    expect(validarIdentificacao({ ...rascunhoVazio, idDispositivo, identidadeDispositivo: "id" }, []).idDispositivo).toBeUndefined();
  });

  it.each(["ESP 001", "medidor-ç", "-ESP", ".ESP", "_ESP"])("recusa o ID de dispositivo %j pelo formato", (idDispositivo) => {
    expect(validarIdentificacao({ ...rascunhoVazio, idDispositivo, identidadeDispositivo: "id" }, []).idDispositivo).toContain("começando por letra ou número");
  });

  it("mantém as mensagens de vazio e de tamanho máximo antes da de formato", () => {
    expect(validarIdentificacao({ ...rascunhoVazio, idDispositivo: "", identidadeDispositivo: "id" }, []).idDispositivo).toBe("Informe o ID do dispositivo.");
    expect(validarIdentificacao({ ...rascunhoVazio, idDispositivo: "A".repeat(33), identidadeDispositivo: "id" }, []).idDispositivo).toContain("excede o tamanho máximo");
  });

  it("antecipa DispositivoJaRegistrado", () => {
    const erros = validarIdentificacao({ ...rascunhoVazio, idDispositivo: "DEMO-001", identidadeDispositivo: "id" }, [stringToHex("DEMO-001", { size: 32 })]);
    expect(erros.idDispositivo).toContain("Já existe");
  });

  it("a versão do firmware é obrigatória e precisa estar no formato x.y.z", () => {
    expect(validarFirmware(rascunhoVazio).versaoFirmware).toContain("Informe a versão");
    expect(validarFirmware({ ...rascunhoVazio, versaoFirmware: "2" }).versaoFirmware).toContain("formato 1.2.3");
    expect(validarFirmware({ ...rascunhoVazio, versaoFirmware: "1.5.0" })).toEqual({});
  });

  it("cliente é opcional, mas validado quando informado", () => {
    expect(validarCliente(rascunhoVazio)).toEqual({});
    expect(validarCliente({ ...rascunhoVazio, cliente: "0x123" }).cliente).toContain("inválido");
    expect(validarCliente({ ...rascunhoVazio, cliente: `0x${"0".repeat(40)}` }).cliente).toContain("zero");
    expect(validarCliente({ ...rascunhoVazio, cliente: CLIENTE })).toEqual({});
  });
});

const rascunho = { idDispositivo: "DEV-9", identidadeDispositivo: "identity-9", versaoFirmware: "1.5.0", cliente: CLIENTE };

function dependencias(alteracoes: Partial<DependenciasCadastro> & { falhas?: Record<string, unknown[]> } = {}) {
  const chamadas: EscritaRegistro[] = [];
  const falhas = alteracoes.falhas ?? {};
  const chain = { cliente: null as Address | null };
  const enviar = vi.fn(async (acao: EscritaRegistro, onFase: (fase: FaseEscrita) => void): Promise<ResultadoEscrita> => {
    chamadas.push(acao);
    onFase({ fase: "preparando" });
    const falha = falhas[acao.functionName]?.shift();
    if (falha) throw falha;
    onFase({ fase: "aguardando-carteira" });
    onFase({ fase: "confirmando", hash: HASH(chamadas.length) });
    if (acao.functionName === "setClienteMedidor") chain.cliente = acao.args[1];
    const logs = acao.functionName === "registrarMedidor" ? [logMedidorRegistrado(9n)] : [];
    return { hash: HASH(chamadas.length), recibo: recibo(logs) };
  });
  const logProgresso: ProgressoCadastro[] = [];
  return {
    chamadas,
    chain,
    logProgresso,
    deps: {
      enviar,
      lerEstadoMedidor: vi.fn(async () => ({ ...chain })),
      encontrarRecibo: vi.fn(async () => null),
      onProgresso: (progresso: ProgressoCadastro) => logProgresso.push(progresso),
      ...alteracoes
    } satisfies DependenciasCadastro
  };
}

describe("executarCadastro", () => {
  it("executa registro (com a versão informativa) e cliente em sequência, com o idMedidor do evento", async () => {
    const bancada = dependencias();
    const resultado = await executarCadastro(planejarCadastro(rascunho), bancada.deps);
    expect(bancada.chamadas.map((chamada) => chamada.functionName)).toEqual(["registrarMedidor", "setClienteMedidor"]);
    expect(bancada.chamadas[0].args).toEqual([stringToHex("DEV-9", { size: 32 }), stringToHex("identity-9", { size: 32 }), 10_500n]);
    expect(bancada.chamadas[1].args).toEqual([9n, CLIENTE]);
    expect(resultado.idMedidor).toBe(9n);
    expect(isCadastroCompleto(resultado)).toBe(true);
    // Progresso intermediário passa pelos estados de transação antes de confirmar.
    expect(bancada.logProgresso.some((entrada) => entrada.passos.cadastrar.estado === "rodando")).toBe(true);
  });

  it("sem cliente pula setClienteMedidor", async () => {
    const bancada = dependencias();
    const resultado = await executarCadastro(planejarCadastro({ ...rascunho, cliente: "" }), bancada.deps);
    expect(bancada.chamadas.map((chamada) => chamada.functionName)).toEqual(["registrarMedidor"]);
    expect(resultado.passos.cliente.estado).toBe("ignorada");
    expect(isCadastroCompleto(resultado)).toBe(true);
  });

  it("falha na associação do cliente deixa o medidor registrado; a retomada não repete registrarMedidor", async () => {
    const bancada = dependencias({ falhas: { setClienteMedidor: [recusaUsuario()] } });
    const parcial = await executarCadastro(planejarCadastro(rascunho), bancada.deps);
    expect(parcial.idMedidor).toBe(9n);
    expect(parcial.passos.cadastrar.estado).toBe("confirmada");
    expect(parcial.passos.cliente).toMatchObject({ estado: "falhou", falha: { tipo: "recusado", recuperavel: true } });
    expect(isCadastroCompleto(parcial)).toBe(false);

    const retomado = await executarCadastro(parcial, bancada.deps);
    expect(bancada.chamadas.map((chamada) => chamada.functionName)).toEqual(["registrarMedidor", "setClienteMedidor", "setClienteMedidor"]);
    expect(isCadastroCompleto(retomado)).toBe(true);
  });

  it("revert do contrato é definitivo (versão zero é recusada)", async () => {
    const bancada = dependencias({ falhas: { registrarMedidor: [contratoReverteu("ValorZero")] } });
    const parcial = await executarCadastro(planejarCadastro(rascunho), bancada.deps);
    expect(parcial.passos.cadastrar).toMatchObject({ estado: "falhou", falha: { tipo: "contrato", recuperavel: false, nomeErro: "ValorZero" } });
    expect(bancada.chamadas).toHaveLength(1);
  });

  it("pula a associação que já está aplicada on-chain", async () => {
    const bancada = dependencias();
    bancada.chain.cliente = CLIENTE;
    const resultado = await executarCadastro(planejarCadastro(rascunho, 5n), bancada.deps);
    expect(bancada.chamadas).toEqual([]);
    expect(resultado.passos.cliente).toMatchObject({ estado: "confirmada", nota: "Cliente já associado" });
  });

  it("resultado desconhecido consulta o receipt antes de reenviar", async () => {
    const bancada = dependencias({ falhas: { setClienteMedidor: [new ErroResultadoTransacaoDesconhecido(HASH(77), new Error("timeout"))] } });
    const parcial = await executarCadastro(planejarCadastro(rascunho), bancada.deps);
    expect(parcial.passos.cliente).toMatchObject({ estado: "falhou", falha: { tipo: "resultado-desconhecido", hash: HASH(77) } });

    // Nó ainda sem receipt: nenhuma nova transação.
    const aindaDesconhecido = await executarCadastro(parcial, bancada.deps);
    expect(bancada.chamadas.filter((chamada) => chamada.functionName === "setClienteMedidor")).toHaveLength(1);
    expect(aindaDesconhecido.passos.cliente.estado).toBe("falhou");

    // Receipt aparece com sucesso: marca como confirmada sem reenviar.
    vi.mocked(bancada.deps.encontrarRecibo).mockResolvedValueOnce(recibo());
    const concluido = await executarCadastro(aindaDesconhecido, bancada.deps);
    expect(bancada.chamadas.filter((chamada) => chamada.functionName === "setClienteMedidor")).toHaveLength(1);
    expect(concluido.passos.cliente).toMatchObject({ estado: "confirmada", hash: HASH(77) });
  });
});

describe("classificarFalha", () => {
  it("separa recuperáveis de definitivos", () => {
    expect(classificarFalha(recusaUsuario())).toMatchObject({ tipo: "recusado", recuperavel: true });
    expect(classificarFalha(new ErroTransacaoRevertida(HASH(1)))).toMatchObject({ tipo: "recusada", recuperavel: false, hash: HASH(1) });
    expect(classificarFalha(contratoReverteu("CobrancaJaExiste"))).toMatchObject({ tipo: "contrato", recuperavel: false, mensagem: "Este período de leituras já foi cobrado." });
    expect(classificarFalha(new TypeError("fetch failed"))).toMatchObject({ tipo: "rede", recuperavel: true });
    expect(classificarFalha(new Error("??"))).toMatchObject({ tipo: "outro", recuperavel: false });
  });
});
