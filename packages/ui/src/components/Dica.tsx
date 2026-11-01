import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";

const ATRASO_ABERTURA_MS = 300;
// Pouco depois de fechar uma dica, a vizinha abre sem atraso e sem animação: quem lê uma costuma ler a próxima.
const JANELA_AQUECIMENTO_MS = 400;
// Tempo para o ponteiro ir do ícone até o balão sem a dica fechar (o conteúdo precisa poder ser sobrevoado).
const TOLERANCIA_SAIDA_MS = 120;
const BORDA = 8;
const ESPACO = 6;

let ultimoFechamentoEm = -Infinity;
let fecharAtivo: (() => void) | null = null;

export interface PosicaoDica { top: number; left: number; lado: "acima" | "abaixo" }

/** Acima do ícone por padrão, abaixo se não couber; sempre dentro da viewport com 8 px de margem. */
export function posicionarDica(
  ancora: { top: number; bottom: number; left: number; width: number },
  tamanho: { width: number; height: number },
  viewport: { width: number; height: number }
): PosicaoDica {
  const centralizado = ancora.left + ancora.width / 2 - tamanho.width / 2;
  const left = Math.max(BORDA, Math.min(centralizado, viewport.width - tamanho.width - BORDA));
  const espacoAcima = ancora.top - ESPACO - BORDA;
  const espacoAbaixo = viewport.height - ancora.bottom - ESPACO - BORDA;
  const lado = tamanho.height <= espacoAcima || espacoAcima >= espacoAbaixo ? "acima" : "abaixo";
  const topo = lado === "acima" ? Math.max(BORDA, ancora.top - ESPACO - tamanho.height) : ancora.bottom + ESPACO;
  return { top: topo, left, lado };
}

type Modo = "passagem" | "foco" | "fixada";

/**
 * Ícone de ajuda com uma explicação curta. Abre ao passar o mouse (com atraso), ao focar pelo teclado e ao tocar;
 * fecha com Esc, clique fora, saída do foco ou novo toque. Só texto: nada interativo dentro do balão.
 */
export function Dica({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  const idBalao = useId();
  const gatilhoRef = useRef<HTMLButtonElement>(null);
  const balaoRef = useRef<HTMLDivElement>(null);
  const temporizador = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [modo, setModo] = useState<Modo | null>(null);
  const [instante, setInstante] = useState(false);
  const [posicao, setPosicao] = useState<PosicaoDica | null>(null);
  const aberto = modo !== null;

  function fechar() {
    clearTimeout(temporizador.current);
    setModo((atual) => {
      if (atual !== null) ultimoFechamentoEm = performance.now();
      return null;
    });
  }
  const fecharRef = useRef(fechar);
  fecharRef.current = fechar;

  function mostrar(proximo: Modo) {
    clearTimeout(temporizador.current);
    if (fecharAtivo && fecharAtivo !== fecharProprio) fecharAtivo();
    fecharAtivo = fecharProprio;
    setInstante(performance.now() - ultimoFechamentoEm < JANELA_AQUECIMENTO_MS);
    setModo(proximo);
  }
  // Identidade estável para comparar com fecharAtivo entre renderizações.
  const fecharProprioRef = useRef(() => fecharRef.current());
  const fecharProprio = fecharProprioRef.current;

  useEffect(() => () => {
    clearTimeout(temporizador.current);
    if (fecharAtivo === fecharProprio) fecharAtivo = null;
  }, [fecharProprio]);

  useEffect(() => {
    if (!aberto) {
      setPosicao(null);
      return;
    }
    // Captura: a dica fecha antes que o Esc chegue ao diálogo que a contém.
    function onKeyDown(evento: KeyboardEvent) {
      if (evento.key !== "Escape") return;
      evento.stopPropagation();
      evento.preventDefault();
      fecharRef.current();
    }
    function onPointerDown(evento: PointerEvent) {
      const alvo = evento.target as Node;
      if (gatilhoRef.current?.contains(alvo) || balaoRef.current?.contains(alvo)) return;
      fecharRef.current();
    }
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [aberto]);

  useLayoutEffect(() => {
    if (!aberto) return;
    function posicionar() {
      const gatilho = gatilhoRef.current;
      const bolha = balaoRef.current;
      if (!gatilho || !bolha) return;
      setPosicao(posicionarDica(
        gatilho.getBoundingClientRect(),
        { width: bolha.offsetWidth, height: bolha.offsetHeight },
        { width: document.documentElement.clientWidth || window.innerWidth, height: window.innerHeight }
      ));
    }
    posicionar();
    window.addEventListener("resize", posicionar);
    window.addEventListener("scroll", posicionar, true);
    return () => {
      window.removeEventListener("resize", posicionar);
      window.removeEventListener("scroll", posicionar, true);
    };
  }, [aberto]);

  function agendarFechamento() {
    clearTimeout(temporizador.current);
    temporizador.current = setTimeout(() => setModo((atual) => {
      if (atual !== "passagem") return atual;
      ultimoFechamentoEm = performance.now();
      return null;
    }), TOLERANCIA_SAIDA_MS);
  }

  return (
    <>
      <button
        aria-describedby={aberto ? idBalao : undefined}
        aria-expanded={aberto}
        className="ui-infodica"
        onBlur={fechar}
        onClick={() => (modo === "fixada" ? fechar() : mostrar("fixada"))}
        onFocus={() => { if (!aberto) mostrar("foco"); }}
        onPointerEnter={(evento) => {
          if (evento.pointerType !== "mouse" || aberto) return;
          clearTimeout(temporizador.current);
          if (performance.now() - ultimoFechamentoEm < JANELA_AQUECIMENTO_MS) mostrar("passagem");
          else temporizador.current = setTimeout(() => mostrar("passagem"), ATRASO_ABERTURA_MS);
        }}
        onPointerLeave={(evento) => {
          if (evento.pointerType !== "mouse") return;
          if (modo === "passagem") agendarFechamento();
          else clearTimeout(temporizador.current);
        }}
        ref={gatilhoRef}
        type="button"
      >
        <Info aria-hidden size={14} strokeWidth={2} />
        {/* Nome por texto oculto, não por aria-label: getByLabelText e leitores não confundem o ícone com o campo. */}
        <span className="ui-visualmente-oculto">Mais sobre: {rotulo}</span>
      </button>
      {aberto && createPortal(
        <div
          className="ui-infodica-balao"
          data-instantaneo={instante || undefined}
          data-lado={posicao?.lado ?? "acima"}
          id={idBalao}
          onPointerEnter={() => clearTimeout(temporizador.current)}
          onPointerLeave={(evento) => { if (evento.pointerType === "mouse" && modo === "passagem") agendarFechamento(); }}
          ref={balaoRef}
          role="tooltip"
          style={posicao ? { left: posicao.left, top: posicao.top } : { visibility: "hidden", left: 0, top: 0 }}
        >
          {children}
        </div>,
        document.body
      )}
    </>
  );
}
