import {
  createPublicClient,
  createWalletClient,
  custom,
  getAddress,
  http,
  stringToHex,
  type Abi,
  type Address,
  type Hash,
  type Hex
} from "viem";
import { anvil } from "viem/chains";
import { energyRegistryAbi } from "../blockchain/clients";
import type { BlockchainConfig } from "../blockchain/config";
import type { InjectedProvider } from "../types/window";

// Helper das suítes de integração: cada suíte implanta o próprio EnergyRegistry no Anvil efêmero,
// então não depende do Seed nem do estado deixado por outra suíte. Requer `forge build` em contracts/.

interface JsonRpcResponse {
  result?: unknown;
  error?: { message: string; code?: number };
}

export function anvilRpcUrl(): string {
  const url = import.meta.env.VITE_ANVIL_RPC_URL;
  if (!url) throw new Error("VITE_ANVIL_RPC_URL é obrigatório nas suítes de integração (Anvil efêmero, nunca a porta 8545 de dev).");
  return url;
}

export async function rpc<T>(method: string, params: unknown[] = []): Promise<T> {
  const response = await fetch(anvilRpcUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  const body = await response.json() as JsonRpcResponse;
  if (body.error) throw Object.assign(new Error(body.error.message), { code: body.error.code });
  return body.result as T;
}

// Simula a carteira injetada (contas desbloqueadas do Anvil). `rejectSend` permite recusar assinaturas específicas.
export function createAnvilProvider(options: { rejectSend?: (sendIndex: number) => boolean } = {}): InjectedProvider & { sends: number } {
  const provider = {
    sends: 0,
    request: async ({ method, params }: { method: string; params?: unknown }) => {
      if (method === "eth_sendTransaction") {
        const index = provider.sends++;
        if (options.rejectSend?.(index)) {
          throw Object.assign(new Error("User rejected the request."), { code: 4001 });
        }
      }
      return rpc(method, (params as unknown[] | undefined) ?? []);
    },
    on: () => undefined,
    removeListener: () => undefined
  };
  return provider as unknown as InjectedProvider & { sends: number };
}

// import.meta.glob (Vite) em vez de node:fs: o glob vazio indica artefato ausente sem quebrar o typecheck do app.
const artifacts = import.meta.glob<{ abi: Abi; bytecode: { object: Hex } }>(
  "../../../../contracts/out/RegistroEnergia.sol/RegistroEnergia.json",
  { import: "default" }
);

async function registryArtifact(): Promise<{ abi: Abi; bytecode: Hex }> {
  const load = Object.values(artifacts)[0];
  if (!load) throw new Error("Artefato do contrato ausente: rode `forge build` em contracts/ antes da integração.");
  const artifact = await load();
  return { abi: artifact.abi, bytecode: artifact.bytecode.object };
}

export interface DeployedRegistry {
  config: BlockchainConfig;
  owner: Address;
  accounts: Address[];
  publicClient: ReturnType<typeof createPublicClient>;
  // Escrita direta como owner, sem a camada da UI (monta o cenário de teste).
  ownerWrite: (functionName: string, args: readonly unknown[]) => Promise<Hash>;
  recordReading: (meterId: bigint, timestamp: bigint, energyWh: bigint, sequence: bigint, tamper?: boolean) => Promise<void>;
  registerMeter: (deviceId: string, options?: { firmware?: bigint; customer?: Address }) => Promise<bigint>;
  blockTimestamp: () => Promise<bigint>;
}

export async function deployRegistry(): Promise<DeployedRegistry> {
  const accounts = (await rpc<Address[]>("eth_accounts")).map((account) => getAddress(account));
  const owner = accounts[0];
  const transport = custom(createAnvilProvider());
  const walletClient = createWalletClient({ account: owner, chain: anvil, transport });
  const publicClient = createPublicClient({ chain: anvil, pollingInterval: 100, transport: http(anvilRpcUrl()) });
  const { abi, bytecode } = await registryArtifact();
  const deployHash = await walletClient.deployContract({ abi, bytecode, account: owner, chain: anvil });
  const deployed = await publicClient.waitForTransactionReceipt({ hash: deployHash });
  if (!deployed.contractAddress) throw new Error("Deploy do EnergyRegistry não retornou endereço.");
  const config: BlockchainConfig = { rpcUrl: anvilRpcUrl(), chainId: 31337, registryAddress: deployed.contractAddress };

  const ownerWrite = async (functionName: string, args: readonly unknown[]) => {
    const hash = await walletClient.writeContract({ address: config.registryAddress, abi: energyRegistryAbi, functionName, args, account: owner, chain: anvil });
    const result = await publicClient.waitForTransactionReceipt({ hash });
    if (result.status !== "success") throw new Error(`${functionName} reverteu no cenário de teste`);
    return hash;
  };

  const read = (functionName: string, args: readonly unknown[] = []) =>
    publicClient.readContract({ address: config.registryAddress, abi: energyRegistryAbi, functionName, args });

  await ownerWrite("authorizeOracle", [owner]);

  return {
    config,
    owner,
    accounts,
    publicClient,
    ownerWrite,
    blockTimestamp: async () => (await publicClient.getBlock()).timestamp,
    recordReading: async (meterId, timestamp, energyWh, sequence, tamper = false) => {
      const values = [meterId, timestamp, 220000n, 1000n, 220000n, energyWh, 950, sequence, tamper] as const;
      const dataHash = await read("computeDataHash", values) as Hex;
      await ownerWrite("recordReading", [...values, dataHash]);
    },
    registerMeter: async (deviceId, options = {}) => {
      const meterId = await read("nextMeterId") as bigint;
      // A versão do firmware é só informativa; 1.0.0 por padrão.
      await ownerWrite("registerMeter", [stringToHex(deviceId, { size: 32 }), stringToHex(`id-${deviceId}`, { size: 32 }), options.firmware ?? 10_000n]);
      if (options.customer) await ownerWrite("setMeterCustomer", [meterId, options.customer]);
      return meterId;
    }
  };
}
