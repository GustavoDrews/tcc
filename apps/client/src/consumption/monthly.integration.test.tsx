import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { formatKwh } from "@tcc/ui";
import { createRegistryPublicClient } from "../blockchain/clients";
import { loadCustomerContext, type CustomerMeterView } from "../blockchain/registry";
import { Consumption } from "../pages/Consumption";
import { deployRegistry, type DeployedRegistry } from "../test/anvil";
import { addMonths, monthId, monthOf, monthStart, monthlyHistory, type MonthKey } from "./monthly";

describe("Consumo mensal com leituras reais de um EnergyRegistry no Anvil", () => {
  let chain: DeployedRegistry;
  let meter: CustomerMeterView;
  let current: MonthKey;
  let nowMs: number;
  const recorded: Array<{ timestamp: bigint; energyWh: bigint }> = [];

  beforeAll(async () => {
    chain = await deployRegistry();
    await chain.ownerWrite("registerFirmware", [1n, `0x${"a1".repeat(32)}`, 1n, "Notas de teste"]);
    await chain.ownerWrite("authorizeFirmware", [1n]);
    const customer = chain.accounts[1];
    const meterId = await chain.registerMeter("MONTHLY-1", { firmware: 1n, customer });

    const now = await chain.blockTimestamp();
    nowMs = Number(now) * 1000;
    current = monthOf(now);
    const m0 = addMonths(current, -3);
    const m1 = addMonths(current, -2);
    // Leituras no passado (o contrato só exige timestamp crescente e não futuro): mês m-1 fica sem leitura.
    const plan: Array<[bigint, bigint]> = [
      [monthStart(m0) + 10n * 86_400n, 1_000n],
      [monthStart(m1) - 3_600n, 1_100n], // 23:00 do último dia de m0 em São Paulo (já é m1 em UTC)
      [monthStart(m1) + 3_600n, 1_300n],
      [monthStart(m1) + 20n * 86_400n, 1_700n],
      [monthStart(current) + 1n, 1_950n]
    ];
    for (const [index, [timestamp, energyWh]] of plan.entries()) {
      await chain.recordReading(meterId, timestamp, energyWh, BigInt(index + 1));
      recorded.push({ timestamp, energyWh });
    }

    const context = await loadCustomerContext(createRegistryPublicClient(chain.config), chain.config, customer);
    meter = context.meters[0];
  });

  it("lê as leituras gravadas no contrato sem alteração", () => {
    expect(meter.readings.map(({ timestamp, energyWh }) => ({ timestamp, energyWh }))).toEqual(recorded);
  });

  it("calcula o consumo mensal pela diferença dos contadores, atravessando a virada do mês em São Paulo", () => {
    const history = monthlyHistory(meter.readings, current);
    expect(history.map((month) => month.id)).toEqual([-3, -2, -1, 0].map((delta) => monthId(addMonths(current, delta))));
    expect(history.map((month) => month.consumptionWh)).toEqual([100n, 600n, null, 250n]);
    expect(history[0].partial).toBe(true);
    expect(history[1].baseline?.energyWh).toBe(1_100n);
    // Mês sem leitura: o intervalo seguinte vai inteiro para o mês do fechamento.
    expect(history[3].baseline?.energyWh).toBe(1_700n);
    const total = history.reduce((sum, month) => sum + (month.consumptionWh ?? 0n), 0n);
    expect(total).toBe(recorded.at(-1)!.energyWh - recorded[0].energyWh);
  });

  // Renderização no servidor (ambiente node): o jsdom interfere no transporte HTTP do viem usado no beforeAll.
  it("a tela apresenta os mesmos valores calculados a partir do contrato", () => {
    const html = renderToStaticMarkup(<Consumption meters={[meter]} nowMs={nowMs} />);
    expect(html).toContain(`<strong class="ui-metric-value">${formatKwh(250n)}</strong>`);
    expect(html).toMatch(new RegExp(`aria-label="Consumo por mês\\.[^"]*${formatKwh(600n)}[^"]*sem leitura`));
    expect(html).toContain("Sem leitura no mês");
  });
});
