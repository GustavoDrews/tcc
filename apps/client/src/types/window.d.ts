import type { EIP1193Provider } from "viem";

export interface InjectedProvider extends EIP1193Provider {
  on(event: "chainChanged", listener: (chainId: string) => void): void;
  on(event: "accountsChanged", listener: (accounts: string[]) => void): void;
  removeListener(event: "chainChanged", listener: (chainId: string) => void): void;
  removeListener(event: "accountsChanged", listener: (accounts: string[]) => void): void;
}

declare global {
  interface Window {
    ethereum?: InjectedProvider;
  }
}
