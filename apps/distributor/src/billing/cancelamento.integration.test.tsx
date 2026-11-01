// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createWalletClient, custom, decodeEventLog } from "viem";
import { anvil } from "viem/chains";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Cobranca } from "@tcc/types/src/index";
import type { AcoesAdministrador } from "../App";
import { criarClientePublicoRegistro, abiRegistroEnergia } from "../blockchain/conexoes";
import { classificarFalha, nomeErroContrato } from "../blockchain/erros";
import { encontrarRecibo, carregarRetratoRegistro, lerEstadoMedidor, enviarEscritaRegistro } from "../blockchain/registro";
import { Cobrancas } from "../pages/Cobrancas";
import { criarProvedorAnvil, implantarRegistro, type RegistroImplantado } from "../test/anvil";
import { restaurarAbortControllerNode } from "../test/servidorCotacao";
import { planejarProximaCobranca } from "./lote";

const TARIFA = 1_000n;

await restaurarAbortControllerNode();

describe("Distribuidora: cancelamento de cobrança no Anvil", () => {
  let chain: RegistroImplantado;
  let clientePublico: ReturnType<typeof criarClientePublicoRegistro>;
  let acoes: AcoesAdministrador;
  let idMedidor: bigint;
  let cliente: `0x${string}`;
  let vencimento: bigint;

  const getCobranca = async (idCobranca: bigint) => await clientePublico.readContract({
    address: chain.config.enderecoRegistro, abi: abiRegistroEnergia, functionName: "getCobranca", args: [idCobranca]
  }) as Cobranca;
  const envioOwner = (acao: Parameters<AcoesAdministrador["enviar"]>[0]) =>
    enviarEscritaRegistro(clientePublico, chain.config, chain.owner, criarProvedorAnvil(), acao);

  beforeAll(async () => {
    chain = await implantarRegistro();
    clientePublico = criarClientePublicoRegistro(chain.config);
    cliente = chain.accounts[1];
    await chain.escritaOwner("setTarifa", [TARIFA]);
    idMedidor = await chain.registrarMedidor("CANCEL-1", { firmware: 1n, cliente });
    const agora = await chain.blockTimestamp();
    await chain.registrarLeitura(idMedidor, agora - 7_200n, 1_000n, 1n);
    await chain.registrarLeitura(idMedidor, agora - 3_600n, 1_100n, 2n);
    await chain.registrarLeitura(idMedidor, agora - 1_800n, 1_250n, 3n);
    vencimento = agora + 86_400n;
    acoes = {
      enviar: (acao, onFase) => enviarEscritaRegistro(clientePublico, chain.config, chain.owner, criarProvedorAnvil(), acao, onFase),
      encontrarRecibo: (hash) => encontrarRecibo(clientePublico, hash),
      lerEstadoMedidor: (id) => lerEstadoMedidor(clientePublico, chain.config, id),
      atualizar: () => carregarRetratoRegistro(clientePublico, chain.config),
      setOperacaoRodando: () => undefined
    };
  });

  afterEach(() => cleanup());

  it("owner cancela, cancelada não é paga e o mesmo intervalo é refaturado com nova cobrança", async () => {
    await envioOwner({ functionName: "criarCobranca", args: [idMedidor, 0n, 2n, vencimento] });
    const [errado] = (await carregarRetratoRegistro(clientePublico, chain.config)).cobrancas;
    expect(errado).toMatchObject({ indiceLeituraInicial: 0n, indiceLeituraFinal: 2n, consumoWh: 250n, cancelada: false });

    // Intervalo reservado: nem o mesmo período nem um sobreposto são aceitos.
    await expect(envioOwner({ functionName: "criarCobranca", args: [idMedidor, 1n, 2n, vencimento] })).rejects.toSatisfy(
      (erro) => classificarFalha(erro).mensagem === "Este período de leituras já foi cobrado.");

    // Conta sem permissão: o contrato rejeita (a UI não é a autorização).
    const naoOperador = await enviarEscritaRegistro(clientePublico, chain.config, cliente, criarProvedorAnvil(), {
      functionName: "cancelarCobranca", args: [errado.id, "tentativa do cliente"]
    }).catch((erro: unknown) => erro);
    expect(classificarFalha(naoOperador).mensagem).toBe("Esta conta não está autorizada a operar o registro.");
    expect((await getCobranca(errado.id)).cancelada).toBe(false);

    const { recibo } = await envioOwner({ functionName: "cancelarCobranca", args: [errado.id, "Tarifa errada"] });
    const evento = recibo.logs
      .map((log) => { try { return decodeEventLog({ abi: abiRegistroEnergia, data: log.data, topics: log.topics }); } catch { return null; } })
      .find((decodificado) => decodificado?.eventName === "CobrancaCancelada");
    expect(evento?.args).toMatchObject({
      idCobranca: errado.id, idMedidor, cliente, valorWei: 250n * TARIFA, indiceLeituraInicial: 0n, indiceLeituraFinal: 2n, motivo: "Tarifa errada"
    });
    const cancelada = await getCobranca(errado.id);
    expect(cancelada).toMatchObject({ ...errado, cancelada: true });

    // Pagar a cancelada direto no contrato, como o cliente faria pela carteira: rejeitado sem mover ETH.
    const pagamento = await clientePublico.simulateContract({
      address: chain.config.enderecoRegistro, abi: abiRegistroEnergia, functionName: "pagarCobranca", args: [errado.id], value: errado.valorWei, account: cliente
    }).catch((erro: unknown) => erro);
    expect(nomeErroContrato(pagamento)).toBe("CobrancaJaCancelada");

    // Cancelar de novo também é rejeitado.
    await expect(envioOwner({ functionName: "cancelarCobranca", args: [errado.id, "de novo"] })).rejects.toSatisfy(
      (erro) => classificarFalha(erro).mensagem === "A cobrança já está cancelada.");

    // O planejador volta a sugerir o mesmo intervalo e o contrato aceita a cobrança corrigida.
    await envioOwner({ functionName: "setTarifa", args: [TARIFA * 2n] });
    const retrato = await carregarRetratoRegistro(clientePublico, chain.config);
    const plano = planejarProximaCobranca(retrato.medidores[0], retrato.cobrancas, retrato.tarifaWeiPorWh);
    expect(plano).toMatchObject({ elegivel: true, indiceInicial: 0n, indiceFinal: 2n });
    await envioOwner({ functionName: "criarCobranca", args: [idMedidor, plano.indiceInicial, plano.indiceFinal, vencimento] });

    const depois = await carregarRetratoRegistro(clientePublico, chain.config);
    expect(depois.cobrancas).toHaveLength(2);
    const [antigo, corrigido] = depois.cobrancas;
    expect(antigo).toMatchObject({ id: errado.id, cancelada: true, tarifaWeiPorWh: TARIFA });
    expect(corrigido).toMatchObject({ cancelada: false, paga: false, indiceLeituraInicial: 0n, indiceLeituraFinal: 2n, valorWei: 250n * TARIFA * 2n });
    expect(corrigido.id).not.toBe(antigo.id);
    // A nova cobrança volta a reservar o intervalo.
    await expect(envioOwner({ functionName: "criarCobranca", args: [idMedidor, 0n, 2n, vencimento] })).rejects.toBeTruthy();
  });

  it("cobrança paga não pode ser cancelada", async () => {
    const antes = await carregarRetratoRegistro(clientePublico, chain.config);
    const aberto = antes.cobrancas.find((cobranca) => !cobranca.cancelada && !cobranca.paga)!;
    const clienteCarteira = createWalletClient({ account: cliente, chain: anvil, transport: custom(criarProvedorAnvil()) });
    const hash = await clienteCarteira.writeContract({ address: chain.config.enderecoRegistro, abi: abiRegistroEnergia, functionName: "pagarCobranca", args: [aberto.id], value: aberto.valorWei });
    await clientePublico.waitForTransactionReceipt({ hash });
    await expect(envioOwner({ functionName: "cancelarCobranca", args: [aberto.id, "tarde demais"] })).rejects.toSatisfy(
      (erro) => classificarFalha(erro).mensagem === "A cobrança já foi paga e não pode ser cancelada (não há estorno).");
    expect(await getCobranca(aberto.id)).toMatchObject({ paga: true, cancelada: false });
  });

  it("pela tela de cobranças: confirma com motivo e a cobrança aparece cancelada após a transação", async () => {
    await chain.registrarLeitura(idMedidor, await chain.blockTimestamp(), 1_400n, 4n);
    await envioOwner({ functionName: "criarCobranca", args: [idMedidor, 2n, 3n, vencimento] });
    let retrato = await carregarRetratoRegistro(clientePublico, chain.config);
    const alvo = retrato.cobrancas.at(-1)!;
    const usuario = userEvent.setup();
    const onCancelarCobranca = vi.fn(async (idCobranca: bigint, motivo: string) => {
      await acoes.enviar({ functionName: "cancelarCobranca", args: [idCobranca, motivo] }, () => undefined);
    });
    const visao = render(<Cobrancas acoes={acoes} cobrancas={retrato.cobrancas} disabled={false} medidores={retrato.medidores} onCancelarCobranca={(id, motivo) => void onCancelarCobranca(id, motivo)} onCriarCobranca={vi.fn()} onDefinirTarifa={vi.fn()} retrato={retrato} tarifaWeiPorWh={retrato.tarifaWeiPorWh} />);

    await usuario.click(screen.getByRole("button", { name: `Cancelar cobrança #${alvo.id}` }));
    await usuario.type(within(screen.getByRole("dialog")).getByLabelText(/Motivo/), "Leitura de teste");
    await usuario.click(screen.getByRole("button", { name: "Confirmar cancelamento" }));
    await waitFor(() => expect(onCancelarCobranca).toHaveBeenCalledWith(alvo.id, "Leitura de teste"));
    await onCancelarCobranca.mock.results[0].value;

    retrato = await carregarRetratoRegistro(clientePublico, chain.config);
    visao.rerender(<Cobrancas acoes={acoes} cobrancas={retrato.cobrancas} disabled={false} medidores={retrato.medidores} onCancelarCobranca={vi.fn()} onCriarCobranca={vi.fn()} onDefinirTarifa={vi.fn()} retrato={retrato} tarifaWeiPorWh={retrato.tarifaWeiPorWh} />);
    const linha = screen.getAllByRole("row").find((entrada) => within(entrada).queryAllByRole("cell")[0]?.textContent === `#${alvo.id}`)!;
    expect(within(linha).getByText("Cancelada")).toBeTruthy();
    expect(within(linha).queryByRole("button", { name: /Cancelar cobrança/ })).toBeNull();
  });
});
