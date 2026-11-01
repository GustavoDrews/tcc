import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { formatarKwh } from "@tcc/ui";
import { criarClientePublicoRegistro } from "../blockchain/conexoes";
import { carregarContextoCliente, type VisaoMedidorCliente } from "../blockchain/registro";
import { Consumo } from "../pages/Consumo";
import { implantarRegistro, type RegistroImplantado } from "../test/anvil";
import { somarMeses, idMes, mesDe, inicioMes, historicoMensal, type ChaveMes } from "./mensal";

describe("Consumo mensal com leituras reais de um RegistroEnergia no Anvil", () => {
  let chain: RegistroImplantado;
  let medidor: VisaoMedidorCliente;
  let atual: ChaveMes;
  let agoraMs: number;
  const gravado: Array<{ timestamp: bigint; energiaWh: bigint }> = [];

  beforeAll(async () => {
    chain = await implantarRegistro();
    const cliente = chain.accounts[1];
    const idMedidor = await chain.registrarMedidor("MONTHLY-1", { firmware: 1n, cliente });

    const agora = await chain.blockTimestamp();
    agoraMs = Number(agora) * 1000;
    atual = mesDe(agora);
    const m0 = somarMeses(atual, -3);
    const m1 = somarMeses(atual, -2);
    // Leituras no passado (o contrato só exige timestamp crescente e não futuro): mês m-1 fica sem leitura.
    const plano: Array<[bigint, bigint]> = [
      [inicioMes(m0) + 10n * 86_400n, 1_000n],
      [inicioMes(m1) - 3_600n, 1_100n], // 23:00 do último dia de m0 em São Paulo (já é m1 em UTC)
      [inicioMes(m1) + 3_600n, 1_300n],
      [inicioMes(m1) + 20n * 86_400n, 1_700n],
      [inicioMes(atual) + 1n, 1_950n]
    ];
    for (const [indice, [timestamp, energiaWh]] of plano.entries()) {
      await chain.registrarLeitura(idMedidor, timestamp, energiaWh, BigInt(indice + 1));
      gravado.push({ timestamp, energiaWh });
    }

    const contexto = await carregarContextoCliente(criarClientePublicoRegistro(chain.config), chain.config, cliente);
    medidor = contexto.medidores[0];
  });

  it("lê as leituras gravadas no contrato sem alteração", () => {
    expect(medidor.leituras.map(({ timestamp, energiaWh }) => ({ timestamp, energiaWh }))).toEqual(gravado);
  });

  it("calcula o consumo mensal pela diferença dos contadores, atravessando a virada do mês em São Paulo", () => {
    const historico = historicoMensal(medidor.leituras, atual);
    expect(historico.map((mes) => mes.id)).toEqual([-3, -2, -1, 0].map((delta) => idMes(somarMeses(atual, delta))));
    expect(historico.map((mes) => mes.consumoWh)).toEqual([100n, 600n, null, 250n]);
    expect(historico[0].parcial).toBe(true);
    expect(historico[1].linhaBase?.energiaWh).toBe(1_100n);
    // Mês sem leitura: o intervalo seguinte vai inteiro para o mês do fechamento.
    expect(historico[3].linhaBase?.energiaWh).toBe(1_700n);
    const total = historico.reduce((soma, mes) => soma + (mes.consumoWh ?? 0n), 0n);
    expect(total).toBe(gravado.at(-1)!.energiaWh - gravado[0].energiaWh);
  });

  // Renderização no servidor (ambiente node): o jsdom interfere no transporte HTTP do viem usado no beforeAll.
  it("a tela apresenta os mesmos valores calculados a partir do contrato", () => {
    const html = renderToStaticMarkup(<Consumo medidores={[medidor]} agoraMs={agoraMs} />);
    expect(html).toContain(`<strong class="ui-metrica-valor">${formatarKwh(250n)}</strong>`);
    expect(html).toMatch(new RegExp(`aria-label="Consumo por mês\\.[^"]*${formatarKwh(600n)}[^"]*sem leitura`));
    expect(html).toContain("Sem leitura no mês");
  });
});
