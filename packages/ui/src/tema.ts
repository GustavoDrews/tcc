// Tema claro/escuro dos dApps. O valor fica em `data-tema` no <html>; o script inline de cada index.html
// aplica a preferência salva antes da primeira pintura (mesma chave), evitando piscar o tema errado.
export type Tema = "claro" | "escuro";

export const CHAVE_TEMA = "lumen-tema";

/** Preferência salva; sem preferência (ou armazenamento indisponível) o produto começa no tema claro. */
export function lerTemaSalvo(armazenamento: Pick<Storage, "getItem"> | undefined = armazenamentoSeguro()): Tema {
  try {
    return armazenamento?.getItem(CHAVE_TEMA) === "escuro" ? "escuro" : "claro";
  } catch {
    return "claro";
  }
}

export function aplicarTema(tema: Tema, root: HTMLElement = document.documentElement): void {
  root.dataset.tema = tema;
  // A barra do navegador no celular acompanha o fundo do tema ativo.
  const fundo = getComputedStyle(root).getPropertyValue("--fundo").trim();
  if (fundo) root.ownerDocument.querySelector('meta[name="theme-color"]')?.setAttribute("conteudo", fundo);
}

export function salvarTema(tema: Tema, armazenamento: Pick<Storage, "setItem"> | undefined = armazenamentoSeguro()): void {
  try {
    armazenamento?.setItem(CHAVE_TEMA, tema);
  } catch {
    // Navegação privada/armazenamento bloqueado: o tema vale só para esta sessão.
  }
}

function armazenamentoSeguro(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
