/** Moldura do conteúdo que vai chegar. O texto oculto mantém o aviso de "carregando" para leitor de tela. */
export function Esqueleto({ linhasTexto = 3, rotulo = "Carregando…" }: { linhasTexto?: number; rotulo?: string }) {
  return (
    <div aria-busy="true" className="ui-esqueleto" role="status">
      <span className="ui-visualmente-oculto">{rotulo}</span>
      {Array.from({ length: linhasTexto }, (_, indice) => (
        <div aria-hidden className="ui-esqueleto-linha" key={indice} />
      ))}
    </div>
  );
}
