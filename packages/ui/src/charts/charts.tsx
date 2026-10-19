import type { ReactNode } from "react";

// Os gráficos recebem `value` numérico apenas para geometria; todo texto exibido vem pronto em `display`
// (formatado a partir de bigint pelo chamador), então nenhuma escala arredonda o valor mostrado.

export interface BarDatum {
  key: string;
  label: string;
  value: number | null;
  display: string;
  note?: string;
}

export interface LinePoint {
  key: string;
  x: number;
  y: number;
  xLabel: string;
  display: string;
}

const WIDTH = 640;
const HEIGHT = 240;
const PAD = { top: 16, right: 12, bottom: 34, left: 52 };

// Topo do eixo = 4 × um passo "redondo" (1, 2, 2,5 ou 5 × 10^n), para que as marcas fiquem legíveis.
export function niceMax(value: number): number {
  if (value <= 0) return 1;
  const rawStep = value / 4;
  const exponent = 10 ** Math.floor(Math.log10(rawStep));
  const fraction = rawStep / exponent;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  return nice * exponent * 4;
}

function ticks(max: number): number[] {
  return [0, max / 4, max / 2, (3 * max) / 4, max];
}

function formatTick(value: number): string {
  return value.toLocaleString("pt-BR", { maximumFractionDigits: 3 });
}

function DataTableFallback({ caption, headers, rows }: { caption: string; headers: [string, string]; rows: Array<[string, string]> }) {
  return (
    <details className="ui-chart-data">
      <summary>Ver dados em tabela</summary>
      <table className="ui-table ui-table-compact">
        <caption className="ui-visually-hidden">{caption}</caption>
        <thead><tr><th scope="col">{headers[0]}</th><th scope="col" className="ui-align-end">{headers[1]}</th></tr></thead>
        <tbody>
          {rows.map(([label, value], index) => (
            <tr key={index}><td>{label}</td><td className="ui-align-end">{value}</td></tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export function BarChart({
  title,
  unit,
  data,
  highlightKey,
  legend
}: {
  title: string;
  unit: string;
  data: BarDatum[];
  highlightKey?: string;
  legend?: ReactNode;
}) {
  const max = niceMax(Math.max(0, ...data.map((entry) => entry.value ?? 0)));
  const plotWidth = WIDTH - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const slot = plotWidth / Math.max(1, data.length);
  const barWidth = Math.min(36, slot * 0.6);
  const summary = data.map((entry) => `${entry.label}: ${entry.value === null ? "sem leitura" : entry.display}`).join("; ");

  return (
    <figure className="ui-chart">
      <svg aria-label={`${title}. ${summary}`} role="img" viewBox={`0 0 ${WIDTH} ${HEIGHT}`}>
        {ticks(max).map((tick) => {
          const y = PAD.top + plotHeight - (tick / max) * plotHeight;
          return (
            <g className="ui-chart-grid" key={tick}>
              <line x1={PAD.left} x2={WIDTH - PAD.right} y1={y} y2={y} />
              <text x={PAD.left - 8} y={y + 4} textAnchor="end">{formatTick(tick)}</text>
            </g>
          );
        })}
        <text className="ui-chart-unit" x={4} y={PAD.top - 4}>{unit}</text>
        {data.map((entry, index) => {
          const center = PAD.left + slot * index + slot / 2;
          const height = entry.value === null ? 0 : (entry.value / max) * plotHeight;
          return (
            <g key={entry.key}>
              {entry.value === null ? (
                <text className="ui-chart-gap" x={center} y={PAD.top + plotHeight - 6} textAnchor="middle">—</text>
              ) : (
                <rect
                  className={entry.key === highlightKey ? "ui-bar ui-bar-highlight" : "ui-bar"}
                  height={Math.max(height, entry.value > 0 ? 2 : 0)}
                  rx={3}
                  width={barWidth}
                  x={center - barWidth / 2}
                  y={PAD.top + plotHeight - Math.max(height, entry.value > 0 ? 2 : 0)}
                >
                  <title>{`${entry.label}: ${entry.display}${entry.note ? ` (${entry.note})` : ""}`}</title>
                </rect>
              )}
              <text className="ui-chart-label" x={center} y={HEIGHT - 12} textAnchor="middle">{entry.label}</text>
            </g>
          );
        })}
      </svg>
      {legend && <figcaption>{legend}</figcaption>}
      <DataTableFallback
        caption={title}
        headers={["Período", unit]}
        rows={data.map((entry) => [entry.label, entry.value === null ? "Sem leitura" : `${entry.display}${entry.note ? ` (${entry.note})` : ""}`])}
      />
    </figure>
  );
}

export function StepLineChart({
  title,
  unit,
  points,
  domain,
  legend
}: {
  title: string;
  unit: string;
  points: LinePoint[];
  domain: { start: number; end: number; startLabel: string; endLabel: string };
  legend?: ReactNode;
}) {
  const max = niceMax(Math.max(0, ...points.map((point) => point.y)));
  const plotWidth = WIDTH - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const span = Math.max(1, domain.end - domain.start);
  const xOf = (x: number) => PAD.left + ((x - domain.start) / span) * plotWidth;
  const yOf = (y: number) => PAD.top + plotHeight - (y / max) * plotHeight;
  // Degraus: o acumulado só muda quando existe leitura; entre leituras não há dado para interpolar.
  const path = points.map((point, index) => {
    const x = xOf(point.x);
    const y = yOf(point.y);
    if (index === 0) return `M ${x} ${y}`;
    return `H ${x} V ${y}`;
  }).join(" ");
  const summary = points.map((point) => `${point.xLabel}: ${point.display}`).join("; ");

  return (
    <figure className="ui-chart">
      <svg aria-label={`${title}. ${summary || "sem leituras"}`} role="img" viewBox={`0 0 ${WIDTH} ${HEIGHT}`}>
        {ticks(max).map((tick) => (
          <g className="ui-chart-grid" key={tick}>
            <line x1={PAD.left} x2={WIDTH - PAD.right} y1={yOf(tick)} y2={yOf(tick)} />
            <text x={PAD.left - 8} y={yOf(tick) + 4} textAnchor="end">{formatTick(tick)}</text>
          </g>
        ))}
        <text className="ui-chart-unit" x={4} y={PAD.top - 4}>{unit}</text>
        <text className="ui-chart-label" x={PAD.left} y={HEIGHT - 12}>{domain.startLabel}</text>
        <text className="ui-chart-label" x={WIDTH - PAD.right} y={HEIGHT - 12} textAnchor="end">{domain.endLabel}</text>
        {points.length > 1 && <path className="ui-line" d={path} />}
        {points.map((point) => (
          <circle className="ui-line-dot" cx={xOf(point.x)} cy={yOf(point.y)} key={point.key} r={4}>
            <title>{`${point.xLabel}: ${point.display}`}</title>
          </circle>
        ))}
      </svg>
      {legend && <figcaption>{legend}</figcaption>}
      <DataTableFallback
        caption={title}
        headers={["Leitura", unit]}
        rows={points.map((point) => [point.xLabel, point.display])}
      />
    </figure>
  );
}
