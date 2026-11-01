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
import { abiRegistroEnergia } from "../blockchain/conexoes";
import type { ConfigBlockchain } from "../blockchain/config";
import type { ProvedorInjetado } from "../types/window";

// Helper das suítes de integração: cada suíte implanta o próprio RegistroEnergia no Anvil efêmero,
// então não depende do Seed nem do estado deixado por outra suíte. Requer `forge build` em contracts/.

interface RespostaJsonRpc {
  result?: unknown;
  error?: { message: string; code?: number };
}

export function urlRpcAnvil(): string {
  const url = import.meta.env.VITE_URL_RPC_ANVIL;
  if (!url) throw new Error("VITE_URL_RPC_ANVIL é obrigatório nas suítes de integração (Anvil efêmero, nunca a porta 8545 de dev).");
  return url;
}

export async function rpc<T>(method: string, parametros: unknown[] = []): Promise<T> {
  const resposta = await fetch(urlRpcAnvil(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: parametros })
  });
  const corpo = await resposta.json() as RespostaJsonRpc;
  if (corpo.error) throw Object.assign(new Error(corpo.error.message), { code: corpo.error.code });
  return corpo.result as T;
}

// Simula a carteira injetada (contas desbloqueadas do Anvil). `recusarEnvio` permite recusar assinaturas específicas.
export function criarProvedorAnvil(opcoes: { recusarEnvio?: (indiceEnvio: number) => boolean } = {}): ProvedorInjetado & { envios: number } {
  const provedor = {
    envios: 0,
    request: async ({ method, params }: { method: string; params?: unknown }) => {
      if (method === "eth_sendTransaction") {
        const indice = provedor.envios++;
        if (opcoes.recusarEnvio?.(indice)) {
          throw Object.assign(new Error("User rejected the request."), { code: 4001 });
        }
      }
      return rpc(method, (params as unknown[] | undefined) ?? []);
    },
    on: () => undefined,
    removeListener: () => undefined
  };
  return provedor as unknown as ProvedorInjetado & { envios: number };
}

// import.meta.glob (Vite) em vez de node:fs: o glob vazio indica artefato ausente sem quebrar o typecheck do app.
const artefatos = import.meta.glob<{ abi: Abi; bytecode: { object: Hex } }>(
  "../../../../contracts/out/RegistroEnergia.sol/RegistroEnergia.json",
  { import: "default" }
);

async function artefatoRegistro(): Promise<{ abi: Abi; bytecode: Hex }> {
  const carregar = Object.values(artefatos)[0];
  if (!carregar) throw new Error("Artefato do contrato ausente: rode `forge build` em contracts/ antes da integração.");
  const artefato = await carregar();
  return { abi: artefato.abi, bytecode: artefato.bytecode.object };
}

export interface RegistroImplantado {
  config: ConfigBlockchain;
  owner: Address;
  accounts: Address[];
  publicClient: ReturnType<typeof createPublicClient>;
  // Escrita direta como owner, sem a camada da UI (monta o cenário de teste).
  escritaOwner: (functionName: string, args: readonly unknown[]) => Promise<Hash>;
  registrarLeitura: (idMedidor: bigint, timestamp: bigint, energiaWh: bigint, sequencia: bigint, violacao?: boolean) => Promise<void>;
  registrarMedidor: (idDispositivo: string, opcoes?: { firmware?: bigint; cliente?: Address }) => Promise<bigint>;
  blockTimestamp: () => Promise<bigint>;
}

export async function implantarRegistro(): Promise<RegistroImplantado> {
  const contas = (await rpc<Address[]>("eth_accounts")).map((conta) => getAddress(conta));
  const owner = contas[0];
  const transporte = custom(criarProvedorAnvil());
  const clienteCarteira = createWalletClient({ account: owner, chain: anvil, transport: transporte });
  const clientePublico = createPublicClient({ chain: anvil, pollingInterval: 100, transport: http(urlRpcAnvil()) });
  const { abi, bytecode } = await artefatoRegistro();
  const hashImplantacao = await clienteCarteira.deployContract({ abi, bytecode, account: owner, chain: anvil });
  const implantado = await clientePublico.waitForTransactionReceipt({ hash: hashImplantacao });
  if (!implantado.contractAddress) throw new Error("Deploy do RegistroEnergia não retornou endereço.");
  const config: ConfigBlockchain = { urlRpc: urlRpcAnvil(), chainId: 31337, enderecoRegistro: implantado.contractAddress };

  const escritaOwner = async (functionName: string, args: readonly unknown[]) => {
    const hash = await clienteCarteira.writeContract({ address: config.enderecoRegistro, abi: abiRegistroEnergia, functionName, args, account: owner, chain: anvil });
    const resultado = await clientePublico.waitForTransactionReceipt({ hash });
    if (resultado.status !== "success") throw new Error(`${functionName} reverteu no cenário de teste`);
    return hash;
  };

  const lido = (functionName: string, args: readonly unknown[] = []) =>
    clientePublico.readContract({ address: config.enderecoRegistro, abi: abiRegistroEnergia, functionName, args });

  await escritaOwner("autorizarOracle", [owner]);

  return {
    config,
    owner,
    accounts: contas,
    publicClient: clientePublico,
    escritaOwner,
    blockTimestamp: async () => (await clientePublico.getBlock()).timestamp,
    registrarLeitura: async (idMedidor, timestamp, energiaWh, sequencia, violacao = false) => {
      const valores = [idMedidor, timestamp, 220000n, 1000n, 220000n, energiaWh, 950, sequencia, violacao] as const;
      const hashDados = await lido("calcularHashDados", valores) as Hex;
      await escritaOwner("registrarLeitura", [...valores, hashDados]);
    },
    registrarMedidor: async (idDispositivo, opcoes = {}) => {
      const idMedidor = await lido("proximoIdMedidor") as bigint;
      // A versão do firmware é só informativa; 1.0.0 por padrão.
      await escritaOwner("registrarMedidor", [stringToHex(idDispositivo, { size: 32 }), stringToHex(`id-${idDispositivo}`, { size: 32 }), opcoes.firmware ?? 10_000n]);
      if (opcoes.cliente) await escritaOwner("setClienteMedidor", [idMedidor, opcoes.cliente]);
      return idMedidor;
    }
  };
}
