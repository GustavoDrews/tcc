import { useEffect, useId, useRef, useState, type ReactNode } from "react";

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

const DEFAULT_WIDTH = 640;
const MIN_WIDTH = 280;
const HEIGHT = 240;

// O viewBox acompanha a largura real do contêiner: o gráfico ocupa a área disponível sem esticar textos
// nem deixar faixas vazias nas laterais. Sem ResizeObserver (testes/SSR), usa a largura padrão.
function useChartWidth() {
  const ref = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const measured = Math.round(entry.contentRect.width);
      if (measured > 0) setWidth(Math.max(MIN_WIDTH, measured));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}
const PAD = { top: 30, right: 12, bottom: 34, left: 52 };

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
  const { ref, width: WIDTH } = useChartWidth();
  const max = niceMax(Math.max(0, ...data.map((entry) => entry.value ?? 0)));
  const plotWidth = WIDTH - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const slot = plotWidth / Math.max(1, data.length);
  const barWidth = Math.min(48, slot * 0.6);
  // Em telas estreitas os rótulos não cabem todos: um a cada N, contando do mais recente (o destaque sempre aparece).
  const labelEvery = Math.max(1, Math.ceil(56 / slot));
  const summary = data.map((entry) => `${entry.label}: ${entry.value === null ? "sem leitura" : entry.display}`).join("; ");

  return (
    <figure className="ui-chart" ref={ref}>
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
        <text className="ui-chart-unit" x={4} y={12}>{unit}</text>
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
              {entry.key === highlightKey && entry.value !== null && (
                <text aria-hidden className="ui-chart-value" x={center} y={PAD.top + plotHeight - Math.max(height, 2) - 6} textAnchor="middle">{entry.display}</text>
              )}
              {((data.length - 1 - index) % labelEvery === 0 || entry.key === highlightKey) && (
                <text className="ui-chart-label" x={center} y={HEIGHT - 12} textAnchor="middle">{entry.label}</text>
              )}
            </g>
          );
        })}
      </svg>
      {legend && <figcaption>{legend}</figcaption>}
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
  const { ref, width: WIDTH } = useChartWidth();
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
  const last = points.at(-1);
  // Série completa em texto para leitores de tela (lista oculta, sem controle visual extra).
  const seriesId = useId();

  return (
    <figure className="ui-chart" ref={ref}>
      <svg aria-describedby={seriesId} aria-label={`${title}, em ${unit}`} role="img" viewBox={`0 0 ${WIDTH} ${HEIGHT}`}>
        {ticks(max).map((tick) => (
          <g className="ui-chart-grid" key={tick}>
            <line x1={PAD.left} x2={WIDTH - PAD.right} y1={yOf(tick)} y2={yOf(tick)} />
            <text x={PAD.left - 8} y={yOf(tick) + 4} textAnchor="end">{formatTick(tick)}</text>
          </g>
        ))}
        <text className="ui-chart-unit" x={4} y={12}>{unit}</text>
        <text className="ui-chart-label" x={PAD.left} y={HEIGHT - 12}>{domain.startLabel}</text>
        <text className="ui-chart-label" x={WIDTH - PAD.right} y={HEIGHT - 12} textAnchor="end">{domain.endLabel}</text>
        {points.length > 1 && <path className="ui-line" d={path} />}
        {points.map((point) => (
          <circle className="ui-line-dot" cx={xOf(point.x)} cy={yOf(point.y)} key={point.key} r={4}>
            <title>{`${point.xLabel}: ${point.display}`}</title>
          </circle>
        ))}
        {last && (
          <text aria-hidden className="ui-chart-value" x={Math.min(xOf(last.x), WIDTH - PAD.right)} y={yOf(last.y) - 10} textAnchor="end">{last.display}</text>
        )}
      </svg>
      <ol className="ui-visually-hidden" id={seriesId}>
        {points.length === 0 ? <li>Sem leituras</li> : points.map((point) => <li key={point.key}>{`${point.xLabel}: ${point.display}`}</li>)}
      </ol>
      {legend && <figcaption>{legend}</figcaption>}
    </figure>
  );
}
