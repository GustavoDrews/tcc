// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PERMISSOES, type Permissao } from "../auth/permissoes";
import type { AcoesAdministrador } from "../App";
import type { RetratoRegistro } from "../blockchain/registro";
import { CLIENTE, cobranca, visaoMedidor } from "../test/dadosTeste";
import permissoesPerfis from "../test/permissoesPerfis.json";
import { Cobrancas } from "./Cobrancas";
import { Medidores } from "./Medidores";

afterEach(cleanup);

const acoes: AcoesAdministrador = {
  enviar: vi.fn(),
  encontrarRecibo: vi.fn(),
  lerEstadoMedidor: vi.fn(),
  atualizar: vi.fn(),
  setOperacaoRodando: vi.fn()
};
const semEfeito = () => undefined;
const apenas = (...concedido: Permissao[]) => (permissao: Permissao) => concedido.includes(permissao);

function retratoDe(alteracoes: Partial<RetratoRegistro> = {}): RetratoRegistro {
  return { owner: CLIENTE, tarifaWeiPorWh: 100n, medidores: [], cobrancas: [], timestampChain: 1_700_000_000n, ...alteracoes };
}

async function abrirMedidor(pode: (permissao: Permissao) => boolean, visao = visaoMedidor({ id: 1n })) {
  const usuario = userEvent.setup();
  render(
    <Medidores
      acoes={acoes}
      pode={pode}
      disabled={false}
      carregando={false}
      medidores={[visao]}
      onAssociar={semEfeito}
      onRegularizarViolacao={semEfeito}
      onTrocaCliente={semEfeito}
      onDefinirAtivo={semEfeito}
      onDefinirVersaoFirmware={semEfeito}
      retrato={retratoDe({ medidores: [visao] })}
    />
  );
  await usuario.click(screen.getByRole("button", { name: "Detalhes" }));
}

describe("telas escondem o que o perfil não pode fazer (a API continua sendo quem autoriza)", () => {
  it("sem a prop `can`, nada some: as telas continuam as mesmas de antes", async () => {
    await abrirMedidor(() => true);
    expect(screen.getByRole("button", { name: "Cadastrar medidor" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Propor troca" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Corrigir versão" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Desativar medidor" })).toBeTruthy();
  });

  it("violação: sem `violacao.regularizar` o formulário de regularização não aparece", async () => {
    const comViolacao = visaoMedidor({ id: 1n, violacao: true });
    await abrirMedidor(apenas(PERMISSOES.medidoresLer), comViolacao);
    expect(screen.getByText("Violação registrada pelo medidor")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Regularizar após vistoria" })).toBeNull();
    expect(screen.getByText("A regularização é feita por gerente ou administrador.")).toBeTruthy();
    cleanup();

    await abrirMedidor(apenas(PERMISSOES.violacaoRegularizar), comViolacao);
    expect(screen.getByRole("button", { name: "Regularizar após vistoria" })).toBeTruthy();
  });

  it("troca de cliente em aviso: aplicar e cancelar exigem `cliente.trocar`", async () => {
    const pendente = visaoMedidor({ id: 1n, trocaCliente: { cliente: CLIENTE, propostaEm: 1n, efetivaEm: 2n } });
    await abrirMedidor(apenas(PERMISSOES.clienteAssociar), pendente);
    expect(screen.getByText("Troca de cliente em aviso")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Aplicar troca" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancelar troca" })).toBeNull();
    cleanup();

    await abrirMedidor(apenas(PERMISSOES.trocaCliente), pendente);
    expect(screen.getByRole("button", { name: "Aplicar troca" })).toBeTruthy();
  });

  it("associar o primeiro cliente usa `cliente.associar`; trocar o cliente usa `cliente.trocar`", async () => {
    await abrirMedidor(apenas(PERMISSOES.clienteAssociar), visaoMedidor({ id: 1n, cliente: null }));
    expect(screen.getByRole("button", { name: "Associar" })).toBeTruthy();
    cleanup();

    await abrirMedidor(apenas(PERMISSOES.clienteAssociar), visaoMedidor({ id: 1n }));
    expect(screen.queryByRole("button", { name: "Propor troca" })).toBeNull();
    cleanup();

    await abrirMedidor(apenas(PERMISSOES.trocaCliente), visaoMedidor({ id: 1n }));
    expect(screen.getByRole("button", { name: "Propor troca" })).toBeTruthy();
  });

  it("ativar/desativar e versão do firmware têm permissão própria; desativar não promete corte de energia", async () => {
    await abrirMedidor(apenas(PERMISSOES.medidoresDefinirAtivo));
    expect(screen.getByRole("button", { name: "Desativar medidor" })).toBeTruthy();
    expect(screen.getByText(/não corta o fornecimento de energia/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Corrigir versão" })).toBeNull();
    cleanup();

    await abrirMedidor(apenas(PERMISSOES.medidoresDefinirVersaoFirmware));
    expect(screen.getByRole("button", { name: "Corrigir versão" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Desativar medidor" })).toBeNull();
  });

  it("sem nenhuma permissão de escrita, o detalhe do medidor é só leitura", async () => {
    await abrirMedidor(apenas(PERMISSOES.medidoresLer));
    expect(screen.getByText("Leituras (0)")).toBeTruthy();
    for (const nome of ["Associar", "Propor troca", "Corrigir versão", "Desativar medidor", "Ativar medidor"]) {
      expect(screen.queryByRole("button", { name: nome })).toBeNull();
    }
  });

  it("cobranças: tarifa, geração e cancelamento dependem de `tarifa.definir`, `cobrancas.criar` e `cobrancas.cancelar`", () => {
    const linhas = [cobranca(1n, 1n, 0n, 1n)];
    const visao = (pode: (permissao: Permissao) => boolean) => render(
      <Cobrancas
        acoes={acoes}
        cobrancas={linhas}
        pode={pode}
        disabled={false}
        medidores={[]}
        onCancelarCobranca={semEfeito}
        onCriarCobranca={semEfeito}
        onDefinirTarifa={semEfeito}
        retrato={retratoDe({ cobrancas: linhas })}
        tarifaWeiPorWh={100n}
      />
    );
    visao(apenas(PERMISSOES.cobrancasLer));
    for (const nome of ["Alterar tarifa", "Cobrança individual", "Gerar em lote", /Cancelar cobrança/]) {
      expect(screen.queryByRole("button", { name: nome })).toBeNull();
    }
    cleanup();

    visao(apenas(PERMISSOES.cobrancasCriar));
    expect(screen.getByRole("button", { name: "Gerar em lote" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cobrança individual" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Alterar tarifa" })).toBeNull();
    cleanup();

    visao(apenas(PERMISSOES.cobrancasCancelar, PERMISSOES.tarifaDefinir));
    expect(screen.getByRole("button", { name: /Cancelar cobrança #1/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Alterar tarifa" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Gerar em lote" })).toBeNull();
  });

  it("dicas seguem o perfil: nenhuma explica uma ação que o perfil não tem", async () => {
    const comViolacao = visaoMedidor({ id: 1n, violacao: true });
    const comoPerfil = (perfil: keyof typeof permissoesPerfis) => (permissao: Permissao) => (permissoesPerfis[perfil] as string[]).includes(permissao);
    const balao = (rotulo: string) => screen.queryAllByRole("button", { name: `Mais sobre: ${rotulo}` });

    await abrirMedidor(comoPerfil("funcionario"), comViolacao);
    expect(balao("Contador acumulado")).toHaveLength(1);
    expect(balao("Versão do firmware")).toHaveLength(1); // só a do cadastro, sem o campo de correção
    expect(balao("Motivo da regularização")).toHaveLength(0);
    expect(balao("Nova carteira do cliente")).toHaveLength(0);
    cleanup();

    await abrirMedidor(comoPerfil("gerente"), comViolacao);
    expect(balao("Versão do firmware")).toHaveLength(2);
    expect(balao("Motivo da regularização")).toHaveLength(1);
    expect(balao("Nova carteira do cliente")).toHaveLength(1);
  });
});
