import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

interface DialogoProps {
  open: boolean;
  title: string;
  descricao?: ReactNode;
  onFechar: () => void;
  children: ReactNode;
  rodape?: ReactNode;
  size?: "md" | "lg";
  // Durante uma transação o diálogo não pode ser fechado por Esc/clique fora sem o usuário perceber.
  dispensavel?: boolean;
  className?: string;
}

const seletorFocavel = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Overlay próprio em vez de <dialog>.showModal(): o jsdom dos testes não implementa showModal.
export function Dialogo({
  open,
  title,
  descricao,
  onFechar,
  children,
  rodape,
  size = "md",
  dispensavel = true,
  className
}: DialogoProps) {
  const idTitulo = useId();
  const painelRef = useRef<HTMLDivElement>(null);
  const onFecharRef = useRef(onFechar);
  onFecharRef.current = onFechar;
  const dismissibleRef = useRef(dispensavel);
  dismissibleRef.current = dispensavel;

  useEffect(() => {
    if (!open) return;
    const focadoAntes = document.activeElement as HTMLElement | null;
    const quadro = painelRef.current;
    // Foco inicial no conteúdo (não no botão fechar), para o leitor de tela começar pelo diálogo.
    (quadro?.querySelector<HTMLElement>("[data-autofocus]") ?? quadro?.querySelector<HTMLElement>(`.ui-dialogo-corpo :is(${seletorFocavel})`) ?? quadro)?.focus();

    function onKeyDown(evento: KeyboardEvent) {
      if (evento.key === "Escape" && dismissibleRef.current) {
        evento.stopPropagation();
        onFecharRef.current();
        return;
      }
      if (evento.key !== "Tab" || !quadro) return;
      const focaveis = Array.from(quadro.querySelectorAll<HTMLElement>(seletorFocavel));
      if (focaveis.length === 0) return;
      const primeiro = focaveis[0];
      const ultimo = focaveis[focaveis.length - 1];
      if (evento.shiftKey && document.activeElement === primeiro) {
        evento.preventDefault();
        ultimo.focus();
      } else if (!evento.shiftKey && document.activeElement === ultimo) {
        evento.preventDefault();
        primeiro.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    // O fundo não rola por baixo do diálogo; o valor anterior volta ao fechar.
    const overflowAnterior = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = overflowAnterior;
      focadoAntes?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  // Portal no body: o diálogo fica fora do shell do app (impressão da segunda via e empilhamento corretos).
  return createPortal(
    <div
      className="ui-dialogo-anteparo"
      onMouseDown={(evento) => {
        if (evento.target === evento.currentTarget && dispensavel) onFechar();
      }}
    >
      <div
        aria-labelledby={idTitulo}
        aria-modal="true"
        className={["ui-dialogo", `ui-dialogo-${size}`, className].filter(Boolean).join(" ")}
        ref={painelRef}
        role="dialog"
        tabIndex={-1}
      >
        <header className="ui-dialogo-cabecalho">
          <div>
            <h2 id={idTitulo}>{title}</h2>
            {descricao && <p>{descricao}</p>}
          </div>
          <button
            aria-label="Fechar"
            className="ui-icone-botao"
            disabled={!dispensavel}
            onClick={onFechar}
            type="button"
          >
            <X aria-hidden size={18} />
          </button>
        </header>
        <div className="ui-dialogo-corpo">{children}</div>
        {rodape && <footer className="ui-dialogo-rodape">{rodape}</footer>}
      </div>
    </div>,
    document.body
  );
}
