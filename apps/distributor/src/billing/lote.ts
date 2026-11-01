import type { Address, Hash } from "viem";
import type { Cobranca, Leitura } from "@tcc/types/src/index";
import { somarMeses, idMes, mesDe, inicioMes, type ChaveMes } from "@tcc/ui";
import { classificarFalha, type FalhaClassificada } from "../blockchain/erros";
import { idCobrancaCriada, type VisaoMedidor, type EscritaRegistro, type FaseEscrita, type ResultadoEscrita } from "../blockchain/registro";

export type Inelegibilidade =
  | "sem-cliente"
  | "sem-tarifa"
  | "leituras-insuficientes"
  | "sem-leitura-no-mes"
  | "contador-diminuiu"
  | "consumo-zero"
  | "ja-cobrada";

export const rotulosInelegibilidade: Record<Inelegibilidade, string> = {
  "sem-cliente": "Sem cliente associado",
  "sem-tarifa": "Tarifa não configurada",
  "leituras-insuficientes": "Sem leitura nova",
  "sem-leitura-no-mes": "Sem leitura no mês",
  "contador-diminuiu": "Contador diminuiu",
  "consumo-zero": "Consumo zero",
  "ja-cobrada": "Período já cobrado"
};

export type AvisoCobranca = "inativo" | "violacao";

export const rotulosAlerta: Record<AvisoCobranca, string> = { inativo: "Medidor inativo", violacao: "Violação registrada" };

// O latch de violacao não volta: leitura final marcada = violação registrada durante ou antes do período cobrado.
export function cobrancaComViolacao(cobranca: Pick<Cobranca, "idMedidor" | "indiceLeituraFinal">, medidores: readonly Pick<VisaoMedidor, "medidor" | "leituras">[]): boolean {
  return medidores.find(({ medidor }) => medidor.id === cobranca.idMedidor)?.leituras[Number(cobranca.indiceLeituraFinal)]?.violacaoDetectada === true;
}

export interface PlanoCobranca {
  idMedidor: bigint;
  cliente: Address | null;
  indiceInicial: bigint;
  indiceFinal: bigint;
  // Mês de referência pedido (null = até a leitura mais recente).
  mes: ChaveMes | null;
  comeco: Leitura | null;
  fim: Leitura | null;
  consumoWh: bigint | null;
  // Estimativa com a tarifa vigente; o valor oficial é o gravado pelo contrato em CobrancaCriada.
  valorEstimadoWei: bigint | null;
  elegivel: boolean;
  motivo?: Inelegibilidade;
  alertas: AvisoCobranca[];
}

// Próximo período não faturado: da leitura final da última cobrança do medidor (ou da leitura de entrada do cliente
// atual, se for posterior) até a leitura mais recente ou, com `month`, até a última leitura dentro do mês de
// referência (fuso America/Sao_Paulo). Consumo de antes da entrada do cliente não é cobrado dele.
// Não recalcula a cobrança: só antecipa os reverts de criarCobranca para não pedir assinaturas inúteis.
export function planejarProximaCobranca(visao: VisaoMedidor, cobrancas: readonly Cobranca[], tarifaWeiPorWh: bigint, mes: ChaveMes | null = null): PlanoCobranca {
  // Cobranças canceladas liberaram o intervalo on-chain: não contam para o próximo período nem para "já faturado".
  const cobrancasMedidor = cobrancas.filter((cobranca) => cobranca.idMedidor === visao.medidor.id && !cobranca.cancelada);
  const indiceInicial = cobrancasMedidor.reduce((maximo, cobranca) => (cobranca.indiceLeituraFinal > maximo ? cobranca.indiceLeituraFinal : maximo), visao.indiceLeituraEntradaCliente);
  const ultimoIndice = mes ? ultimoIndiceLeituraNoMes(visao.leituras, mes) : visao.leituras.length - 1;
  const indiceFinal = BigInt(Math.max(0, ultimoIndice));
  const comeco = visao.leituras[Number(indiceInicial)] ?? null;
  const fim = ultimoIndice >= 0 ? visao.leituras[ultimoIndice] : null;
  const alertas: AvisoCobranca[] = [];
  if (!visao.medidor.ativo) alertas.push("inativo");
  if (fim?.violacaoDetectada) alertas.push("violacao");

  const base = { idMedidor: visao.medidor.id, cliente: visao.cliente, indiceInicial, indiceFinal, mes, comeco, fim, alertas };
  const inelegivel = (motivo: Inelegibilidade, consumoWh: bigint | null = null): PlanoCobranca =>
    ({ ...base, consumoWh, valorEstimadoWei: null, elegivel: false, motivo });

  if (!visao.cliente) return inelegivel("sem-cliente");
  if (tarifaWeiPorWh === 0n) return inelegivel("sem-tarifa");
  if (mes && !fim) return inelegivel("sem-leitura-no-mes");
  if (!comeco || !fim || indiceFinal <= indiceInicial) return inelegivel("leituras-insuficientes");
  if (fim.energiaWh < comeco.energiaWh) return inelegivel("contador-diminuiu");
  const consumoWh = fim.energiaWh - comeco.energiaWh;
  if (consumoWh === 0n) return inelegivel("consumo-zero", 0n);
  if (cobrancasMedidor.some((cobranca) => cobranca.indiceLeituraInicial === indiceInicial && cobranca.indiceLeituraFinal === indiceFinal)) {
    return inelegivel("ja-cobrada", consumoWh);
  }
  return { ...base, consumoWh, valorEstimadoWei: consumoWh * tarifaWeiPorWh, elegivel: true };
}

function ultimoIndiceLeituraNoMes(leituras: readonly Leitura[], mes: ChaveMes): number {
  const de = inicioMes(mes);
  const ate = inicioMes(somarMeses(mes, 1));
  for (let indice = leituras.length - 1; indice >= 0; indice -= 1) {
    if (leituras[indice].timestamp >= de && leituras[indice].timestamp < ate) return indice;
  }
  return -1;
}

// Meses com ao menos uma leitura, do mais recente ao mais antigo.
export function opcoesMesReferencia(medidores: readonly VisaoMedidor[]): ChaveMes[] {
  const meses = new Map<string, ChaveMes>();
  for (const visao of medidores) for (const leitura of visao.leituras) {
    const chave = mesDe(leitura.timestamp);
    meses.set(idMes(chave), chave);
  }
  return [...meses.entries()].sort(([a], [b]) => (a < b ? 1 : -1)).map(([, chave]) => chave);
}

// Mês mais recente em que algum medidor tem período elegível; sem nenhum, o mês mais recente com leitura.
export function mesReferenciaPadrao(medidores: readonly VisaoMedidor[], cobrancas: readonly Cobranca[], tarifaWeiPorWh: bigint): ChaveMes | null {
  const opcoes = opcoesMesReferencia(medidores);
  return opcoes.find((mes) => medidores.some((visao) => planejarProximaCobranca(visao, cobrancas, tarifaWeiPorWh, mes).elegivel)) ?? opcoes[0] ?? null;
}

export type EstadoItem =
  | { estado: "na_fila" }
  | { estado: "rodando"; fase: FaseEscrita["fase"]; hash?: Hash }
  | { estado: "confirmada"; hash: Hash; idCobranca: bigint }
  | { estado: "ja-cobrada"; nota: string }
  | { estado: "falhou"; falha: FalhaClassificada }
  | { estado: "cancelada" };

export interface ItemLote {
  plano: PlanoCobranca;
  status: EstadoItem;
}

export function chaveLote(plano: Pick<PlanoCobranca, "idMedidor">): string {
  return plano.idMedidor.toString();
}

export function isRepetivel(item: ItemLote): boolean {
  return item.status.estado === "cancelada" || (item.status.estado === "falhou" && item.status.falha.recuperavel);
}

export interface ResumoLote {
  total: number;
  confirmada: number;
  jaCobrado: number;
  recuperavel: number;
  definitivo: number;
  pendente: number;
}

export function resumirLote(itens: readonly ItemLote[]): ResumoLote {
  const resumo: ResumoLote = { total: itens.length, confirmada: 0, jaCobrado: 0, recuperavel: 0, definitivo: 0, pendente: 0 };
  for (const item of itens) {
    if (item.status.estado === "confirmada") resumo.confirmada += 1;
    else if (item.status.estado === "ja-cobrada") resumo.jaCobrado += 1;
    else if (isRepetivel(item)) resumo.recuperavel += 1;
    else if (item.status.estado === "falhou") resumo.definitivo += 1;
    else resumo.pendente += 1;
  }
  return resumo;
}

export interface DependenciasLote {
  vencimento: bigint;
  enviar: (acao: EscritaRegistro, onFase: (fase: FaseEscrita) => void) => Promise<ResultadoEscrita>;
  encontrarRecibo: (hash: Hash) => Promise<ResultadoEscrita["recibo"] | null>;
  onItem: (chave: string, status: EstadoItem) => void;
  // Permite ao operador interromper os itens restantes; o item em andamento termina normalmente.
  deveContinuar?: () => boolean;
}

// Uma transação independente por medidor, em série (uma aprovação de carteira por vez, sem simular atomicidade).
// A falha de um item é registrada nele e o lote segue para o próximo.
export async function executarLote(itens: readonly ItemLote[], dependencias: DependenciasLote): Promise<ItemLote[]> {
  const resultados = itens.map((item) => ({ ...item }));
  for (const item of resultados) {
    if (item.status.estado !== "na_fila") continue;
    const chave = chaveLote(item.plano);
    const set = (status: EstadoItem) => {
      item.status = status;
      dependencias.onItem(chave, status);
    };
    if (dependencias.deveContinuar && !dependencias.deveContinuar()) {
      set({ estado: "cancelada" });
      continue;
    }
    try {
      const resultado = await dependencias.enviar(
        { functionName: "criarCobranca", args: [item.plano.idMedidor, item.plano.indiceInicial, item.plano.indiceFinal, dependencias.vencimento] },
        (fase) => set({ estado: "rodando", fase: fase.fase, ...("hash" in fase ? { hash: fase.hash } : {}) })
      );
      set({ estado: "confirmada", hash: resultado.hash, idCobranca: idCobrancaCriada(resultado.recibo) });
    } catch (erro) {
      const falha = classificarFalha(erro);
      set(falha.nomeErro === "CobrancaJaExiste"
        ? { estado: "ja-cobrada", nota: "Este período já foi cobrado." }
        : { estado: "falhou", falha });
    }
  }
  return resultados;
}

// Prepara a repetição apenas dos itens recuperáveis, reavaliando a elegibilidade com dados recém-lidos.
// Itens com resultado desconhecido só voltam à fila se o hash anterior comprovadamente não entrou.
export async function prepararNovaTentativa(
  itens: readonly ItemLote[],
  recente: { medidores: readonly VisaoMedidor[]; cobrancas: readonly Cobranca[]; tarifaWeiPorWh: bigint },
  encontrarRecibo: DependenciasLote["encontrarRecibo"]
): Promise<ItemLote[]> {
  return Promise.all(itens.map(async (item): Promise<ItemLote> => {
    if (!isRepetivel(item)) return item;
    const { plano } = item;
    const mesmaCobranca = recente.cobrancas.find((cobranca) => !cobranca.cancelada &&
      cobranca.idMedidor === plano.idMedidor && cobranca.indiceLeituraInicial === plano.indiceInicial && cobranca.indiceLeituraFinal === plano.indiceFinal);
    if (mesmaCobranca) {
      return { plano, status: { estado: "ja-cobrada", nota: `Cobrança #${mesmaCobranca.id} já existe para este período.` } };
    }
    if (item.status.estado === "falhou" && item.status.falha.tipo === "resultado-desconhecido" && item.status.falha.hash) {
      const recibo = await encontrarRecibo(item.status.falha.hash);
      if (recibo === null) return item; // ainda sem resposta do nó: reenviar poderia duplicar
    }
    const visao = recente.medidores.find((entrada) => entrada.medidor.id === plano.idMedidor);
    const replanejado = visao ? planejarProximaCobranca(visao, recente.cobrancas, recente.tarifaWeiPorWh, item.plano.mes) : null;
    if (!replanejado?.elegivel || replanejado.indiceInicial !== plano.indiceInicial || replanejado.indiceFinal !== plano.indiceFinal) {
      return {
        plano,
        status: {
          estado: "falhou",
          falha: {
            tipo: "outro",
            recuperavel: false,
            mensagem: replanejado?.motivo
              ? `Não é mais elegível: ${rotulosInelegibilidade[replanejado.motivo]}.`
              : "O período elegível mudou desde a prévia; revise e gere um novo lote."
          }
        }
      };
    }
    return { plano: replanejado, status: { estado: "na_fila" } };
  }));
}
