import { beforeAll, describe, expect, it } from "vitest";
import type { Cobranca } from "@tcc/types/src/index";
import { criarClientePublicoRegistro, abiRegistroEnergia } from "../blockchain/conexoes";
import { carregarContextoCliente } from "../blockchain/registro";
import { implantarRegistro, rpc, type RegistroImplantado } from "../test/anvil";
import { montarExtrato } from "./extrato";

describe("Segunda via a partir de uma cobrança real no Anvil", () => {
  let chain: RegistroImplantado;
  let clientePublico: ReturnType<typeof criarClientePublicoRegistro>;

  beforeAll(async () => {
    chain = await implantarRegistro();
    clientePublico = criarClientePublicoRegistro(chain.config);
    const idMedidor = await chain.registrarMedidor("STATEMENT-1", { firmware: 1n, cliente: chain.accounts[1] });
    const agora = await chain.blockTimestamp();
    await chain.registrarLeitura(idMedidor, agora - 7_200n, 10_000n, 1n);
    await chain.registrarLeitura(idMedidor, agora - 3_600n, 10_270n, 2n);
    await chain.escritaOwner("setTarifa", [150n]);
    await chain.escritaOwner("criarCobranca", [idMedidor, 0n, 1n, agora + 86_400n]);
  });

  it("reproduz exatamente a cobrança on-chain e não gera transação", async () => {
    const cliente = chain.accounts[1];
    const contexto = await carregarContextoCliente(clientePublico, chain.config, cliente);
    const [cobranca] = contexto.cobrancas;
    const onChain = await clientePublico.readContract({ address: chain.config.enderecoRegistro, abi: abiRegistroEnergia, functionName: "getCobranca", args: [cobranca.id] }) as Cobranca;

    const antes = {
      bloco: await clientePublico.getBlockNumber(),
      proximoIdCobranca: await clientePublico.readContract({ address: chain.config.enderecoRegistro, abi: abiRegistroEnergia, functionName: "proximoIdCobranca" }),
      nonce: await clientePublico.getTransactionCount({ address: cliente })
    };
    const pendente = await rpc<{ pending: Record<string, unknown> }>("txpool_content");

    const extrato = montarExtrato(cobranca, contexto.medidores, { enderecoRegistro: chain.config.enderecoRegistro, chainId: 31337 }, await chain.blockTimestamp());

    expect(extrato).toMatchObject({
      idCobranca: onChain.id,
      idMedidor: onChain.idMedidor,
      cliente: onChain.cliente,
      inicioPeriodo: onChain.inicioPeriodo,
      fimPeriodo: onChain.fimPeriodo,
      indiceLeituraInicial: onChain.indiceLeituraInicial,
      indiceLeituraFinal: onChain.indiceLeituraFinal,
      consumoWh: 270n,
      tarifaWeiPorWh: 150n,
      valorWei: 40_500n,
      vencimento: onChain.vencimento,
      criadaEm: onChain.criadaEm,
      paga: false,
      estado: "pendente",
      leiturasCoerentes: true
    });
    expect(extrato.leituraInicial?.hashDados).toBe(contexto.medidores[0].leituras[0].hashDados);

    expect(await clientePublico.getBlockNumber()).toBe(antes.bloco);
    expect(await clientePublico.readContract({ address: chain.config.enderecoRegistro, abi: abiRegistroEnergia, functionName: "proximoIdCobranca" })).toBe(antes.proximoIdCobranca);
    expect(await clientePublico.getTransactionCount({ address: cliente })).toBe(antes.nonce);
    expect(await rpc<{ pending: Record<string, unknown> }>("txpool_content")).toEqual(pendente);
  });
});
