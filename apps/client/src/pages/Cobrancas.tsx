import type { Cobranca } from "@tcc/types/src/index";
import { FileText, Receipt } from "lucide-react";
import {
  Selo,
  EquivalenteBrl,
  Botao,
  TabelaDados,
  EstadoVazio,
  CabecalhoPagina,
  Secao,
  estadoCobranca,
  rotulosEstadoCobranca,
  formatarDia,
  formatarEth,
  formatarValor,
  formatarKwh,
  formatarMesReferencia,
  agoraSegundos,
  decimalCsv,
  formatarData,
  type Coluna,
  type ExportacaoCsv
} from "@tcc/ui";
import { cobrancaComViolacao } from "../bills/extrato";
import { podeOferecerPagamento } from "../blockchain/cliente";
import type { VisaoMedidorCliente } from "../blockchain/registro";
import type { CarteiraConectada } from "../blockchain/carteira";

interface CobrancasProps {
  cobrancas: Cobranca[];
  // Leituras dos medidores, para marcar cobranças com violação registrada.
  medidores?: readonly Pick<VisaoMedidorCliente, "medidor" | "leituras">[];
  carteira: CarteiraConectada | null;
  chainId: number;
  pagando: boolean;
  onPagar: (cobranca: Cobranca) => void;
  onExtrato: (cobranca: Cobranca) => void;
}

export function Cobrancas({ cobrancas, medidores = [], carteira, chainId, pagando, onPagar, onExtrato }: CobrancasProps) {
  const agora = agoraSegundos();
  const colunas: Array<Coluna<Cobranca>> = [
    { chave: "id", cabecalho: "Cobrança", renderizar: (cobranca) => <strong>#{cobranca.id.toString()}</strong>, valorOrdenacao: (cobranca) => cobranca.id },
    { chave: "medidor", cabecalho: "Medidor", prioridade: "baixo", renderizar: (cobranca) => `#${cobranca.idMedidor}`, valorOrdenacao: (cobranca) => cobranca.idMedidor },
    { chave: "referencia", cabecalho: "Referência", info: "Mês da leitura que fechou a cobrança. O período exato aparece na segunda via.", renderizar: (cobranca) => <span title={`${formatarDia(cobranca.inicioPeriodo)} – ${formatarDia(cobranca.fimPeriodo)}`}>{formatarMesReferencia(cobranca.fimPeriodo)}</span>, valorOrdenacao: (cobranca) => cobranca.fimPeriodo },
    { chave: "consumo", cabecalho: "Consumo", align: "fim", renderizar: (cobranca) => formatarKwh(cobranca.consumoWh), valorOrdenacao: (cobranca) => cobranca.consumoWh },
    { chave: "valor", cabecalho: "Valor", align: "fim", info: "Consumo do período × tarifa, cobrado em ETH, a moeda deste sistema de demonstração. O valor em reais é só uma referência pela cotação do momento.", renderizar: (cobranca) => <><span title={formatarEth(cobranca.valorWei)}>{formatarValor(cobranca.valorWei)}</span><EquivalenteBrl valorWei={cobranca.valorWei} /></>, valorOrdenacao: (cobranca) => cobranca.valorWei },
    { chave: "vencimento", cabecalho: "Vencimento", renderizar: (cobranca) => formatarDia(cobranca.vencimento), valorOrdenacao: (cobranca) => cobranca.vencimento },
    {
      chave: "situacao",
      cabecalho: "Status",
      info: "Em aberto: aguardando pagamento. Vencida: passou do vencimento sem pagamento. Cancelada: não há valor a pagar. “Violação” indica que o medidor registrou adulteração no período.",
      renderizar: (cobranca) => {
        const estado = rotulosEstadoCobranca[estadoCobranca(cobranca, agora)];
        return (
          <>
            <Selo tom={estado.tom}>{estado.rotulo}</Selo>
            {cobrancaComViolacao(cobranca, medidores) && <> <Selo title="O medidor registrou violação durante este período." tom="perigo">Violação</Selo></>}
          </>
        );
      },
      valorOrdenacao: (cobranca) => estadoCobranca(cobranca, agora)
    },
    {
      chave: "acoes",
      cabecalho: "",
      // Cancelada não tem segunda via nem recibo: não há o que pagar nem comprovar; fica só o registro na tabela.
      renderizar: (cobranca) => cobranca.cancelada ? null : (
        <div className="fileira-acoes">
          <Botao icone={<FileText aria-hidden size={14} />} onClick={() => onExtrato(cobranca)} size="sm" variante="fantasma">{cobranca.paga ? "Recibo" : "Segunda via"}</Botao>
          {!cobranca.paga && (
            <Botao disabled={pagando || !podeOferecerPagamento(cobranca, carteira, chainId)} onClick={() => onPagar(cobranca)} size="sm" variante="primario">
              Pagar
            </Botao>
          )}
        </div>
      )
    }
  ];

  return (
    <>
      <CabecalhoPagina
        descricao="Suas cobranças. O pagamento é feito em ETH, pelo valor exato da cobrança; o valor em R$ é só uma referência."
        title="Cobranças"
      />
      <Secao esvaziar>
        <TabelaDados
          legenda="Minhas cobranças"
          colunas={colunas}
          vazio={<EstadoVazio icone={<Receipt size={20} />} title="Nenhuma cobrança para esta carteira">Quando a distribuidora emitir uma cobrança para a sua carteira, ela aparece aqui.</EstadoVazio>}
          exportarCsv={exportarCobrancas(agora)}
          filtros={[
            {
              rotulo: "Status",
              opcoes: [{ value: "pendente", rotulo: "Em aberto" }, { value: "vencida", rotulo: "Vencidas" }, { value: "paga", rotulo: "Pagas" }, { value: "cancelada", rotulo: "Canceladas" }],
              predicado: (cobranca, valor) => estadoCobranca(cobranca, agora) === valor
            },
            {
              // Meses derivados das cobranças já carregadas, do mais recente ao mais antigo.
              rotulo: "Referência",
              opcoes: [...new Set([...cobrancas].sort((a, b) => (a.fimPeriodo > b.fimPeriodo ? -1 : 1)).map((cobranca) => formatarMesReferencia(cobranca.fimPeriodo)))]
                .map((mes) => ({ value: mes, rotulo: mes })),
              predicado: (cobranca, valor) => formatarMesReferencia(cobranca.fimPeriodo) === valor
            }
          ]}
          ordenacaoInicial={{ chave: "id", direcao: "desc" }}
          chaveLinha={(cobranca) => cobranca.id.toString()}
          linhas={cobrancas}
        />
      </Secao>
      <p className="notarodape">
        A cobrança passa a constar como paga assim que o pagamento é confirmado. Cobranças vencidas continuam podendo ser pagas.
      </p>
    </>
  );
}

// Gerado no navegador com as cobranças já carregadas; não consulta o contrato.
function exportarCobrancas(agora: bigint): ExportacaoCsv<Cobranca> {
  return {
    nomeArquivo: "lumen-minhas-cobrancas",
    colunas: [
      { cabecalho: "Cobrança", value: (cobranca) => cobranca.id },
      { cabecalho: "Medidor", value: (cobranca) => cobranca.idMedidor },
      { cabecalho: "Referência", value: (cobranca) => formatarMesReferencia(cobranca.fimPeriodo) },
      { cabecalho: "Início do período", value: (cobranca) => formatarDia(cobranca.inicioPeriodo) },
      { cabecalho: "Fim do período", value: (cobranca) => formatarDia(cobranca.fimPeriodo) },
      { cabecalho: "Consumo (kWh)", value: (cobranca) => decimalCsv(cobranca.consumoWh, 3) },
      { cabecalho: "Valor (ETH)", value: (cobranca) => decimalCsv(cobranca.valorWei, 18) },
      { cabecalho: "Valor (wei)", value: (cobranca) => cobranca.valorWei },
      { cabecalho: "Vencimento", value: (cobranca) => formatarDia(cobranca.vencimento) },
      { cabecalho: "Status", value: (cobranca) => rotulosEstadoCobranca[estadoCobranca(cobranca, agora)].rotulo },
      { cabecalho: "Pago em", value: (cobranca) => (cobranca.paga ? formatarData(cobranca.pagaEm) : "") }
    ]
  };
}
