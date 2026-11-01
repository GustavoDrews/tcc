import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ErroCotacao, ATUALIZACAO_MS, buscarCotacaoEthBrl, estadoCotacao, type CotacaoEthBrl, type EstadoCotacao } from "./ethBrl";

export interface SituacaoCotacao {
  cotacao: CotacaoEthBrl | null;
  status: EstadoCotacao;
  erro: ErroCotacao | null;
  agoraSegundos: bigint;
}

// Sem provedor (ex.: testes de componente), a conversão aparece como indisponível e o ETH segue intacto.
const ContextoCotacao = createContext<SituacaoCotacao>({ cotacao: null, status: "indisponivel", erro: null, agoraSegundos: 0n });

interface ProvedorCotacaoProps {
  children: ReactNode;
  buscarCotacao?: () => Promise<CotacaoEthBrl>;
  atualizacaoMs?: number;
  agora?: () => number;
}

const buscaPadrao = () => buscarCotacaoEthBrl();
const INTERVALO_ESTADO_MS = 60_000;

// Uma consulta compartilhada por app; falhas mantêm a última cotação válida e só tentam de novo no próximo ciclo.
export function ProvedorCotacao({ children, buscarCotacao = buscaPadrao, atualizacaoMs = ATUALIZACAO_MS, agora = Date.now }: ProvedorCotacaoProps) {
  const [cotacao, setCotacao] = useState<CotacaoEthBrl | null>(null);
  const [erro, setErro] = useState<ErroCotacao | null>(null);
  const [tentado, setTentado] = useState(false);
  const [, setTique] = useState(0);

  useEffect(() => {
    let ativo = true;
    const carregar = () =>
      buscarCotacao()
        .then((recente) => {
          if (!ativo) return;
          // Uma resposta de cache intermediário pode ser mais antiga que a cotação já exibida.
          setCotacao((atual) => (atual && atual.fonteAtualizadaEm > recente.fonteAtualizadaEm ? atual : recente));
          setErro(null);
        })
        .catch((motivo: unknown) => {
          if (ativo) setErro(motivo instanceof ErroCotacao ? motivo : new ErroCotacao("rede", "Falha ao consultar a cotação."));
        })
        .finally(() => { if (ativo) setTentado(true); });
    void carregar();
    const atualizar = setInterval(carregar, atualizacaoMs);
    // Reavalia a idade sem rede, para a cotação virar "desatualizada"/"indisponível" mesmo sem nova resposta.
    const tique = setInterval(() => setTique((valor) => valor + 1), INTERVALO_ESTADO_MS);
    return () => {
      ativo = false;
      clearInterval(atualizar);
      clearInterval(tique);
    };
  }, [buscarCotacao, atualizacaoMs]);

  const agoraSegundos = BigInt(Math.floor(agora() / 1000));
  const status: EstadoCotacao = !tentado && !cotacao ? "carregando" : estadoCotacao(cotacao, agoraSegundos);
  const valor = useMemo(() => ({ cotacao, status, erro, agoraSegundos }), [cotacao, status, erro, agoraSegundos]);
  return <ContextoCotacao.Provider value={valor}>{children}</ContextoCotacao.Provider>;
}

export function useCotacaoEthBrl(): SituacaoCotacao {
  return useContext(ContextoCotacao);
}
