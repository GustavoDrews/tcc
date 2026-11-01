// Símbolo da marca Lumen: raio dentro de um bloco arredondado. Mesmo desenho dos favicons em apps/*/public/favicon.svg.
export const CAMINHO_RAIO_LUMEN = "M18.5 4.5 8.5 18h6.5l-2 9.5L23.5 14H17z";

const variantes = {
  cliente: { fundo: "#0f3a2b", raio: "#9fd3b4" },
  distribuidora: { fundo: "#1d7a52", raio: "#ffffff" }
} as const;

interface MarcaLumenProps {
  variante: keyof typeof variantes;
  size?: number;
}

export function MarcaLumen({ variante, size = 32 }: MarcaLumenProps) {
  const cores = variantes[variante];
  return (
    <svg aria-hidden className="ui-logo" data-variante={variante} height={size} viewBox="0 0 32 32" width={size}>
      <rect fill={cores.fundo} height="32" rx="8" width="32" />
      <path d={CAMINHO_RAIO_LUMEN} fill={cores.raio} />
    </svg>
  );
}
