/** Moldura do conteúdo que vai chegar. O texto oculto mantém o aviso de "carregando" para leitor de tela. */
export function Skeleton({ lines = 3, label = "Carregando…" }: { lines?: number; label?: string }) {
  return (
    <div aria-busy="true" className="ui-skeleton" role="status">
      <span className="ui-visually-hidden">{label}</span>
      {Array.from({ length: lines }, (_, index) => (
        <div aria-hidden className="ui-skeleton-line" key={index} />
      ))}
    </div>
  );
}
