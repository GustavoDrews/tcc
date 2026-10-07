/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ANVIL_RPC_URL?: string;
  readonly VITE_ENERGY_REGISTRY_ADDRESS?: string;
  readonly VITE_DISTRIBUTOR_INTEGRATION?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
