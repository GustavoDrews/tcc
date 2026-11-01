import type { ReactNode } from "react";
import type { Cobranca } from "@tcc/types/src/index";
import { CircleAlert, CircleCheck } from "lucide-react";
import { Selo, EquivalenteBrl, Botao, EstadoVazio, Metrica, CabecalhoPagina, Secao, Esqueleto, estadoCobranca, formatarValor, isCobrancaEmAberto, agoraSegundos, plural } from "@tcc/ui";
import type { VisaoMedidor, RetratoRegistro } from "../blockchain/registro";
import { explicacoesPendencia, estadoMedidor, resumoEstado } from "../meters/estadoMedidor";

interface PainelProps {
  medidores: VisaoMedidor[];
  cobrancas: Cobranca[];
  retrato: RetratoRegistro | null;
  carregando: boolean;
  onNavegar: (pagina: "medidores" | "cobrancas") => void;
}

export function Painel({ medidores, cobrancas, retrato, carregando, onNavegar }: PainelProps) {
  const estados = medidores.map((visao) => ({ visao, status: estadoMedidor(visao) }));
  const operacional = estados.filter(({ status }) => status.operacional).length;
  const atencao = estados.filter(({ status }) => !status.operacional || status.violacao);
  const agora = agoraSegundos();
  // Canceladas não são pendência nem receita; continuam só no histórico da página de cobranças.
  const pendente = cobrancas.filter(isCobrancaEmAberto);
  const vencida = pendente.filter((cobranca) => estadoCobranca(cobranca, agora) === "vencida");
  const pendenteWei = pendente.reduce((total, cobranca) => total + cobranca.valorWei, 0n);
  const paga = cobrancas.filter((cobranca) => cobranca.paga);
  const pagoWei = paga.reduce((total, cobranca) => total + cobranca.valorWei, 0n);

  // Enquanto carrega, o valor vira uma barra; sem dados e sem carga em andamento (falha), vira "—".
  const traco = <span aria-hidden>—</span>;
  const esperar = <span aria-hidden className="ui-esqueleto-linha ui-esqueleto-emlinha" />;
  const mostrar = (valor: ReactNode) => (carregando ? esperar : retrato ? valor : traco);
  const falhou = !carregando && !retrato;

  return (
    <>
      <CabecalhoPagina title="Visão geral" descricao="Medidores que precisam de ação, cobranças em aberto e tarifa vigente." />
      <Secao
        acoes={<Botao onClick={() => onNavegar("medidores")} size="sm" variante="fantasma">Ver medidores</Botao>}
        descricao="Medidores que não aceitam leituras hoje ou que registraram violação."
        title="Requer atenção"
      >
        {carregando && !retrato ? (
          <Esqueleto rotulo="Carregando medidores…" linhasTexto={3} />
        ) : falhou ? (
          <EstadoVazio icone={<CircleAlert size={20} />} title="Não foi possível carregar os medidores" tom="erro">Tente novamente pelo aviso no topo da página ou atualize os dados.</EstadoVazio>
        ) : atencao.length === 0 ? (
          <EstadoVazio icone={<CircleCheck size={20} />} title={medidores.length ? "Todos os medidores estão operacionais" : "Nenhum medidor registrado"}>
            {medidores.length ? "Nenhum medidor inativo, aguardando ativação ou com violação." : "Cadastre o primeiro medidor na tela Medidores."}
          </EstadoVazio>
        ) : (
          <ul className="atencao-lista">
            {atencao.map(({ visao, status }) => {
              const resumo = resumoEstado(status);
              return (
                <li key={visao.medidor.id.toString()}>
                  <strong>Medidor #{visao.medidor.id.toString()}</strong>
                  <Selo tom={resumo.tom}>{resumo.rotulo}</Selo>
                  <span className="ui-apagado">{status.pendencias.map((pendencia) => explicacoesPendencia[pendencia]).join(" ") || "Violação registrada. O alerta permanece até a regularização."}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Secao>

      <div className="metrica-faixa">
        <Metrica info="Ativos e com a chave de assinatura registrada: as leituras deles são aceitas." rotulo="Medidores operacionais" value={mostrar(`${operacional} de ${medidores.length}`)} dica="Leituras aceitas" />
        <Metrica info="Inativo: desativado, recusa leituras. Aguardando ativação: o dispositivo ainda não registrou a chave. Violação: o medidor avisou adulteração e precisa de vistoria." rotulo="Requerem atenção" tom={atencao.length ? "alerta" : undefined} value={mostrar(atencao.length)} dica="Inativo, aguardando ativação ou com violação" />
        <Metrica rotulo="Cobranças em aberto" value={mostrar(pendente.length)} dica={<>{formatarValor(pendenteWei)}{vencida.length ? ` · ${plural(vencida.length, "vencida", "vencidas")}` : ""}{!carregando && <EquivalenteBrl valorWei={pendenteWei} />}</>} tom={vencida.length ? "perigo" : undefined} />
        <Metrica rotulo="Recebido" value={mostrar(formatarValor(pagoWei))} dica={<>{plural(paga.length, "cobrança paga", "cobranças pagas")}{!carregando && <EquivalenteBrl valorWei={pagoWei} />}</>} />
        <Metrica info="Preço por Wh em wei, a menor fração do ETH (1 ETH = 10¹⁸ wei). Vale para as próximas cobranças; as já emitidas não mudam." rotulo="Tarifa vigente" value={mostrar(retrato ? retrato.tarifaWeiPorWh.toLocaleString("pt-BR") : "")} dica="wei/Wh" />
      </div>
    </>
  );
}
