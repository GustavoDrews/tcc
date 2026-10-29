// Cliente HTTP da API da distribuidora. Mesma origem (o proxy `/api` do dApp), cookie de sessão HttpOnly e token CSRF
// no cabeçalho das escritas. Nada de token em localStorage.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
    readonly requestId?: string
  ) {
    super(message);
    this.name = "ApiError";
  }

  /** Nome do erro do contrato quando a API recusou por regra on-chain (por exemplo `DeviceAlreadyRegistered`). */
  get contractError(): string | undefined {
    const value = this.details?.contractError;
    return typeof value === "string" ? value : undefined;
  }
}

export interface ApiReply<T> {
  status: number;
  data: T;
}

export interface RequestOptions {
  body?: unknown;
  params?: Record<string, string | number | boolean | undefined>;
  idempotencyKey?: string;
  // Login e verificação de sessão tratam o 401 por conta própria.
  handleUnauthenticated?: boolean;
  signal?: AbortSignal;
}

export interface ApiClient {
  request<T>(method: string, path: string, options?: RequestOptions): Promise<ApiReply<T>>;
  get<T>(path: string, options?: RequestOptions): Promise<T>;
  post<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T>;
  put<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T>;
  patch<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T>;
  delete<T>(path: string, options?: RequestOptions): Promise<T>;
}

interface ClientConfig {
  baseUrl: string;
  getCsrfToken: () => string | null;
  onUnauthenticated: () => void;
  fetchImpl?: typeof fetch;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

async function readError(response: Response): Promise<ApiError> {
  let body: { error?: { code?: string; message?: string; details?: unknown; requestId?: string } } | null = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const error = body?.error;
  const details = error?.details && typeof error.details === "object" && !Array.isArray(error.details)
    ? (error.details as Record<string, unknown>)
    : Array.isArray(error?.details) ? { problems: error?.details } : undefined;
  return new ApiError(
    response.status,
    error?.code ?? "http_error",
    error?.message ?? "A requisição não foi atendida.",
    details,
    error?.requestId
  );
}

export function createApiClient(config: ClientConfig): ApiClient {
  const request = async <T,>(method: string, path: string, options: RequestOptions = {}): Promise<ApiReply<T>> => {
    const fetchImpl = config.fetchImpl ?? fetch;
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options.params ?? {})) {
      if (value !== undefined) query.set(key, String(value));
    }
    const url = `${config.baseUrl}${path}${query.size ? `?${query}` : ""}`;
    const headers: Record<string, string> = { Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const csrf = config.getCsrfToken();
    if (!SAFE_METHODS.has(method) && csrf) headers["X-CSRF-Token"] = csrf;
    if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        credentials: "same-origin",
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new ApiError(0, "network_error", "Não foi possível falar com o servidor. Verifique a conexão e tente de novo.");
    }

    if (!response.ok) {
      const error = await readError(response);
      if (response.status === 401 && options.handleUnauthenticated !== false) config.onUnauthenticated();
      throw error;
    }
    if (response.status === 204) return { status: 204, data: undefined as T };
    return { status: response.status, data: (await response.json()) as T };
  };

  return {
    request,
    get: async <T,>(path: string, options?: RequestOptions) => (await request<T>("GET", path, options)).data,
    post: async <T,>(path: string, body?: unknown, options?: RequestOptions) =>
      (await request<T>("POST", path, { ...options, body })).data,
    put: async <T,>(path: string, body?: unknown, options?: RequestOptions) =>
      (await request<T>("PUT", path, { ...options, body })).data,
    patch: async <T,>(path: string, body?: unknown, options?: RequestOptions) =>
      (await request<T>("PATCH", path, { ...options, body })).data,
    delete: async <T,>(path: string, options?: RequestOptions) => (await request<T>("DELETE", path, options)).data
  };
}
