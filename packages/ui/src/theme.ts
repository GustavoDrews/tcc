// Tema claro/escuro dos dApps. O valor fica em `data-theme` no <html>; o script inline de cada index.html
// aplica a preferência salva antes da primeira pintura (mesma chave), evitando piscar o tema errado.
export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "lumen-theme";

/** Preferência salva; sem preferência (ou storage indisponível) o produto começa no tema claro. */
export function readStoredTheme(storage: Pick<Storage, "getItem"> | undefined = safeStorage()): Theme {
  try {
    return storage?.getItem(THEME_STORAGE_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement): void {
  root.dataset.theme = theme;
  // A barra do navegador no celular acompanha o fundo do tema ativo.
  const background = getComputedStyle(root).getPropertyValue("--bg").trim();
  if (background) root.ownerDocument.querySelector('meta[name="theme-color"]')?.setAttribute("content", background);
}

export function storeTheme(theme: Theme, storage: Pick<Storage, "setItem"> | undefined = safeStorage()): void {
  try {
    storage?.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Navegação privada/armazenamento bloqueado: o tema vale só para esta sessão.
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
