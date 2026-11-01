import { beforeAll, describe, expect, it } from "vitest";
import { criarClientePublicoRegistro, abiRegistroEnergia } from "../blockchain/conexoes";
import { classificarFalha } from "../blockchain/erros";
import {
  encontrarRecibo,
  carregarRetratoRegistro,
  lerEstadoMedidor,
  enviarEscritaRegistro,
  type EscritaRegistro,
  type FaseEscrita
} from "../blockchain/registro";
import { criarProvedorAnvil, implantarRegistro, type RegistroImplantado } from "../test/anvil";
import { estadoMedidor } from "./estadoMedidor";
import { isCadastroCompleto, planejarCadastro, executarCadastro, type DependenciasCadastro } from "./cadastro";

describe("Cadastro com a versão informativa do firmware contra RegistroEnergia real (Anvil)", () => {
  let chain: RegistroImplantado;
  let clientePublico: ReturnType<typeof criarClientePublicoRegistro>;

  beforeAll(async () => {
    chain = await implantarRegistro();
    clientePublico = criarClientePublicoRegistro(chain.config);
  });

  function dependencias(provedor = criarProvedorAnvil()): DependenciasCadastro {
    return {
      enviar: (acao: EscritaRegistro, onFase: (fase: FaseEscrita) => void) =>
        enviarEscritaRegistro(clientePublico, chain.config, chain.owner, provedor, acao, onFase),
      lerEstadoMedidor: (idMedidor) => lerEstadoMedidor(clientePublico, chain.config, idMedidor),
      encontrarRecibo: (hash) => encontrarRecibo(clientePublico, hash),
      onProgresso: () => undefined
    };
  }

  const escrever = (acao: EscritaRegistro) => enviarEscritaRegistro(clientePublico, chain.config, chain.owner, criarProvedorAnvil(), acao);
  const proximoIdMedidor = () => clientePublico.readContract({ address: chain.config.enderecoRegistro, abi: abiRegistroEnergia, functionName: "proximoIdMedidor" }) as Promise<bigint>;
  const visaoDe = async (idMedidor: bigint) => (await carregarRetratoRegistro(clientePublico, chain.config)).medidores.find((entrada) => entrada.medidor.id === idMedidor)!;

  it("registra o medidor com a versão e o cliente; sem enrollment ele ainda não é operacional", async () => {
    const resultado = await executarCadastro(
      planejarCadastro({ idDispositivo: "INT-FW-1", identidadeDispositivo: "identity-int-1", versaoFirmware: "1.5.0", cliente: chain.accounts[1] }),
      dependencias()
    );
    expect(isCadastroCompleto(resultado)).toBe(true);

    const visao = await visaoDe(resultado.idMedidor!);
    expect(visao.medidor.versaoFirmware).toBe(10_500n);
    expect(visao.cliente).toBe(chain.accounts[1]);
    expect(estadoMedidor(visao).pendencias).toEqual(["aguardando-ativacao"]);
  });

  it("carteira recusou a associação do cliente: medidor fica registrado e a retomada não registra de novo", async () => {
    const provedor = criarProvedorAnvil({ recusarEnvio: (indice) => indice === 1 });
    const parcial = await executarCadastro(
      planejarCadastro({ idDispositivo: "INT-FW-2", identidadeDispositivo: "identity-int-2", versaoFirmware: "1.4.0", cliente: chain.accounts[2] }),
      dependencias(provedor)
    );
    expect(parcial.passos.cadastrar.estado).toBe("confirmada");
    expect(parcial.passos.cliente).toMatchObject({ estado: "falhou", falha: { tipo: "recusado", recuperavel: true } });
    expect((await visaoDe(parcial.idMedidor!)).medidor.versaoFirmware).toBe(10_400n);

    const quantidadeMedidoresAntes = await proximoIdMedidor();
    const concluido = await executarCadastro(parcial, dependencias(provedor));
    expect(isCadastroCompleto(concluido)).toBe(true);
    expect(await proximoIdMedidor()).toBe(quantidadeMedidoresAntes);
    expect((await lerEstadoMedidor(clientePublico, chain.config, parcial.idMedidor!)).cliente).toBe(chain.accounts[2]);
    expect(provedor.envios).toBe(3);
  });

  it("Device ID repetido e versão zero são recusados pelo contrato como falhas definitivas", async () => {
    const duplicado = await executarCadastro(
      planejarCadastro({ idDispositivo: "INT-FW-1", identidadeDispositivo: "other", versaoFirmware: "1.5.0", cliente: "" }),
      dependencias()
    );
    expect(duplicado.idMedidor).toBeNull();
    expect(duplicado.passos.cadastrar).toMatchObject({ estado: "falhou", falha: { nomeErro: "DispositivoJaRegistrado", recuperavel: false } });

    await expect(escrever({ functionName: "registrarMedidor", args: [`0x${"01".repeat(32)}`, `0x${"02".repeat(32)}`, 0n] }))
      .rejects.toSatisfy((erro) => classificarFalha(erro).nomeErro === "ValorZero");
  });

  it("owner corrige a versão informada mesmo com cliente associado; conta sem papel de operador não pode", async () => {
    const idMedidor = (await carregarRetratoRegistro(clientePublico, chain.config)).medidores.find((entrada) => entrada.cliente === chain.accounts[1])!.medidor.id;
    await escrever({ functionName: "setVersaoFirmware", args: [idMedidor, 10_600n] });
    expect((await visaoDe(idMedidor)).medidor.versaoFirmware).toBe(10_600n);

    await expect(escrever({ functionName: "setVersaoFirmware", args: [idMedidor, 0n] }))
      .rejects.toSatisfy((erro) => classificarFalha(erro).nomeErro === "ValorZero");
    await expect(
      enviarEscritaRegistro(clientePublico, chain.config, chain.accounts[3], criarProvedorAnvil(), { functionName: "setVersaoFirmware", args: [idMedidor, 10_700n] })
    ).rejects.toSatisfy((erro) => classificarFalha(erro).nomeErro === "ApenasOperador");
  });

  it("a versão informativa não bloqueia leituras: o contrato aceita a leitura de um medidor recém-cadastrado", async () => {
    const idMedidor = (await proximoIdMedidor()) - 1n;
    await chain.registrarLeitura(idMedidor, await chain.blockTimestamp() + 1n, 100n, 1n);
    expect((await visaoDe(idMedidor)).leituras).toHaveLength(1);
  });
});
