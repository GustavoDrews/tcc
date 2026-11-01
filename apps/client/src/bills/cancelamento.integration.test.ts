import { beforeAll, describe, expect, it } from "vitest";
import { podeOferecerPagamento, resumirCobrancas } from "../blockchain/cliente";
import { criarClientePublicoRegistro } from "../blockchain/conexoes";
import { carregarContextoCliente, enviarPagamentoCobranca } from "../blockchain/registro";
import { criarProvedorAnvil, implantarRegistro, type RegistroImplantado } from "../test/anvil";

describe("Cliente: cobrança cancelada pela distribuidora no Anvil", () => {
  let chain: RegistroImplantado;
  let clientePublico: ReturnType<typeof criarClientePublicoRegistro>;
  let cliente: `0x${string}`;

  beforeAll(async () => {
    chain = await implantarRegistro();
    clientePublico = criarClientePublicoRegistro(chain.config);
    cliente = chain.accounts[1];
    const idMedidor = await chain.registrarMedidor("CANCEL-C1", { firmware: 1n, cliente });
    const agora = await chain.blockTimestamp();
    await chain.registrarLeitura(idMedidor, agora - 7_200n, 10_000n, 1n);
    await chain.registrarLeitura(idMedidor, agora - 3_600n, 10_270n, 2n);
    await chain.escritaOwner("setTarifa", [150n]);
    await chain.escritaOwner("criarCobranca", [idMedidor, 0n, 1n, agora + 86_400n]);
    await chain.escritaOwner("cancelarCobranca", [1n, "Tarifa errada"]);
    await chain.escritaOwner("setTarifa", [100n]);
    await chain.escritaOwner("criarCobranca", [idMedidor, 0n, 1n, agora + 86_400n]);
  });

  it("mantém a cancelada no histórico, fora do resumo, sem oferecer pagamento; a corrigida é a pendente", async () => {
    const contexto = await carregarContextoCliente(clientePublico, chain.config, cliente);
    expect(contexto.cobrancas.map((cobranca) => [cobranca.id, cobranca.cancelada, cobranca.valorWei])).toEqual([[1n, true, 40_500n], [2n, false, 27_000n]]);
    expect(resumirCobrancas(contexto.cobrancas)).toEqual({ quantidadePendentes: 1, quantidadePagas: 0, totalPendenteWei: 27_000n, totalPagoWei: 0n });
    const carteira = { endereco: cliente, chainId: 31337 };
    expect(podeOferecerPagamento(contexto.cobrancas[0], carteira, 31337)).toBe(false);
    expect(podeOferecerPagamento(contexto.cobrancas[1], carteira, 31337)).toBe(true);
  });

  it("recusa pagar a cancelada antes de pedir assinatura à carteira", async () => {
    const provedor = criarProvedorAnvil();
    const saldoAntes = await clientePublico.getBalance({ address: cliente });
    await expect(enviarPagamentoCobranca(clientePublico, chain.config, cliente, provedor, 1n, () => undefined, () => undefined))
      .rejects.toThrow("Esta cobrança foi cancelada pela distribuidora e não pode ser paga.");
    expect(provedor.envios).toBe(0);
    expect(await clientePublico.getBalance({ address: cliente })).toBe(saldoAntes);
  });
});
