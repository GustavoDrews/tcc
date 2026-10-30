import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";

// Tela atual = caminho da URL (History API). Sem roteador: as telas são fixas e não têm parâmetros.
// A rota só escolhe o que renderizar; autorização continua na carteira e no contrato.
const currentPath = () => window.location.pathname.replace(/\/+$/, "") || "/";

/** `paths` precisa ser estável (constante de módulo). `page === null` = caminho desconhecido. */
export function usePathRoute<P extends string>(paths: Record<P, string>) {
  const [path, setPath] = useState(currentPath);

  useEffect(() => {
    const sync = () => setPath(currentPath());
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  const navigate = useCallback((next: P) => {
    if (paths[next] !== currentPath()) window.history.pushState(null, "", paths[next]);
    setPath(paths[next]);
  }, [paths]);

  // Link real (abre em nova aba com Ctrl/meio); clique simples navega sem recarregar.
  const link = (next: P) => ({
    href: paths[next],
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(next);
    }
  });

  const page = (Object.keys(paths) as P[]).find((key) => paths[key] === path) ?? null;
  return { page, navigate, link };
}

/**
 * A cada troca de tela: título da aba, rolagem ao topo, foco no <h1> (leitor de tela anuncia a nova tela) e
 * entrada em fade do <main>. Na primeira renderização só o título é aplicado, sem mexer em foco nem rolagem.
 */
export function usePageChrome(key: string | null, title: string) {
  const first = useRef(true);
  useEffect(() => {
    document.title = title;
    if (first.current) {
      first.current = false;
      return;
    }
    document.documentElement.scrollTop = 0;
    const main = document.querySelector<HTMLElement>("main");
    main?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    if (main) {
      main.classList.remove("ui-page-enter");
      void main.offsetWidth;
      main.classList.add("ui-page-enter");
    }
    // O título muda junto com a tela (key); depender só de key evita refocar quando só o texto muda.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
