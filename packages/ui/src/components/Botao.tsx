import type { ButtonHTMLAttributes, ReactNode } from "react";
import { LoaderCircle } from "lucide-react";

interface BotaoProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variante?: "primario" | "secundario" | "fantasma" | "perigo";
  size?: "sm" | "md";
  carregando?: boolean;
  icone?: ReactNode;
}

export function Botao({
  variante = "secundario",
  size = "md",
  carregando = false,
  icone,
  className,
  children,
  disabled,
  type = "button",
  ...resto
}: BotaoProps) {
  return (
    <button
      {...resto}
      aria-busy={carregando || undefined}
      className={["ui-botao", `ui-botao-${variante}`, `ui-botao-${size}`, className].filter(Boolean).join(" ")}
      disabled={disabled || carregando}
      type={type}
    >
      {carregando ? <LoaderCircle aria-hidden className="ui-girar" size={16} /> : icone}
      {children}
    </button>
  );
}
