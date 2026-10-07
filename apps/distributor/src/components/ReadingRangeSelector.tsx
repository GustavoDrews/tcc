import type { MeterView } from "../blockchain/registry";
import { formatDate } from "../utils/format";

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

  return (
    <div className="form-grid form-grid-period">
      <label>
        Medidor
        <select value={meterId} onChange={(event) => onMeterChange(event.target.value)}>
          <option value="">Selecione…</option>
          {meters.map(({ meter }) => (
            <option key={meter.id.toString()} value={meter.id.toString()}>
              Medidor {meter.id.toString()}
            </option>
          ))}
        </select>
      </label>
      <label>
        Leitura inicial
        <select
          disabled={!selectedMeter}
          value={startIndex}
          onChange={(event) => onStartChange(event.target.value)}
        >
          <option value="">Selecione…</option>
          {selectedMeter?.readings.map((reading, index) => (
            <option key={index} value={index.toString()}>
              {formatDate(reading.timestamp)} · {reading.energyWh.toString()} Wh
            </option>
          ))}
        </select>
      </label>
      <label>
        Leitura final
        <select
          disabled={!selectedMeter}
          value={endIndex}
          onChange={(event) => onEndChange(event.target.value)}
        >
          <option value="">Selecione…</option>
          {selectedMeter?.readings.map((reading, index) => (
            <option key={index} value={index.toString()}>
              {formatDate(reading.timestamp)} · {reading.energyWh.toString()} Wh
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
