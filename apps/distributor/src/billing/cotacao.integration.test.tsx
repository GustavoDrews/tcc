// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Cobranca } from "@tcc/types/src/index";
import { ProvedorCotacao, buscarCotacaoEthBrl, formatarEth } from "@tcc/ui";
import type { AcoesAdministrador } from "../App";
import { criarClientePublicoRegistro, abiRegistroEnergia } from "../blockchain/conexoes";
import { encontrarRecibo, carregarRetratoRegistro, lerEstadoMedidor, enviarEscritaRegistro } from "../blockchain/registro";
import { CobrancaEmLote } from "../components/CobrancaEmLote";
import { Cobrancas } from "../pages/Cobrancas";
import { criarProvedorAnvil, implantarRegistro, type RegistroImplantado } from "../test/anvil";
import { restaurarAbortControllerNode, iniciarServidorCotacao, type DadosCotacao } from "../test/servidorCotacao";

// Tarifa alta só neste cenário (10^14 wei/Wh) para o equivalente em R$ ser legível.
const TARIFA = 10n ** 14n;

await restaurarAbortControllerNode();

describe("Distribuidora: equivalente em R$ sobre cobranças reais no Anvil, com provedor de cotação controlado", () => {
  let chain: RegistroImplantado;
  let clientePublico: ReturnType<typeof criarClientePublicoRegistro>;
  let cotacao: DadosCotacao;
  let acoes: AcoesAdministrador;

  const lido = (functionName: string, args: readonly unknown[] = []) =>
    clientePublico.readContract({ address: chain.config.enderecoRegistro, abi: abiRegistroEnergia, functionName, args });
  const comCotacao = (node: ReactNode) => (
    <ProvedorCotacao buscarCotacao={() => buscarCotacaoEthBrl({ url: cotacao.url })} atualizacaoMs={300}>{node}</ProvedorCotacao>
  );

  beforeAll(async () => {
    chain = await implantarRegistro();
    clientePublico = criarClientePublicoRegistro(chain.config);
    await chain.escritaOwner("setTarifa", [TARIFA]);
    const cliente = chain.accounts[1];
    const cobrado = await chain.registrarMedidor("QUOTE-D1", { firmware: 1n, cliente });
    const pendente = await chain.registrarMedidor("QUOTE-D2", { firmware: 1n, cliente });
    const agora = await chain.blockTimestamp();
    await chain.registrarLeitura(cobrado, agora - 7_200n, 1_000n, 1n);
    await chain.registrarLeitura(cobrado, agora - 3_600n, 1_100n, 2n);
    await chain.registrarLeitura(pendente, agora - 7_200n, 5_000n, 1n);
    await chain.registrarLeitura(pendente, agora - 3_600n, 5_200n, 2n);
    await chain.escritaOwner("criarCobranca", [cobrado, 0n, 1n, agora + 86_400n]); // 100 Wh → 0,01 ETH
    cotacao = await iniciarServidorCotacao(12_000);
    acoes = {
      enviar: (acao, onFase) => enviarEscritaRegistro(clientePublico, chain.config, chain.owner, criarProvedorAnvil(), acao, onFase),
      encontrarRecibo: (hash) => encontrarRecibo(clientePublico, hash),
      lerEstadoMedidor: (idMedidor) => lerEstadoMedidor(clientePublico, chain.config, idMedidor),
      atualizar: () => carregarRetratoRegistro(clientePublico, chain.config),
      setOperacaoRodando: () => undefined
    };
  });

  afterEach(() => {
    cleanup();
    cotacao.estado.status = 200;
    cotacao.estado.preco = 12_000;
    cotacao.estado.atualizadoEm = Math.floor(Date.now() / 1000);
  });
  afterAll(async () => { await cotacao?.fechar(); });

  it("tabela de cobranças: valor original em ETH e conversão correta; nova cotação não altera valorWei nem a chain", async () => {
    const retrato = await carregarRetratoRegistro(clientePublico, chain.config);
    const [cobranca] = retrato.cobrancas;
    const antes = { block: await clientePublico.getBlockNumber(), cobranca: await lido("getCobranca", [cobranca.id]) as Cobranca };
    expect(antes.cobranca.valorWei).toBe(100n * TARIFA);
    render(comCotacao(
      <Cobrancas acoes={acoes} cobrancas={retrato.cobrancas} disabled={false} medidores={retrato.medidores} onCriarCobranca={vi.fn()} onCancelarCobranca={vi.fn()} onDefinirTarifa={vi.fn()} retrato={retrato} tarifaWeiPorWh={retrato.tarifaWeiPorWh} />
    ));
    const linha = screen.getByRole("row", { name: new RegExp(`#${cobranca.id}`) });
    expect(within(linha).getByText(formatarEth(antes.cobranca.valorWei))).toBeTruthy();
    expect(await within(linha).findByText(/≈ R\$ 120,00/)).toBeTruthy(); // 0,01 ETH × R$ 12.000

    cotacao.estado.preco = 13_000;
    cotacao.estado.atualizadoEm = Math.floor(Date.now() / 1000);
    await waitFor(() => expect(within(linha).getByText(/≈ R\$ 130,00/)).toBeTruthy(), { timeout: 3_000 });
    expect(within(linha).getByText(formatarEth(antes.cobranca.valorWei))).toBeTruthy();
    expect(await lido("getCobranca", [cobranca.id])).toEqual(antes.cobranca);
    expect(await clientePublico.getBlockNumber()).toBe(antes.block);
  });

  it("prévia do lote: total em ETH e equivalente em R$; com o provedor fora do ar o lote cria a cobrança real", async () => {
    const usuario = userEvent.setup();
    const retrato = await carregarRetratoRegistro(clientePublico, chain.config);
    const visao = render(comCotacao(<CobrancaEmLote acoes={acoes} disabled={false} onFechar={() => undefined} open retrato={retrato} />));
    await usuario.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    await usuario.click(screen.getByRole("button", { name: /Revisar 1/ }));
    const total = screen.getByText("Total estimado").closest("tr")!;
    expect(within(total).getByText("0.02 ETH")).toBeTruthy(); // 200 Wh × 10^14 wei/Wh
    expect(await within(total).findByText(/≈ R\$ 240,00/)).toBeTruthy();
    expect(screen.getByText(/cotação de referência disponível no momento desta visualização/)).toBeTruthy();
    visao.unmount();

    cotacao.estado.status = 503;
    render(comCotacao(<CobrancaEmLote acoes={acoes} disabled={false} onFechar={() => undefined} open retrato={retrato} />));
    await usuario.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    await usuario.click(screen.getByRole("button", { name: /Revisar 1/ }));
    expect(await screen.findByText(/Equivalente em reais indisponível/)).toBeTruthy();
    expect(within(screen.getByText("Total estimado").closest("tr")!).getByText("0.02 ETH")).toBeTruthy();

    const proximoIdCobranca = await lido("proximoIdCobranca") as bigint;
    await usuario.click(screen.getByRole("button", { name: "Confirmar e gerar 1 cobrança" }));
    await screen.findByText(`Criada #${proximoIdCobranca}`, undefined, { timeout: 15_000 });
    // O valor vem do contrato (consumo × tarifa), nunca da cotação.
    expect((await lido("getCobranca", [proximoIdCobranca]) as Cobranca).valorWei).toBe(200n * TARIFA);
  });
});
