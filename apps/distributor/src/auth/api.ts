// Cliente HTTP da API da distribuidora. Mesma origem (o proxy `/api` do dApp), cookie de sessão HttpOnly e token CSRF
// no cabeçalho das escritas. Nada de token em localStorage.

export class ErroApi extends Error {
  constructor(
    readonly status: number,
    readonly codigo: string,
    mensagem: string,
    readonly detalhes?: Record<string, unknown>,
    readonly idRequisicao?: string
  ) {
    super(mensagem);
    this.name = "ErroApi";
  }

  /** Nome do erro do contrato quando a API recusou por regra on-chain (por exemplo `DispositivoJaRegistrado`). */
  get erroContrato(): string | undefined {
    const valor = this.detalhes?.erroContrato;
    return typeof valor === "string" ? valor : undefined;
  }
}

export interface RespostaApi<T> {
  status: number;
  dados: T;
}

export interface OpcoesRequisicao {
  corpo?: unknown;
  parametros?: Record<string, string | number | boolean | undefined>;
  chaveIdempotencia?: string;
  // Login e verificação de sessão tratam o 401 por conta própria.
  handleNaoAutenticado?: boolean;
  signal?: AbortSignal;
}

export interface ClienteApi {
  requisitar<T>(metodo: string, caminho: string, opcoes?: OpcoesRequisicao): Promise<RespostaApi<T>>;
  get<T>(caminho: string, opcoes?: OpcoesRequisicao): Promise<T>;
  post<T>(caminho: string, corpo?: unknown, opcoes?: OpcoesRequisicao): Promise<T>;
  put<T>(caminho: string, corpo?: unknown, opcoes?: OpcoesRequisicao): Promise<T>;
  patch<T>(caminho: string, corpo?: unknown, opcoes?: OpcoesRequisicao): Promise<T>;
  delete<T>(caminho: string, opcoes?: OpcoesRequisicao): Promise<T>;
}

interface ConfigCliente {
  urlBase: string;
  getTokenCsrf: () => string | null;
  onNaoAutenticado: () => void;
  implementacaoBusca?: typeof fetch;
}

const METODOS_SEGUROS = new Set(["GET", "HEAD", "OPTIONS"]);

async function erroLeitura(resposta: Response): Promise<ErroApi> {
  let corpo: { erro?: { codigo?: string; mensagem?: string; detalhes?: unknown; idRequisicao?: string } } | null = null;
  try {
    corpo = await resposta.json();
  } catch {
    corpo = null;
  }
  const erro = corpo?.erro;
  const detalhes = erro?.detalhes && typeof erro.detalhes === "object" && !Array.isArray(erro.detalhes)
    ? (erro.detalhes as Record<string, unknown>)
    : Array.isArray(erro?.detalhes) ? { problemas: erro?.detalhes } : undefined;
  return new ErroApi(
    resposta.status,
    erro?.codigo ?? "erro_http",
    erro?.mensagem ?? "A requisição não foi atendida.",
    detalhes,
    erro?.idRequisicao
  );
}

export function criarClienteApi(config: ConfigCliente): ClienteApi {
  const requisitar = async <T,>(metodo: string, caminho: string, opcoes: OpcoesRequisicao = {}): Promise<RespostaApi<T>> => {
    const implementacaoBusca = config.implementacaoBusca ?? fetch;
    const consulta = new URLSearchParams();
    for (const [chave, valor] of Object.entries(opcoes.parametros ?? {})) {
      if (valor !== undefined) consulta.set(chave, String(valor));
    }
    const url = `${config.urlBase}${caminho}${consulta.size ? `?${consulta}` : ""}`;
    const cabecalhos: Record<string, string> = { Accept: "application/json" };
    if (opcoes.corpo !== undefined) cabecalhos["Content-Type"] = "application/json";
    const csrf = config.getTokenCsrf();
    if (!METODOS_SEGUROS.has(metodo) && csrf) cabecalhos["X-CSRF-Token"] = csrf;
    if (opcoes.chaveIdempotencia) cabecalhos["Idempotency-Key"] = opcoes.chaveIdempotencia;

    let resposta: Response;
    try {
      resposta = await implementacaoBusca(url, {
        method: metodo,
        headers: cabecalhos,
        credentials: "same-origin",
        body: opcoes.corpo === undefined ? undefined : JSON.stringify(opcoes.corpo),
        signal: opcoes.signal
      });
    } catch (erro) {
      if (erro instanceof DOMException && erro.name === "AbortError") throw erro;
      throw new ErroApi(0, "erro_rede", "Não foi possível falar com o servidor. Verifique a conexão e tente de novo.");
    }

    if (!resposta.ok) {
      const erro = await erroLeitura(resposta);
      if (resposta.status === 401 && opcoes.handleNaoAutenticado !== false) config.onNaoAutenticado();
      throw erro;
    }
    if (resposta.status === 204) return { status: 204, dados: undefined as T };
    return { status: resposta.status, dados: (await resposta.json()) as T };
  };

  return {
    requisitar,
    get: async <T,>(caminho: string, opcoes?: OpcoesRequisicao) => (await requisitar<T>("GET", caminho, opcoes)).dados,
    post: async <T,>(caminho: string, corpo?: unknown, opcoes?: OpcoesRequisicao) =>
      (await requisitar<T>("POST", caminho, { ...opcoes, corpo })).dados,
    put: async <T,>(caminho: string, corpo?: unknown, opcoes?: OpcoesRequisicao) =>
      (await requisitar<T>("PUT", caminho, { ...opcoes, corpo })).dados,
    patch: async <T,>(caminho: string, corpo?: unknown, opcoes?: OpcoesRequisicao) =>
      (await requisitar<T>("PATCH", caminho, { ...opcoes, corpo })).dados,
    delete: async <T,>(caminho: string, opcoes?: OpcoesRequisicao) => (await requisitar<T>("DELETE", caminho, opcoes)).dados
  };
}
