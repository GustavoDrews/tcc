/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_URL_RPC_ANVIL?: string;
  readonly VITE_ENDERECO_REGISTRO_ENERGIA?: string;
  readonly VITE_INTEGRACAO_CLIENTE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
