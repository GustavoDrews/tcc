// Símbolo da marca Lumen: raio dentro de um bloco arredondado. Mesmo desenho dos favicons em apps/*/public/favicon.svg.
export const LUMEN_BOLT_PATH = "M18.5 4.5 8.5 18h6.5l-2 9.5L23.5 14H17z";

const variants = {
  client: { background: "#0f3a2b", bolt: "#9fd3b4" },
  distributor: { background: "#1d7a52", bolt: "#ffffff" }
} as const;

interface LumenMarkProps {
  variant: keyof typeof variants;
  size?: number;
}

export function LumenMark({ variant, size = 32 }: LumenMarkProps) {
  const colors = variants[variant];
  return (
    <svg aria-hidden className="ui-logo" data-variant={variant} height={size} viewBox="0 0 32 32" width={size}>
      <rect fill={colors.background} height="32" rx="8" width="32" />
      <path d={LUMEN_BOLT_PATH} fill={colors.bolt} />
    </svg>
  );
}
