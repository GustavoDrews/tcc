// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import { ProvedorCotacao, ErroCotacao, type CotacaoEthBrl } from "@tcc/ui";
import type { AcoesAdministrador } from "../App";
import type { RetratoRegistro, EscritaRegistro, FaseEscrita, ResultadoEscrita } from "../blockchain/registro";
import { Cobrancas } from "../pages/Cobrancas";
import { Painel } from "../pages/Painel";
import { Medidores } from "../pages/Medidores";
import { CLIENTE, HASH, cobranca, logCobrancaCriada, logMedidorRegistrado, visaoMedidor, leitura, recibo, recusaUsuario } from "../test/dadosTeste";
import { CobrancaEmLote, lerVencimento } from "./CobrancaEmLote";
import { AssistenteMedidor } from "./AssistenteMedidor";

afterEach(cleanup);

function retratoCom(alteracoes: Partial<RetratoRegistro> = {}): RetratoRegistro {
  return {
    owner: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    tarifaWeiPorWh: 100n,
    medidores: [],
    cobrancas: [],
    timestampChain: 1_700_000_000n,
    ...alteracoes
  };
}

function acoesCom(implementacaoEnvio?: (acao: EscritaRegistro) => Promise<ResultadoEscrita> | ResultadoEscrita) {
  const chamadas: EscritaRegistro[] = [];
  const enviar = vi.fn(async (acao: EscritaRegistro, onFase: (fase: FaseEscrita) => void) => {
    chamadas.push(acao);
    onFase({ fase: "aguardando-carteira" });
    if (implementacaoEnvio) return implementacaoEnvio(acao);
    const logs = acao.functionName === "registrarMedidor" ? [logMedidorRegistrado(4n)] : [];
    return { hash: HASH(chamadas.length), recibo: recibo(logs) };
  });
  const chain = { cliente: null as Address | null };
  const acoes: AcoesAdministrador = {
    enviar,
    encontrarRecibo: vi.fn(async () => null),
    lerEstadoMedidor: vi.fn(async () => ({ ...chain })),
    atualizar: vi.fn(async () => null),
    setOperacaoRodando: vi.fn()
  };
  return { acoes, chamadas, enviar, chain };
}

async function preencherIdentificacao(usuario: ReturnType<typeof userEvent.setup>) {
  await usuario.type(screen.getByLabelText(/ID do dispositivo/), "DEV-NEW");
  await usuario.type(screen.getByLabelText(/Identidade do dispositivo/), "identity-new");
  await usuario.type(screen.getByLabelText(/Versão do firmware/), "1.5.0");
  await usuario.click(screen.getByRole("button", { name: "Continuar" }));
}

describe("AssistenteMedidor", () => {
  it("mostra erros junto aos campos obrigatórios e não avança", async () => {
    const usuario = userEvent.setup();
    render(<AssistenteMedidor acoes={acoesCom().acoes} disabled={false} onFechar={() => undefined} open retrato={retratoCom()} />);
    await usuario.click(screen.getByRole("button", { name: "Continuar" }));
    expect(screen.getByLabelText(/ID do dispositivo/).getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Informe o ID do dispositivo.")).toBeTruthy();
    expect(screen.getByText("Informe a identidade do dispositivo.")).toBeTruthy();
    expect(screen.getByText("Informe a versão do firmware gravado no dispositivo.")).toBeTruthy();
    expect(screen.getByRole("listitem", { current: "step" }).textContent).toContain("Identificação");
  });

  it("a versão do firmware é só informativa: exige o formato x.y.z, sem catálogo nem seleção", async () => {
    const usuario = userEvent.setup();
    render(<AssistenteMedidor acoes={acoesCom().acoes} disabled={false} onFechar={() => undefined} open retrato={retratoCom()} />);
    await usuario.type(screen.getByLabelText(/ID do dispositivo/), "DEV-NEW");
    await usuario.type(screen.getByLabelText(/Identidade do dispositivo/), "identity-new");
    await usuario.type(screen.getByLabelText(/Versão do firmware/), "1.5");
    await usuario.click(screen.getByRole("button", { name: "Continuar" }));
    expect(screen.getByText(/Use o formato 1\.2\.3/)).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("dicas dos campos explicam de onde vem cada valor, e Esc fecha só a dica", async () => {
    const usuario = userEvent.setup();
    const onFechar = vi.fn();
    render(<AssistenteMedidor acoes={acoesCom().acoes} disabled={false} onFechar={onFechar} open retrato={retratoCom()} />);
    await usuario.click(screen.getByRole("button", { name: "Mais sobre: ID do dispositivo" }));
    expect(screen.getByRole("tooltip").textContent).toMatch(/gravado no firmware.*monitor serial/);
    await usuario.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(onFechar).not.toHaveBeenCalled();
    // A regra de formato continua visível, sem depender da dica.
    expect(screen.getByText(/até 32 caracteres/)).toBeTruthy();
  });

  it("revisa e executa registro + cliente; clique duplo envia uma única vez", async () => {
    const usuario = userEvent.setup();
    const { acoes, chamadas } = acoesCom();
    render(<AssistenteMedidor acoes={acoes} disabled={false} onFechar={() => undefined} open retrato={retratoCom()} />);
    await preencherIdentificacao(usuario);
    await usuario.type(screen.getByLabelText(/Carteira do cliente/), CLIENTE);
    await usuario.click(screen.getByRole("button", { name: "Continuar" }));

    expect(screen.getByText("Operações que o portal vai registrar")).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(expect.arrayContaining([
      "Registrar medidor", "Associar cliente"
    ]));
    expect(screen.getByText("1.5.0 (informativa)")).toBeTruthy();
    const confirmar = screen.getByRole("button", { name: "Confirmar e enviar" });
    await usuario.dblClick(confirmar);

    await screen.findByText("Medidor #4 registrado");
    expect(chamadas.map((chamada) => chamada.functionName)).toEqual(["registrarMedidor", "setClienteMedidor"]);
    // Cada etapa confirmada mostra o hash com botão de copiar (só leitura: nenhuma escrita extra).
    await usuario.click(screen.getAllByRole("button", { name: "Copiar código" })[0]);
    expect(await navigator.clipboard.readText()).toMatch(/^0x[0-9a-f]{64}$/);
    expect(chamadas).toHaveLength(2);
    expect(chamadas[0].args[2]).toBe(10_500n);
    // O texto deixa claro que só fica operacional após a ativação.
    expect(screen.getByText(/passa a operacional depois que o dispositivo for ativado/)).toBeTruthy();
    expect(acoes.setOperacaoRodando).toHaveBeenCalledWith(true);
    expect(acoes.setOperacaoRodando).toHaveBeenLastCalledWith(false);
  });

  it("falha na associação do cliente: medidor registrado, dados preservados e retomada sem novo registro", async () => {
    const usuario = userEvent.setup();
    let recusarCliente = true;
    const { acoes, chamadas } = acoesCom((acao) => {
      if (acao.functionName === "setClienteMedidor" && recusarCliente) {
        recusarCliente = false;
        throw recusaUsuario();
      }
      return { hash: HASH(9), recibo: recibo(acao.functionName === "registrarMedidor" ? [logMedidorRegistrado(4n)] : []) };
    });
    render(<AssistenteMedidor acoes={acoes} disabled={false} onFechar={() => undefined} open retrato={retratoCom()} />);
    await preencherIdentificacao(usuario);
    await usuario.type(screen.getByLabelText(/Carteira do cliente/), CLIENTE);
    await usuario.click(screen.getByRole("button", { name: "Continuar" }));
    await usuario.click(screen.getByRole("button", { name: "Confirmar e enviar" }));

    await screen.findByText("Medidor #4 registrado, sem cliente associado");
    expect(screen.getByText("Operação recusada na carteira.")).toBeTruthy();
    await usuario.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await screen.findByText("Medidor #4 registrado");
    expect(chamadas.map((chamada) => chamada.functionName)).toEqual(["registrarMedidor", "setClienteMedidor", "setClienteMedidor"]);
  });
});

describe("AssistenteMedidor: navegação entre etapas", () => {
  it("Voltar preserva os dados já preenchidos em cada etapa", async () => {
    const usuario = userEvent.setup();
    render(<AssistenteMedidor acoes={acoesCom().acoes} disabled={false} onFechar={() => undefined} open retrato={retratoCom()} />);
    await preencherIdentificacao(usuario);
    await usuario.type(screen.getByLabelText(/Carteira do cliente/), CLIENTE);
    await usuario.click(screen.getByRole("button", { name: "Voltar" }));
    expect((screen.getByLabelText(/ID do dispositivo/) as HTMLInputElement).value).toBe("DEV-NEW");
    expect((screen.getByLabelText(/Identidade do dispositivo/) as HTMLInputElement).value).toBe("identity-new");
    expect((screen.getByLabelText(/Versão do firmware/) as HTMLInputElement).value).toBe("1.5.0");
    await usuario.click(screen.getByRole("button", { name: "Continuar" }));
    expect((screen.getByLabelText(/Carteira do cliente/) as HTMLInputElement).value).toBe(CLIENTE);
    // Etapas anteriores aparecem como concluídas por texto, não só por cor.
    expect(screen.getByRole("list", { name: "Etapas" }).textContent).toContain("Identificação (concluída)");
  });

  it("Editar na revisão volta à etapa com os dados e não envia nada", async () => {
    const usuario = userEvent.setup();
    const { acoes, chamadas } = acoesCom();
    render(<AssistenteMedidor acoes={acoes} disabled={false} onFechar={() => undefined} open retrato={retratoCom()} />);
    await preencherIdentificacao(usuario);
    await usuario.click(screen.getByRole("button", { name: "Continuar" }));
    await usuario.click(screen.getByRole("button", { name: "Editar identificação" }));
    expect((screen.getByLabelText(/ID do dispositivo/) as HTMLInputElement).value).toBe("DEV-NEW");
    expect(chamadas).toHaveLength(0);
  });
});

describe("status operacional nas telas", () => {
  it("medidor operacional, aguardando ativação e inativo; a versão do firmware não muda o status", () => {
    const medidores = [
      visaoMedidor({ id: 1n }),
      visaoMedidor({ id: 2n, versaoFirmware: 0n, cliente: null }),
      visaoMedidor({ id: 3n, provisionado: false }),
      visaoMedidor({ id: 4n, ativo: false })
    ];
    render(
      <Medidores
        acoes={acoesCom().acoes}
        disabled={false}
        carregando={false}
        medidores={medidores}
        onAssociar={() => undefined}
        onTrocaCliente={() => undefined}
        onDefinirVersaoFirmware={() => undefined}
        onRegularizarViolacao={() => undefined}
        onDefinirAtivo={() => undefined}
        retrato={retratoCom({ medidores })}
      />
    );
    const linhas = screen.getAllByRole("row").slice(1);
    expect(within(linhas[0]).getByText("Operacional")).toBeTruthy();
    expect(within(linhas[1]).getByText("Operacional")).toBeTruthy();
    expect(within(linhas[2]).getByText("Aguardando ativação")).toBeTruthy();
    expect(within(linhas[3]).getByText("Inativo")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Concluir configuração" })).toBeNull();
  });

  it("corrige a versão do firmware informada: valida o formato e chama a escrita só quando muda", async () => {
    const usuario = userEvent.setup();
    const onDefinirVersaoFirmware = vi.fn();
    const medidores = [visaoMedidor({ id: 1n, versaoFirmware: 10_400n })];
    render(
      <Medidores
        acoes={acoesCom().acoes}
        disabled={false}
        carregando={false}
        medidores={medidores}
        onAssociar={() => undefined}
        onTrocaCliente={() => undefined}
        onDefinirVersaoFirmware={onDefinirVersaoFirmware}
        onRegularizarViolacao={() => undefined}
        onDefinirAtivo={() => undefined}
        retrato={retratoCom({ medidores })}
      />
    );
    await usuario.click(screen.getByRole("button", { name: "Detalhes" }));
    // O filtro da tabela também se chama "Versão do firmware": o campo de correção fica no diálogo.
    const campo = within(screen.getByRole("dialog")).getByLabelText(/Versão do firmware/) as HTMLInputElement;
    expect(campo.value).toBe("1.4.0");
    const enviar = screen.getByRole("button", { name: "Corrigir versão" }) as HTMLButtonElement;
    expect(enviar.disabled).toBe(true); // igual à versão atual
    await usuario.clear(campo);
    await usuario.type(campo, "1.5");
    await usuario.click(enviar);
    expect(screen.getByText(/Use o formato 1\.2\.3/)).toBeTruthy();
    expect(onDefinirVersaoFirmware).not.toHaveBeenCalled();
    await usuario.clear(campo);
    await usuario.type(campo, "1.5.0");
    await usuario.click(screen.getByRole("button", { name: "Corrigir versão" }));
    expect(onDefinirVersaoFirmware).toHaveBeenCalledWith(1n, 10_500n);
  });

  it("troca de cliente em aviso: mostra a nova carteira e só permite aplicar após o prazo", async () => {
    const usuario = userEvent.setup();
    const NOVO = "0x00000000000000000000000000000000000000Ab";
    const medidores = [visaoMedidor({ id: 1n, trocaCliente: { cliente: NOVO, propostaEm: 100n, efetivaEm: 1_000n } })];
    const mudancas: Array<[bigint, string]> = [];
    const renderizarEm = (timestampChain: bigint) => render(
      <Medidores
        acoes={acoesCom().acoes}
        disabled={false}
        carregando={false}
        medidores={medidores}
        onAssociar={() => undefined}
        onTrocaCliente={(idMedidor, acao) => mudancas.push([idMedidor, acao])}
        onDefinirVersaoFirmware={() => undefined}
        onRegularizarViolacao={() => undefined}
        onDefinirAtivo={() => undefined}
        retrato={retratoCom({ medidores, timestampChain })}
      />
    );
    const { unmount } = renderizarEm(999n);
    await usuario.click(screen.getByRole("button", { name: "Detalhes" }));
    expect(screen.getByText("Troca de cliente em aviso")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Aplicar troca" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Propor troca" })).toBeTruthy();
    await usuario.click(screen.getByRole("button", { name: "Cancelar troca" }));
    unmount();

    renderizarEm(1_000n);
    await usuario.click(screen.getByRole("button", { name: "Detalhes" }));
    await usuario.click(screen.getByRole("button", { name: "Aplicar troca" }));
    expect(mudancas).toEqual([[1n, "cancelar"], [1n, "aplicar"]]);
  });

  it("regularização de violação: exige motivo e confirmação antes de chamar regularizarViolacao", async () => {
    const usuario = userEvent.setup();
    const onRegularizarViolacao = vi.fn();
    const medidores = [visaoMedidor({ id: 1n, violacao: true }), visaoMedidor({ id: 2n })];
    render(
      <Medidores
        acoes={acoesCom().acoes}
        disabled={false}
        carregando={false}
        medidores={medidores}
        onAssociar={() => undefined}
        onTrocaCliente={() => undefined}
        onDefinirVersaoFirmware={() => undefined}
        onRegularizarViolacao={onRegularizarViolacao}
        onDefinirAtivo={() => undefined}
        retrato={retratoCom({ medidores })}
      />
    );
    await usuario.click(screen.getAllByRole("button", { name: "Detalhes" })[0]);
    const regularizar = screen.getByRole("button", { name: "Regularizar após vistoria" }) as HTMLButtonElement;
    expect(regularizar.disabled).toBe(true);
    await usuario.type(screen.getByLabelText(/Motivo da regularização/), "  OS 123: lacre conferido ");
    await usuario.click(regularizar);
    expect(onRegularizarViolacao).not.toHaveBeenCalled();
    await usuario.click(within(screen.getByRole("group", { name: "Confirmar regularização" })).getByRole("button", { name: "Confirmar regularização" }));
    expect(onRegularizarViolacao).toHaveBeenCalledWith(1n, "OS 123: lacre conferido");

    // Medidor sem violação não oferece a ação.
    await usuario.click(screen.getByRole("button", { name: /Fechar/ }));
    await usuario.click(screen.getAllByRole("button", { name: "Detalhes" })[1]);
    expect(screen.queryByRole("button", { name: "Regularizar após vistoria" })).toBeNull();
  });

  it("dashboard conta apenas medidores realmente operacionais", () => {
    const medidores = [visaoMedidor({ id: 1n }), visaoMedidor({ id: 2n, provisionado: false }), visaoMedidor({ id: 3n, ativo: false })];
    render(<Painel cobrancas={[]} carregando={false} medidores={medidores} onNavegar={() => undefined} retrato={retratoCom({ medidores })} />);
    expect(screen.getByText("1 de 3")).toBeTruthy();
    expect(screen.getByText(/O dispositivo ainda não foi ativado/)).toBeTruthy();
    expect(screen.getByText(/Medidores inativos não aceitam novas leituras/)).toBeTruthy();
  });
});

describe("CobrancaEmLote", () => {
  const medidores = [
    visaoMedidor({ id: 1n, energias: [100n, 200n] }),
    visaoMedidor({ id: 2n, energias: [100n, 300n] }),
    visaoMedidor({ id: 3n, energias: [100n, 150n], cliente: null }),
    visaoMedidor({ id: 4n, energias: [100n, 180n] })
  ];
  const retrato = retratoCom({ medidores, cobrancas: [cobranca(1n, 4n, 0n, 1n)] });

  it("valida vencimento futuro", () => {
    expect(lerVencimento("", 0).erro).toContain("Informe");
    expect(lerVencimento("2020-01-01T00:00", Date.now()).erro).toContain("data futura");
    expect(lerVencimento("2999-01-01T00:00", Date.now()).vencimento).toBeTypeOf("bigint");
  });

  it("seleciona elegíveis, revisa, processa com resultado individual e repete só o recuperável", async () => {
    const usuario = userEvent.setup();
    let recusarMedidor2 = true;
    const { acoes, chamadas } = acoesCom((acao) => {
      const idMedidor = acao.args[0] as bigint;
      if (idMedidor === 2n && recusarMedidor2) {
        recusarMedidor2 = false;
        throw recusaUsuario();
      }
      return { hash: HASH(Number(idMedidor)), recibo: recibo([logCobrancaCriada(10n + idMedidor, idMedidor)]) };
    });
    acoes.atualizar = vi.fn(async () => retrato);
    render(<CobrancaEmLote acoes={acoes} disabled={false} onFechar={() => undefined} open retrato={retrato} />);

    expect(screen.getByText("0 selecionados de 2 elegíveis")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Selecionar medidor 3" }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Selecionar medidor 4" }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Sem cliente associado")).toBeTruthy();

    await usuario.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    expect(screen.getByText("2 selecionados de 2 elegíveis")).toBeTruthy();
    await usuario.click(screen.getByRole("checkbox", { name: "Selecionar medidor 1" }));
    expect(screen.getByText("1 selecionado de 2 elegíveis")).toBeTruthy();
    await usuario.click(screen.getByRole("checkbox", { name: "Selecionar medidor 1" }));

    await usuario.click(screen.getByRole("button", { name: /Revisar 2/ }));
    expect(screen.getByText("Total estimado")).toBeTruthy();
    await usuario.click(screen.getByRole("button", { name: "Confirmar e gerar 2 cobranças" }));

    await screen.findByText("Criada #11");
    await screen.findByText("Falha recuperável");
    expect(chamadas.map((chamada) => chamada.args[0])).toEqual([1n, 2n]);

    await usuario.click(screen.getByRole("button", { name: "Repetir 1 falha recuperável" }));
    await screen.findByText("Criada #12");
    expect(chamadas.map((chamada) => chamada.args[0])).toEqual([1n, 2n, 2n]);
    await waitFor(() => expect(screen.queryByRole("button", { name: /Repetir/ })).toBeNull());
  });
});

describe("CobrancaEmLote e Dashboard com equivalente em R$", () => {
  const agoraS = () => BigInt(Math.floor(Date.now() / 1000));
  const cotacao: CotacaoEthBrl = { precoBrlE8: 12_000n * 10n ** 8n, fonteAtualizadaEm: agoraS(), buscadoEm: agoraS(), fonte: "CoinGecko" };
  // 10^14 wei/Wh: medidor 1 = 100 Wh (0,01 ETH), medidor 2 = 200 Wh (0,02 ETH).
  const retrato = retratoCom({
    tarifaWeiPorWh: 10n ** 14n,
    medidores: [visaoMedidor({ id: 1n, energias: [100n, 200n] }), visaoMedidor({ id: 2n, energias: [100n, 300n] })]
  });

  async function revisarTudo(buscarCotacao: () => Promise<CotacaoEthBrl>) {
    const usuario = userEvent.setup();
    const { acoes, chamadas } = acoesCom((acao) => ({ hash: HASH(1), recibo: recibo([logCobrancaCriada(1n, acao.args[0] as bigint)]) }));
    render(<ProvedorCotacao buscarCotacao={buscarCotacao}><CobrancaEmLote acoes={acoes} disabled={false} onFechar={() => undefined} open retrato={retrato} /></ProvedorCotacao>);
    await waitFor(() => expect(buscarCotacao).toHaveBeenCalled());
    // Tabela de seleção sem conversão por linha; só a tarifa vigente aparece em R$/kWh no cabeçalho.
    expect(within(screen.getByRole("table")).queryByText(/≈ R\$/)).toBeNull();
    await usuario.click(screen.getByRole("checkbox", { name: "Selecionar todos os itens elegíveis filtrados" }));
    await usuario.click(screen.getByRole("button", { name: /Revisar 2/ }));
    return { usuario, chamadas };
  }

  it("prévia mostra o total em ETH e o equivalente em R$ com a cotação de referência", async () => {
    const { usuario, chamadas } = await revisarTudo(vi.fn(async () => cotacao));
    // 10^14 wei/Wh × 1000 = 0,1 ETH/kWh × R$ 12.000
    expect(screen.getByText(/Tarifa vigente: 100000000000000 wei\/Wh/).textContent).toContain("≈ R$ 1.200,00/kWh");
    const total = screen.getByText("Total estimado").closest("tr")!;
    expect(within(total).getByText("0.03 ETH")).toBeTruthy();
    expect(within(total).getByText(/≈ R\$ 360,00/)).toBeTruthy();
    const bloco = screen.getByRole("region", { name: "Equivalente aproximado do lote em reais" });
    expect(within(bloco).getByText(/cotação de referência disponível no momento desta visualização/)).toBeTruthy();
    expect(within(bloco).getByText(/Cotação de referência: R\$ 12\.000,00 \/ ETH/)).toBeTruthy();
    await usuario.click(screen.getByRole("button", { name: "Confirmar e gerar 2 cobranças" }));
    await waitFor(() => expect(chamadas).toHaveLength(2));
    // criarCobranca não recebe valor: o contrato calcula valorWei; a cotação não entra na transação.
    expect(chamadas.every((chamada) => chamada.functionName === "criarCobranca" && chamada.args.length === 4)).toBe(true);
  });

  it("cotação indisponível não bloqueia a geração do lote", async () => {
    const { usuario, chamadas } = await revisarTudo(vi.fn(async () => { throw new ErroCotacao("http", "503"); }));
    expect(within(screen.getByText("Total estimado").closest("tr")!).getByText("0.03 ETH")).toBeTruthy();
    expect(screen.getByText(/Equivalente em reais indisponível/)).toBeTruthy();
    await usuario.click(screen.getByRole("button", { name: "Confirmar e gerar 2 cobranças" }));
    await waitFor(() => expect(chamadas).toHaveLength(2));
  });

  it("dashboard mostra R$ nos totais em aberto e recebido", async () => {
    const cobrancas = [{ ...cobranca(1n, 1n, 0n, 1n), valorWei: 10n ** 16n }, { ...cobranca(2n, 2n, 0n, 1n, true), valorWei: 2n * 10n ** 16n }];
    render(<ProvedorCotacao buscarCotacao={async () => cotacao}><Painel cobrancas={cobrancas} carregando={false} medidores={[]} retrato={retrato} onNavegar={() => undefined} /></ProvedorCotacao>);
    expect(await screen.findByText(/≈ R\$ 120,00/)).toBeTruthy();
    expect(screen.getByText(/≈ R\$ 240,00/)).toBeTruthy();
    expect(screen.getByText("0.01 ETH")).toBeTruthy();
  });
});

describe("Dashboard com cobrança cancelada", () => {
  it("cancelada não entra em aberto, vencidas nem recebido", () => {
    const cobrancas = [
      { ...cobranca(1n, 1n, 0n, 1n), valorWei: 7n },
      { ...cobranca(2n, 2n, 0n, 1n, true), valorWei: 5n },
      { ...cobranca(3n, 1n, 0n, 1n, false, true), valorWei: 1_000n, vencimento: 1n }
    ];
    render(<Painel cobrancas={cobrancas} carregando={false} medidores={[]} retrato={retratoCom()} onNavegar={() => undefined} />);
    const metrica = (rotulo: string) => screen.getByText(rotulo).closest(".ui-metrica")!.textContent ?? "";
    expect(metrica("Cobranças em aberto")).toMatch(/^Cobranças em aberto1/);
    expect(metrica("Cobranças em aberto")).not.toContain("vencida");
    expect(metrica("Recebido")).toContain("1 cobrança paga");
  });
});

describe("Assistente de tarifa em R$/kWh", () => {
  const agoraS = () => BigInt(Math.floor(Date.now() / 1000));
  const cotacaoAntiga = (idadeS: bigint): CotacaoEthBrl => ({ precoBrlE8: 12_000n * 10n ** 8n, fonteAtualizadaEm: agoraS() - idadeS, buscadoEm: agoraS(), fonte: "CoinGecko" });
  function renderizarCobrancas(cotacao: CotacaoEthBrl, onDefinirTarifa = vi.fn()) {
    const { acoes } = acoesCom();
    render(
      <ProvedorCotacao buscarCotacao={async () => cotacao}>
        <Cobrancas acoes={acoes} cobrancas={[]} disabled={false} medidores={[]} onCriarCobranca={vi.fn()} onCancelarCobranca={vi.fn()} onDefinirTarifa={onDefinirTarifa} retrato={retratoCom()} tarifaWeiPorWh={100n} />
      </ProvedorCotacao>
    );
    return onDefinirTarifa;
  }

  it("converte 0,98 R$/kWh pela cotação, preenche wei/Wh e só grava após confirmar", async () => {
    const usuario = userEvent.setup();
    const onDefinirTarifa = renderizarCobrancas(cotacaoAntiga(30n));
    await usuario.click(screen.getByRole("button", { name: "Alterar tarifa" }));
    const converter = await screen.findByRole("button", { name: "Converter para wei/Wh" });
    await waitFor(() => expect((converter as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByLabelText(/Referência em R\$\/kWh/) as HTMLInputElement).value).toBe("0,98");
    await usuario.click(converter);
    expect((screen.getByLabelText(/Wei por Wh/) as HTMLInputElement).value).toBe("81666666667");
    expect(onDefinirTarifa).not.toHaveBeenCalled();
    await usuario.click(screen.getByRole("button", { name: "Salvar tarifa" }));
    expect(screen.getByText(/≈ R\$ 0,98\/kWh/)).toBeTruthy();
    await usuario.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(onDefinirTarifa).toHaveBeenCalledTimes(1);
    expect(onDefinirTarifa).toHaveBeenCalledWith(81_666_666_667n);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("abrir, cancelar a confirmação e fechar o diálogo de tarifa não grava nada", async () => {
    const usuario = userEvent.setup();
    const onDefinirTarifa = renderizarCobrancas(cotacaoAntiga(30n));
    await usuario.click(screen.getByRole("button", { name: "Alterar tarifa" }));
    const campo = screen.getByLabelText(/Wei por Wh/);
    await usuario.clear(campo);
    await usuario.type(campo, "250");
    await usuario.click(screen.getByRole("button", { name: "Salvar tarifa" }));
    await usuario.click(screen.getByRole("button", { name: "Cancelar" }));
    await usuario.click(screen.getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onDefinirTarifa).not.toHaveBeenCalled();
  });

  it("cotação desatualizada não gera sugestão de tarifa", async () => {
    const usuario = userEvent.setup();
    renderizarCobrancas(cotacaoAntiga(20n * 60n));
    await usuario.click(screen.getByRole("button", { name: "Alterar tarifa" }));
    expect(await screen.findByText("Conversão indisponível sem cotação ETH/BRL atualizada.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Converter para wei/Wh" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Mês de referência na geração de cobranças", () => {
  const sp = (iso: string) => BigInt(Math.floor(Date.parse(`${iso}-03:00`) / 1000));
  // Medidor 1: leituras em ago, set e out/2026; medidor 2: só ago e set.
  const mensal = (id: bigint, energias: bigint[], datas: string[]) =>
    ({ ...visaoMedidor({ id }), leituras: energias.map((energia, indice) => leitura(indice, energia, sp(datas[indice]))) });
  const medidores = [
    mensal(1n, [1_000_000n, 1_150_000n, 1_330_000n], ["2026-08-20T10:00:00", "2026-09-19T10:00:00", "2026-10-18T10:00:00"]),
    mensal(2n, [5_000_000n, 5_200_000n], ["2026-08-20T10:00:00", "2026-09-19T10:00:00"])
  ];
  const cobrado = { ...cobranca(1n, 1n, 0n, 1n), inicioPeriodo: medidores[0].leituras[0].timestamp, fimPeriodo: medidores[0].leituras[1].timestamp };
  const retrato = retratoCom({ medidores, cobrancas: [cobrado], tarifaWeiPorWh: 81_000_000_000n });

  it("lote sugere o mês mais recente com período elegível e recalcula ao trocar o mês", async () => {
    const usuario = userEvent.setup();
    const { acoes } = acoesCom();
    render(<CobrancaEmLote acoes={acoes} disabled={false} onFechar={() => undefined} open retrato={retrato} />);
    const selecaoMes = screen.getByLabelText(/Mês de referência/) as HTMLSelectElement;
    expect([...selecaoMes.options].map((opcao) => opcao.textContent)).toEqual(["10/2026", "09/2026", "08/2026"]);
    expect(selecaoMes.value).toBe("2026-10");
    const tabela = screen.getByRole("table");
    expect(within(tabela).getByText("10/2026")).toBeTruthy();
    expect(within(tabela).getByText("Sem leitura no mês")).toBeTruthy(); // medidor 2 não tem leitura em outubro
    expect(screen.getByText("0 selecionados de 1 elegível")).toBeTruthy();

    await usuario.selectOptions(selecaoMes, "2026-09");
    expect(within(screen.getByRole("table")).getByText("09/2026")).toBeTruthy();
    expect(within(screen.getByRole("table")).getByText("Sem leitura nova")).toBeTruthy(); // medidor 1 já faturado até setembro
    expect(screen.getByText("0 selecionados de 1 elegível")).toBeTruthy();
    expect(selecaoMes.value).toBe("2026-09");
  });

  it("cobrança individual: escolhe medidor e mês e envia o período resolvido", async () => {
    const usuario = userEvent.setup();
    const onCriarCobranca = vi.fn();
    const { acoes } = acoesCom();
    render(<Cobrancas acoes={acoes} cobrancas={retrato.cobrancas} disabled={false} medidores={medidores} onCriarCobranca={onCriarCobranca} onCancelarCobranca={vi.fn()} onDefinirTarifa={vi.fn()} retrato={retrato} tarifaWeiPorWh={retrato.tarifaWeiPorWh} />);
    expect(within(screen.getByRole("row", { name: /#1/ })).getByText("09/2026")).toBeTruthy();
    await usuario.click(screen.getByRole("button", { name: "Cobrança individual" }));
    await usuario.selectOptions(within(screen.getByRole("dialog")).getByLabelText(/^Medidor/), "1");
    expect((screen.getByLabelText(/Mês de referência/) as HTMLSelectElement).value).toBe("2026-10");
    const resumo = screen.getByRole("region", { name: "Resumo da cobrança" });
    expect(within(resumo).getByText("Ref. 10/2026")).toBeTruthy();
    expect(within(resumo).getByText("1.150.000 Wh")).toBeTruthy();
    expect(within(resumo).getByText("1.330.000 Wh")).toBeTruthy();
    expect(within(resumo).getByText("29")).toBeTruthy(); // 19/09 → 18/10
    expect(within(resumo).getByText("180,000 kWh")).toBeTruthy();
    await usuario.click(screen.getByRole("button", { name: "Gerar cobrança" }));
    expect(onCriarCobranca).toHaveBeenCalledWith(1n, 1n, 2n, expect.any(BigInt));

    await usuario.click(screen.getByRole("button", { name: "Cobrança individual" }));
    await usuario.selectOptions(within(screen.getByRole("dialog")).getByLabelText(/^Medidor/), "1");
    await usuario.selectOptions(screen.getByLabelText(/Mês de referência/), "2026-09");
    expect(screen.getByRole("alert").textContent).toBe("Sem leitura nova");
    expect((screen.getByRole("button", { name: "Gerar cobrança" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("violação: aviso na cobrança individual e badge só na cobrança cujo período termina em leitura com violação", async () => {
    const usuario = userEvent.setup();
    const { acoes } = acoesCom();
    // Violação registrada na leitura de outubro do medidor 1: a cobrança já emitida (até setembro) segue limpa.
    const comViolacao = [{ ...medidores[0], leituras: medidores[0].leituras.map((r, indice) => (indice === 2 ? { ...r, violacaoDetectada: true } : r)) }, medidores[1]];
    const outubro = { ...cobranca(2n, 1n, 1n, 2n), inicioPeriodo: comViolacao[0].leituras[1].timestamp, fimPeriodo: comViolacao[0].leituras[2].timestamp };
    const encaixar = retratoCom({ medidores: comViolacao, cobrancas: [cobrado, outubro], tarifaWeiPorWh: retrato.tarifaWeiPorWh });
    render(<Cobrancas acoes={acoes} cobrancas={encaixar.cobrancas} disabled={false} medidores={comViolacao} onCriarCobranca={vi.fn()} onCancelarCobranca={vi.fn()} onDefinirTarifa={vi.fn()} retrato={encaixar} tarifaWeiPorWh={encaixar.tarifaWeiPorWh} />);
    const linhaCobranca = (id: string) => screen.getByText(id, { selector: "strong" }).closest("tr")!;
    expect(within(linhaCobranca("#2")).getByText("Violação")).toBeTruthy();
    expect(within(linhaCobranca("#1")).queryByText("Violação")).toBeNull();

    // Sem a cobrança de outubro, a individual de 10/2026 ainda é elegível e mostra o aviso.
    cleanup();
    render(<Cobrancas acoes={acoes} cobrancas={[cobrado]} disabled={false} medidores={comViolacao} onCriarCobranca={vi.fn()} onCancelarCobranca={vi.fn()} onDefinirTarifa={vi.fn()} retrato={encaixar} tarifaWeiPorWh={encaixar.tarifaWeiPorWh} />);
    await usuario.click(screen.getByRole("button", { name: "Cobrança individual" }));
    await usuario.selectOptions(within(screen.getByRole("dialog")).getByLabelText(/^Medidor/), "1");
    expect(within(screen.getByRole("dialog")).getByText("Violação registrada")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Gerar cobrança" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("tarifa: referência em R$/kWh e wei por Wh lado a lado", async () => {
    const usuario = userEvent.setup();
    const { acoes } = acoesCom();
    render(<Cobrancas acoes={acoes} cobrancas={[]} disabled={false} medidores={[]} onCriarCobranca={vi.fn()} onCancelarCobranca={vi.fn()} onDefinirTarifa={vi.fn()} retrato={retratoCom()} tarifaWeiPorWh={100n} />);
    expect(screen.getByText(/Tarifa vigente:/).textContent).toContain("100 wei");
    await usuario.click(screen.getByRole("button", { name: "Alterar tarifa" }));
    const grade = screen.getByLabelText(/Referência em R\$\/kWh/).closest(".tarifa-grade")!;
    expect(within(grade as HTMLElement).getByLabelText(/Wei por Wh/)).toBeTruthy();
  });
});
