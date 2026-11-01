import { useEffect, useState } from "react";
import { classificarFalha } from "../blockchain/erros";
import type { OpcoesRequisicao } from "./api";
import { useSessao } from "./sessao";

type Parametros = NonNullable<OpcoesRequisicao["parametros"]>;

/** Carrega uma lista da API ao montar e quando os parâmetros mudam; `recarregar` repete a consulta. */
export function useDadosApi<T>(caminho: string, parametros?: Parametros) {
  const { api } = useSessao();
  const [estado, setEstado] = useState<{ dados: T | null; erro: string; carregando: boolean }>({ dados: null, erro: "", carregando: true });
  const [versao, setVersao] = useState(0);
  const chave = JSON.stringify(parametros ?? {});

  useEffect(() => {
    let cancelada = false;
    setEstado((atual) => ({ ...atual, carregando: true, erro: "" }));
    api.get<T>(caminho, { parametros })
      .then((dados) => { if (!cancelada) setEstado({ dados, erro: "", carregando: false }); })
      .catch((erro) => { if (!cancelada) setEstado((atual) => ({ dados: atual.dados, erro: classificarFalha(erro).mensagem, carregando: false })); });
    return () => { cancelada = true; };
    // `parametros` entra por `chave`: um objeto novo a cada render não pode disparar nova consulta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, caminho, chave, versao]);

  return { ...estado, recarregar: () => setVersao((atual) => atual + 1) };
}
