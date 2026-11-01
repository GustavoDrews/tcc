import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";

// Tela atual = caminho da URL (History API). Sem roteador: as telas são fixas e não têm parâmetros.
// A rota só escolhe o que renderizar; autorização continua na carteira e no contrato.
const caminhoAtual = () => window.location.pathname.replace(/\/+$/, "") || "/";

/** `caminhos` precisa ser estável (constante de módulo). `pagina === null`: caminho desconhecido. */
export function useRotaCaminho<P extends string>(caminhos: Record<P, string>) {
  const [caminho, setCaminho] = useState(caminhoAtual);

  useEffect(() => {
    const sincronizar = () => setCaminho(caminhoAtual());
    window.addEventListener("popstate", sincronizar);
    return () => window.removeEventListener("popstate", sincronizar);
  }, []);

  const navegar = useCallback((proximo: P) => {
    if (caminhos[proximo] !== caminhoAtual()) window.history.pushState(null, "", caminhos[proximo]);
    setCaminho(caminhos[proximo]);
  }, [caminhos]);

  // Link real (abre em nova aba com Ctrl/meio); clique simples navega sem recarregar.
  const link = (proximo: P) => ({
    href: caminhos[proximo],
    onClick: (evento: MouseEvent<HTMLAnchorElement>) => {
      if (evento.button !== 0 || evento.metaKey || evento.ctrlKey || evento.shiftKey || evento.altKey) return;
      evento.preventDefault();
      navegar(proximo);
    }
  });

  const pagina = (Object.keys(caminhos) as P[]).find((chave) => caminhos[chave] === caminho) ?? null;
  return { pagina, navegar, link };
}

/**
 * A cada troca de tela: título da aba, rolagem ao topo, foco no <h1> (leitor de tela anuncia a nova tela) e
 * entrada em fade do <main>. Na primeira renderização só o título é aplicado, sem mexer em foco nem rolagem.
 */
export function useMolduraPagina(chave: string | null, titulo: string) {
  const primeiro = useRef(true);
  useEffect(() => {
    document.title = titulo;
    if (primeiro.current) {
      primeiro.current = false;
      return;
    }
    document.documentElement.scrollTop = 0;
    const principal = document.querySelector<HTMLElement>("main");
    principal?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    if (principal) {
      principal.classList.remove("ui-pagina-chegada");
      void principal.offsetWidth;
      principal.classList.add("ui-pagina-chegada");
    }
    // O título muda junto com a tela (key); depender só de key evita refocar quando só o texto muda.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave]);
}
