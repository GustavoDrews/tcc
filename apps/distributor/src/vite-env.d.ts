/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_URL_RPC_ANVIL?: string;
  readonly VITE_ENDERECO_REGISTRO_ENERGIA?: string;
  readonly VITE_INTEGRACAO_DISTRIBUIDORA?: string;
  // Base da API da distribuidora (mesma origem, via proxy). Padrão: /api.
  readonly VITE_URL_BASE_API?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
