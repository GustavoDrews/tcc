import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";

const OPEN_DELAY_MS = 300;
// Pouco depois de fechar uma dica, a vizinha abre sem atraso e sem animação: quem lê uma costuma ler a próxima.
const WARM_WINDOW_MS = 400;
// Tempo para o ponteiro ir do ícone até o balão sem a dica fechar (o conteúdo precisa poder ser sobrevoado).
const LEAVE_GRACE_MS = 120;
const EDGE = 8;
const GAP = 6;

let lastClosedAt = -Infinity;
let closeActive: (() => void) | null = null;

export interface TipPlacement { top: number; left: number; side: "top" | "bottom" }

/** Acima do ícone por padrão, abaixo se não couber; sempre dentro da viewport com 8 px de margem. */
export function placeTip(
  anchor: { top: number; bottom: number; left: number; width: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number }
): TipPlacement {
  const centered = anchor.left + anchor.width / 2 - size.width / 2;
  const left = Math.max(EDGE, Math.min(centered, viewport.width - size.width - EDGE));
  const roomAbove = anchor.top - GAP - EDGE;
  const roomBelow = viewport.height - anchor.bottom - GAP - EDGE;
  const side = size.height <= roomAbove || roomAbove >= roomBelow ? "top" : "bottom";
  const top = side === "top" ? Math.max(EDGE, anchor.top - GAP - size.height) : anchor.bottom + GAP;
  return { top, left, side };
}

type Mode = "hover" | "focus" | "pinned";

/**
 * Ícone de ajuda com uma explicação curta. Abre ao passar o mouse (com atraso), ao focar pelo teclado e ao tocar;
 * fecha com Esc, clique fora, saída do foco ou novo toque. Só texto: nada interativo dentro do balão.
 */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const tipId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [mode, setMode] = useState<Mode | null>(null);
  const [instant, setInstant] = useState(false);
  const [placement, setPlacement] = useState<TipPlacement | null>(null);
  const open = mode !== null;

  function close() {
    clearTimeout(timer.current);
    setMode((current) => {
      if (current !== null) lastClosedAt = performance.now();
      return null;
    });
  }
  const closeRef = useRef(close);
  closeRef.current = close;

  function show(next: Mode) {
    clearTimeout(timer.current);
    if (closeActive && closeActive !== closeSelf) closeActive();
    closeActive = closeSelf;
    setInstant(performance.now() - lastClosedAt < WARM_WINDOW_MS);
    setMode(next);
  }
  // Identidade estável para comparar com closeActive entre renderizações.
  const closeSelfRef = useRef(() => closeRef.current());
  const closeSelf = closeSelfRef.current;

  useEffect(() => () => {
    clearTimeout(timer.current);
    if (closeActive === closeSelf) closeActive = null;
  }, [closeSelf]);

  useEffect(() => {
    if (!open) {
      setPlacement(null);
      return;
    }
    // Captura: a dica fecha antes que o Esc chegue ao diálogo que a contém.
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      closeRef.current();
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || bubbleRef.current?.contains(target)) return;
      closeRef.current();
    }
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const trigger = triggerRef.current;
      const bubble = bubbleRef.current;
      if (!trigger || !bubble) return;
      setPlacement(placeTip(
        trigger.getBoundingClientRect(),
        { width: bubble.offsetWidth, height: bubble.offsetHeight },
        { width: document.documentElement.clientWidth || window.innerWidth, height: window.innerHeight }
      ));
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  function scheduleClose() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMode((current) => {
      if (current !== "hover") return current;
      lastClosedAt = performance.now();
      return null;
    }), LEAVE_GRACE_MS);
  }

  return (
    <>
      <button
        aria-describedby={open ? tipId : undefined}
        aria-expanded={open}
        className="ui-infotip"
        onBlur={close}
        onClick={() => (mode === "pinned" ? close() : show("pinned"))}
        onFocus={() => { if (!open) show("focus"); }}
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse" || open) return;
          clearTimeout(timer.current);
          if (performance.now() - lastClosedAt < WARM_WINDOW_MS) show("hover");
          else timer.current = setTimeout(() => show("hover"), OPEN_DELAY_MS);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== "mouse") return;
          if (mode === "hover") scheduleClose();
          else clearTimeout(timer.current);
        }}
        ref={triggerRef}
        type="button"
      >
        <Info aria-hidden size={14} strokeWidth={2} />
        {/* Nome por texto oculto, não por aria-label: getByLabelText e leitores não confundem o ícone com o campo. */}
        <span className="ui-visually-hidden">Mais sobre: {label}</span>
      </button>
      {open && createPortal(
        <div
          className="ui-infotip-bubble"
          data-instant={instant || undefined}
          data-side={placement?.side ?? "top"}
          id={tipId}
          onPointerEnter={() => clearTimeout(timer.current)}
          onPointerLeave={(event) => { if (event.pointerType === "mouse" && mode === "hover") scheduleClose(); }}
          ref={bubbleRef}
          role="tooltip"
          style={placement ? { left: placement.left, top: placement.top } : { visibility: "hidden", left: 0, top: 0 }}
        >
          {children}
        </div>,
        document.body
      )}
    </>
  );
}
