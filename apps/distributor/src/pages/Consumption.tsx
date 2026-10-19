import { useMemo, useState } from "react";
import { KeyValueList, Notice, PageHeader, Section, formatDate, formatKwh } from "@tcc/ui";
import { getConsumptionWh } from "../blockchain/config";
import type { MeterView } from "../blockchain/registry";
import { ReadingRangeSelector } from "../components/ReadingRangeSelector";

interface ConsumptionProps {
  meters: MeterView[];
}

export function Consumption({ meters }: ConsumptionProps) {
  const [meterId, setMeterId] = useState("");
  const [startIndex, setStartIndex] = useState("");
  const [endIndex, setEndIndex] = useState("");
  const selectedMeter = meters.find(({ meter }) => meter.id.toString() === meterId);
  const range = useMemo(() => {
    if (!selectedMeter || startIndex === "" || endIndex === "") return null;
    const start = Number(startIndex);
    const end = Number(endIndex);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start >= end) {
      return { error: "Escolha uma leitura final posterior à inicial." };
    }
    const initial = selectedMeter.readings[start];
    const final = selectedMeter.readings[end];
    if (!initial || !final) return { error: "As leituras selecionadas não existem." };
    try {
      return { start: initial, end: final, consumptionWh: getConsumptionWh(initial.energyWh, final.energyWh) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }, [selectedMeter, startIndex, endIndex]);

  return (
    <>
      <PageHeader
        description="Consumo entre duas leituras on-chain: contador final − contador inicial (energyWh é cumulativo)."
        title="Consumo"
      />
      <Section>
        <ReadingRangeSelector
          endIndex={endIndex}
          meterId={meterId}
          meters={meters}
          onEndChange={setEndIndex}
          onMeterChange={(value) => {
            setMeterId(value);
            setStartIndex("");
            setEndIndex("");
          }}
          onStartChange={setStartIndex}
          startIndex={startIndex}
        />
        <div className="consumption-result">
          {range && "error" in range ? (
            <Notice tone="danger">{range.error}</Notice>
          ) : range && "consumptionWh" in range ? (
            <KeyValueList
              items={[
                { label: "Leitura inicial", value: `${formatKwh(range.start.energyWh)} · ${formatDate(range.start.timestamp)}` },
                { label: "Leitura final", value: `${formatKwh(range.end.energyWh)} · ${formatDate(range.end.timestamp)}` },
                { label: "Consumo no período", value: <strong className="highlight-value">{formatKwh(range.consumptionWh)}</strong> }
              ]}
            />
          ) : (
            <p className="ui-muted">Selecione um medidor e duas leituras para calcular o consumo.</p>
          )}
        </div>
      </Section>
    </>
  );
}
