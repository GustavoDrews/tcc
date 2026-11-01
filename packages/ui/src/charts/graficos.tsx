import { useEffect, useId, useRef, useState, type ReactNode } from "react";

// Os gráficos recebem `value` numérico apenas para geometria; todo texto exibido vem pronto em `display`
// (formatado a partir de bigint pelo chamador), então nenhuma escala arredonda o valor mostrado.

export interface DadoBarra {
  chave: string;
  rotulo: string;
  value: number | null;
  exibicao: string;
  nota?: string;
}

export interface PontoLinha {
  chave: string;
  x: number;
  y: number;
  rotuloX: string;
  exibicao: string;
}

const LARGURA_PADRAO = 640;
const LARGURA_MINIMA = 280;
const ALTURA = 240;

// O viewBox acompanha a largura real do contêiner: o gráfico ocupa a área disponível sem esticar textos
// nem deixar faixas vazias nas laterais. Sem ResizeObserver (testes/SSR), usa a largura padrão.
function useLarguraGrafico() {
  const ref = useRef<HTMLElement>(null);
  const [largura, setLargura] = useState(LARGURA_PADRAO);
  useEffect(() => {
    const elemento = ref.current;
    if (!elemento || typeof ResizeObserver === "undefined") return;
    const observador = new ResizeObserver(([entrada]) => {
      const medido = Math.round(entrada.contentRect.width);
      if (medido > 0) setLargura(Math.max(LARGURA_MINIMA, medido));
    });
    observador.observe(elemento);
    return () => observador.disconnect();
  }, []);
  return { ref, width: largura };
}
const MARGEM = { top: 30, right: 12, bottom: 34, left: 52 };

// Topo do eixo = 4 × um passo "redondo" (1, 2, 2,5 ou 5 × 10^n), para que as marcas fiquem legíveis.
export function maximoRedondo(valor: number): number {
  if (valor <= 0) return 1;
  const passoBruto = valor / 4;
  const expoente = 10 ** Math.floor(Math.log10(passoBruto));
  const fracao = passoBruto / expoente;
  const redondo = fracao <= 1 ? 1 : fracao <= 2 ? 2 : fracao <= 2.5 ? 2.5 : fracao <= 5 ? 5 : 10;
  return redondo * expoente * 4;
}

function tiques(maximo: number): number[] {
  return [0, maximo / 4, maximo / 2, (3 * maximo) / 4, maximo];
}

function formatarMarca(valor: number): string {
  return valor.toLocaleString("pt-BR", { maximumFractionDigits: 3 });
}

export function GraficoBarras({
  title,
  unidade,
  dados,
  chaveDestaque,
  legenda
}: {
  title: string;
  unidade: string;
  dados: DadoBarra[];
  chaveDestaque?: string;
  legenda?: ReactNode;
}) {
  const { ref, width: LARGURA } = useLarguraGrafico();
  const maximo = maximoRedondo(Math.max(0, ...dados.map((entrada) => entrada.value ?? 0)));
  const larguraGrafico = LARGURA - MARGEM.left - MARGEM.right;
  const alturaGrafico = ALTURA - MARGEM.top - MARGEM.bottom;
  const slot = larguraGrafico / Math.max(1, dados.length);
  const larguraBarra = Math.min(48, slot * 0.6);
  // Em telas estreitas os rótulos não cabem todos: um a cada N, contando do mais recente (o destaque sempre aparece).
  const rotuloACada = Math.max(1, Math.ceil(56 / slot));
  const resumo = dados.map((entrada) => `${entrada.rotulo}: ${entrada.value === null ? "sem leitura" : entrada.exibicao}`).join("; ");

  return (
    <figure className="ui-grafico" ref={ref}>
      <svg aria-label={`${title}. ${resumo}`} role="img" viewBox={`0 0 ${LARGURA} ${ALTURA}`}>
        {tiques(maximo).map((tique) => {
          const y = MARGEM.top + alturaGrafico - (tique / maximo) * alturaGrafico;
          return (
            <g className="ui-grafico-grade" key={tique}>
              <line x1={MARGEM.left} x2={LARGURA - MARGEM.right} y1={y} y2={y} />
              <text x={MARGEM.left - 8} y={y + 4} textAnchor="end">{formatarMarca(tique)}</text>
            </g>
          );
        })}
        <text className="ui-grafico-unidade" x={4} y={12}>{unidade}</text>
        {dados.map((entrada, indice) => {
          const centro = MARGEM.left + slot * indice + slot / 2;
          const altura = entrada.value === null ? 0 : (entrada.value / maximo) * alturaGrafico;
          return (
            <g key={entrada.chave}>
              {entrada.value === null ? (
                <text className="ui-grafico-espaco" x={centro} y={MARGEM.top + alturaGrafico - 6} textAnchor="middle">—</text>
              ) : (
                <rect
                  className={entrada.chave === chaveDestaque ? "ui-barra ui-barra-enfase" : "ui-barra"}
                  height={Math.max(altura, entrada.value > 0 ? 2 : 0)}
                  rx={3}
                  width={larguraBarra}
                  x={centro - larguraBarra / 2}
                  y={MARGEM.top + alturaGrafico - Math.max(altura, entrada.value > 0 ? 2 : 0)}
                >
                  <title>{`${entrada.rotulo}: ${entrada.exibicao}${entrada.nota ? ` (${entrada.nota})` : ""}`}</title>
                </rect>
              )}
              {entrada.chave === chaveDestaque && entrada.value !== null && (
                <text aria-hidden className="ui-grafico-valor" x={centro} y={MARGEM.top + alturaGrafico - Math.max(altura, 2) - 6} textAnchor="middle">{entrada.exibicao}</text>
              )}
              {((dados.length - 1 - indice) % rotuloACada === 0 || entrada.chave === chaveDestaque) && (
                <text className="ui-grafico-rotulo" x={centro} y={ALTURA - 12} textAnchor="middle">{entrada.rotulo}</text>
              )}
            </g>
          );
        })}
      </svg>
      {legenda && <figcaption>{legenda}</figcaption>}
    </figure>
  );
}

export function GraficoDegraus({
  title,
  unidade,
  pontos,
  dominio,
  legenda
}: {
  title: string;
  unidade: string;
  pontos: PontoLinha[];
  dominio: { comeco: number; fim: number; rotuloInicio: string; rotuloFim: string };
  legenda?: ReactNode;
}) {
  const { ref, width: LARGURA } = useLarguraGrafico();
  const maximo = maximoRedondo(Math.max(0, ...pontos.map((ponto) => ponto.y)));
  const larguraGrafico = LARGURA - MARGEM.left - MARGEM.right;
  const alturaGrafico = ALTURA - MARGEM.top - MARGEM.bottom;
  const span = Math.max(1, dominio.fim - dominio.comeco);
  const xDe = (x: number) => MARGEM.left + ((x - dominio.comeco) / span) * larguraGrafico;
  const yDe = (y: number) => MARGEM.top + alturaGrafico - (y / maximo) * alturaGrafico;
  // Degraus: o acumulado só muda quando existe leitura; entre leituras não há dado para interpolar.
  const caminho = pontos.map((ponto, indice) => {
    const x = xDe(ponto.x);
    const y = yDe(ponto.y);
    if (indice === 0) return `M ${x} ${y}`;
    return `H ${x} V ${y}`;
  }).join(" ");
  const ultimo = pontos.at(-1);
  // Série completa em texto para leitores de tela (lista oculta, sem controle visual extra).
  const idSerie = useId();

  return (
    <figure className="ui-grafico" ref={ref}>
      <svg aria-describedby={idSerie} aria-label={`${title}, em ${unidade}`} role="img" viewBox={`0 0 ${LARGURA} ${ALTURA}`}>
        {tiques(maximo).map((tique) => (
          <g className="ui-grafico-grade" key={tique}>
            <line x1={MARGEM.left} x2={LARGURA - MARGEM.right} y1={yDe(tique)} y2={yDe(tique)} />
            <text x={MARGEM.left - 8} y={yDe(tique) + 4} textAnchor="end">{formatarMarca(tique)}</text>
          </g>
        ))}
        <text className="ui-grafico-unidade" x={4} y={12}>{unidade}</text>
        <text className="ui-grafico-rotulo" x={MARGEM.left} y={ALTURA - 12}>{dominio.rotuloInicio}</text>
        <text className="ui-grafico-rotulo" x={LARGURA - MARGEM.right} y={ALTURA - 12} textAnchor="end">{dominio.rotuloFim}</text>
        {pontos.length > 1 && <path className="ui-linha" d={caminho} />}
        {pontos.map((ponto) => (
          <circle className="ui-linha-ponto" cx={xDe(ponto.x)} cy={yDe(ponto.y)} key={ponto.chave} r={4}>
            <title>{`${ponto.rotuloX}: ${ponto.exibicao}`}</title>
          </circle>
        ))}
        {ultimo && (
          <text aria-hidden className="ui-grafico-valor" x={Math.min(xDe(ultimo.x), LARGURA - MARGEM.right)} y={yDe(ultimo.y) - 10} textAnchor="end">{ultimo.exibicao}</text>
        )}
      </svg>
      <ol className="ui-visualmente-oculto" id={idSerie}>
        {pontos.length === 0 ? <li>Sem leituras</li> : pontos.map((ponto) => <li key={ponto.chave}>{`${ponto.rotuloX}: ${ponto.exibicao}`}</li>)}
      </ol>
      {legenda && <figcaption>{legenda}</figcaption>}
    </figure>
  );
}
