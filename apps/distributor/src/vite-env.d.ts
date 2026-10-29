/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ANVIL_RPC_URL?: string;
  readonly VITE_ENERGY_REGISTRY_ADDRESS?: string;
  readonly VITE_DISTRIBUTOR_INTEGRATION?: string;
  // Base da API da distribuidora (mesma origem, via proxy). Padrão: /api.
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
