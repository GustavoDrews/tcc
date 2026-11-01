import type { EIP1193Provider } from "viem";

export interface ProvedorInjetado extends EIP1193Provider {
  on(evento: "chainChanged", ouvinte: (chainId: string) => void): void;
  on(evento: "accountsChanged", ouvinte: (contas: string[]) => void): void;
  removeListener(evento: "chainChanged", ouvinte: (chainId: string) => void): void;
  removeListener(evento: "accountsChanged", ouvinte: (contas: string[]) => void): void;
}

declare global {
  interface Window {
    ethereum?: ProvedorInjetado;
  }
}
