// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Cobranca } from "@tcc/types/src/index";
import { ProvedorCotacao, buscarCotacaoEthBrl, formatarEth } from "@tcc/ui";
import type { Address } from "viem";
import { criarClientePublicoRegistro, abiRegistroEnergia } from "../blockchain/conexoes";
import { carregarContextoCliente, type ContextoCliente } from "../blockchain/registro";
import { ExtratoCobranca } from "../components/ExtratoCobranca";
import { Cobrancas } from "../pages/Cobrancas";
import { implantarRegistro, rpc, type RegistroImplantado } from "../test/anvil";
import { iniciarServidorCotacao, restaurarAbortControllerNode, type DadosCotacao } from "../test/servidorCotacao";
import { montarExtrato } from "./extrato";

// Tarifa alta só neste cenário (10^14 wei/Wh) para o equivalente em R$ ser legível: 270 Wh → 0,027 ETH.
const TARIFA = 10n ** 14n;

await restaurarAbortControllerNode();

describe("Equivalente em R$ sobre uma cobrança real no Anvil, com provedor de cotação controlado", () => {
  let chain: RegistroImplantado;
  let clientePublico: ReturnType<typeof criarClientePublicoRegistro>;
  let cliente: Address;
  let contexto: ContextoCliente;
  let cotacao: DadosCotacao;

  const lerCobranca = async (id: bigint) =>
    await clientePublico.readContract({ address: chain.config.enderecoRegistro, abi: abiRegistroEnergia, functionName: "getCobranca", args: [id] }) as Cobranca;
  const estadoChain = async () => ({
    bloco: await clientePublico.getBlockNumber(),
    nonce: await clientePublico.getTransactionCount({ address: cliente }),
    pendentes: Object.keys((await rpc<{ pending: Record<string, unknown> }>("txpool_content")).pending).length
  });
  const comCotacao = (conteudo: ReactNode) => (
    <ProvedorCotacao buscarCotacao={() => buscarCotacaoEthBrl({ url: cotacao.url })} atualizacaoMs={300}>{conteudo}</ProvedorCotacao>
  );

  beforeAll(async () => {
    chain = await implantarRegistro();
    clientePublico = criarClientePublicoRegistro(chain.config);
    cliente = chain.accounts[1];
    const idMedidor = await chain.registrarMedidor("QUOTE-1", { firmware: 1n, cliente });
    const agora = await chain.blockTimestamp();
    await chain.registrarLeitura(idMedidor, agora - 7_200n, 10_000n, 1n);
    await chain.registrarLeitura(idMedidor, agora - 3_600n, 10_270n, 2n);
    await chain.escritaOwner("setTarifa", [TARIFA]);
    await chain.escritaOwner("criarCobranca", [idMedidor, 0n, 1n, agora + 86_400n]);
    contexto = await carregarContextoCliente(clientePublico, chain.config, cliente);
    cotacao = await iniciarServidorCotacao(12_000);
  });

  afterEach(cleanup);
  afterAll(async () => {
    await cotacao?.fechar();
  });

  it("segunda via: ETH igual ao valorWei on-chain, R$ pela cotação da fixture; nova cotação muda só o R$", async () => {
    const [cobranca] = contexto.cobrancas;
    const onChain = await lerCobranca(cobranca.id);
    expect(onChain.valorWei).toBe(270n * TARIFA);
    const antes = await estadoChain();
    const imprimir = vi.fn();
    render(comCotacao(
      <ExtratoCobranca onFechar={() => undefined} imprimir={imprimir} extrato={montarExtrato(cobranca, contexto.medidores, { enderecoRegistro: chain.config.enderecoRegistro, chainId: 31337 }, await chain.blockTimestamp())} />
    ));

    const doc = screen.getByRole("article", { name: `Segunda via da cobrança ${cobranca.id}` });
    expect(within(doc).getByText("Total a pagar (ETH)")).toBeTruthy();
    expect(within(doc).getAllByText(formatarEth(onChain.valorWei)).length).toBeGreaterThan(0);
    expect(within(doc).getByText("Equivalente aproximado em reais (BRL)")).toBeTruthy();
    // 0,027 ETH × R$ 12.000,00 = R$ 324,00
    expect(await within(doc).findByText("≈ R$ 324,00")).toBeTruthy();
    expect(within(doc).getByText(/Cotação de referência: R\$ 12\.000,00 \/ ETH · fonte CoinGecko/)).toBeTruthy();

    cotacao.estado.preco = 13_000;
    cotacao.estado.atualizadoEm = Math.floor(Date.now() / 1000);
    expect(await within(doc).findByText("≈ R$ 351,00", undefined, { timeout: 3_000 })).toBeTruthy();
    expect(within(doc).getAllByText(formatarEth(onChain.valorWei)).length).toBeGreaterThan(0);
    expect(within(doc).getByText(new RegExp(`value=${onChain.valorWei}$`))).toBeTruthy();
    expect((await lerCobranca(cobranca.id)).valorWei).toBe(onChain.valorWei);

    await userEvent.setup().click(screen.getByRole("button", { name: "Imprimir / Salvar PDF" }));
    expect(imprimir).toHaveBeenCalledTimes(1);
    expect(await estadoChain()).toEqual(antes);
    expect(await lerCobranca(cobranca.id)).toEqual(onChain);

    // A consulta leva só o par ETH/BRL: nada da carteira ou da cobrança.
    expect(cotacao.requisicoes.length).toBeGreaterThan(0);
    for (const url of cotacao.requisicoes) {
      expect(new URL(url, "http://fixture").searchParams.toString()).toBe("ids=ethereum&vs_currencies=brl&include_last_updated_at=true&precision=full");
      expect(url.toLowerCase()).not.toContain(cliente.slice(2).toLowerCase());
    }
  });

  it("provedor fora do ar (503): cobrança continua consultável com o valor em ETH", async () => {
    cotacao.estado.status = 503;
    const recente = await carregarContextoCliente(clientePublico, chain.config, cliente);
    const [cobranca] = recente.cobrancas;
    render(comCotacao(<Cobrancas cobrancas={recente.cobrancas} chainId={31337} onPagar={() => undefined} onExtrato={() => undefined} pagando={false} carteira={{ endereco: cliente, chainId: 31337 }} />));
    const linha = screen.getAllByRole("row")[1];
    expect(within(linha).getByText(formatarEth(cobranca.valorWei))).toBeTruthy();
    expect(await within(linha).findByText("Equivalente em R$ indisponível")).toBeTruthy();
    expect(within(linha).getByRole("button", { name: "Segunda via" })).toBeTruthy();
    expect((within(linha).getByRole("button", { name: "Pagar" }) as HTMLButtonElement).disabled).toBe(false);

    cotacao.estado.status = 200;
    cotacao.estado.preco = 12_000;
    cotacao.estado.atualizadoEm = Math.floor(Date.now() / 1000);
    await waitFor(() => expect(within(linha).getByText(/≈ R\$ 324,00/)).toBeTruthy(), { timeout: 3_000 });
  });
});
