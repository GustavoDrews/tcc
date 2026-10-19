import { formatDate, formatKwh } from "@tcc/ui";
import type { MeterView } from "../blockchain/registry";

interface ReadingRangeSelectorProps {
  meters: MeterView[];
  meterId: string;
  startIndex: string;
  endIndex: string;
  onMeterChange: (meterId: string) => void;
  onStartChange: (index: string) => void;
  onEndChange: (index: string) => void;
}

export function ReadingRangeSelector({
  meters,
  meterId,
  startIndex,
  endIndex,
  onMeterChange,
  onStartChange,
  onEndChange
}: ReadingRangeSelectorProps) {
  const selectedMeter = meters.find(({ meter }) => meter.id.toString() === meterId);
  const readingOptions = selectedMeter?.readings.map((reading, index) => (
    <option key={index} value={index.toString()}>
      #{index} · {formatDate(reading.timestamp)} · {formatKwh(reading.energyWh)}
    </option>
  ));

  return (
    <div className="ui-form-grid">
      <div className="ui-field">
        <label htmlFor="range-meter">Medidor <span className="ui-required" aria-hidden>*</span></label>
        <select id="range-meter" onChange={(event) => onMeterChange(event.target.value)} value={meterId}>
          <option value="">Selecione…</option>
          {meters.map(({ meter }) => (
            <option key={meter.id.toString()} value={meter.id.toString()}>Medidor #{meter.id.toString()}</option>
          ))}
        </select>
      </div>
      <div className="ui-field">
        <label htmlFor="range-start">Leitura inicial <span className="ui-required" aria-hidden>*</span></label>
        <select disabled={!selectedMeter} id="range-start" onChange={(event) => onStartChange(event.target.value)} value={startIndex}>
          <option value="">Selecione…</option>
          {readingOptions}
        </select>
      </div>
      <div className="ui-field">
        <label htmlFor="range-end">Leitura final <span className="ui-required" aria-hidden>*</span></label>
        <select disabled={!selectedMeter} id="range-end" onChange={(event) => onEndChange(event.target.value)} value={endIndex}>
          <option value="">Selecione…</option>
          {readingOptions}
        </select>
      </div>
    </div>
  );
}
