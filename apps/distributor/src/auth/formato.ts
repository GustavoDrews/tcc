/** Data e hora local de um instante ISO 8601 vindo da API. */
export function formatarDataHora(valor: string | null | undefined): string {
  if (!valor) return "—";
  const quando = new Date(valor);
  return Number.isNaN(quando.getTime()) ? "—" : quando.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}
