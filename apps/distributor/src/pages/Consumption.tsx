import { useMemo, useState } from "react";
import { getConsumptionWh } from "../blockchain/config";
import type { MeterView } from "../blockchain/registry";
import { ReadingRangeSelector } from "../components/ReadingRangeSelector";
import { formatDate } from "../utils/format";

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
      return {
        start: initial,
        end: final,
        consumptionWh: getConsumptionWh(initial.energyWh, final.energyWh)
      };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }, [selectedMeter, startIndex, endIndex]);

  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Medição on-chain</p>
          <h1>Consumo</h1>
        </div>
      </div>
      <section className="panel">
        <ReadingRangeSelector
          meters={meters}
          meterId={meterId}
          startIndex={startIndex}
          endIndex={endIndex}
          onMeterChange={(value) => {
            setMeterId(value);
            setStartIndex("");
            setEndIndex("");
          }}
          onStartChange={setStartIndex}
          onEndChange={setEndIndex}
        />
        {range && "error" in range ? (
          <p className="inline-error">{range.error}</p>
        ) : range && "consumptionWh" in range ? (
          <div className="consumption-result">
            <div>
              <span>Leitura inicial</span>
              <strong>{range.start.energyWh.toString()} Wh</strong>
              <small>{formatDate(range.start.timestamp)}</small>
            </div>
            <div>
              <span>Leitura final</span>
              <strong>{range.end.energyWh.toString()} Wh</strong>
              <small>{formatDate(range.end.timestamp)}</small>
            </div>
            <div className="consumption-total">
              <span>Consumo calculado</span>
              <strong>{range.consumptionWh.toString()} Wh</strong>
            </div>
          </div>
        ) : (
          <p className="muted">Selecione duas leituras on-chain para calcular o consumo.</p>
        )}
        <p className="small-note">
          Cálculo: energia final − energia inicial, usando `energyWh` em Wh armazenado no
          contrato. O contrato recalcula o valor durante a criação da cobrança.
        </p>
      </section>
    </>
  );
}
