import { useEffect, useState } from "react";
import { classifyFailure } from "../blockchain/errors";
import type { RequestOptions } from "./api";
import { useSession } from "./session";

type Params = NonNullable<RequestOptions["params"]>;

/** Carrega uma lista da API ao montar e quando os parâmetros mudam; `reload` repete a consulta. */
export function useApiData<T>(path: string, params?: Params) {
  const { api } = useSession();
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: "", loading: true });
  const [version, setVersion] = useState(0);
  const key = JSON.stringify(params ?? {});

  useEffect(() => {
    let cancelled = false;
    setState((current) => ({ ...current, loading: true, error: "" }));
    api.get<T>(path, { params })
      .then((data) => { if (!cancelled) setState({ data, error: "", loading: false }); })
      .catch((error) => { if (!cancelled) setState((current) => ({ data: current.data, error: classifyFailure(error).message, loading: false })); });
    return () => { cancelled = true; };
    // `params` entra por `key`: um objeto novo a cada render não pode disparar nova consulta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, path, key, version]);

  return { ...state, reload: () => setVersion((current) => current + 1) };
}
