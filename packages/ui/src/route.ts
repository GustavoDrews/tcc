import { useCallback, useEffect, useState, type MouseEvent } from "react";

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
