// Adaptador de escrita: as operações do dia a dia (cadastro, associação do cliente, cobranças, correções) deixam de ser
// assinadas pela carteira do owner no navegador e passam pela API, que as executa com a conta de operador. O wizard, o
// lote e as páginas continuam chamando `submit(action, onPhase)` e recebendo o mesmo `WriteResult`.
import { bytes32ToText } from "@tcc/ui";
import type { Hash } from "viem";
import { ApiError, type ApiClient } from "../auth/api";
import type { createRegistryPublicClient } from "../blockchain/clients";
import { TransactionOutcomeUnknownError, TransactionRevertedError } from "../blockchain/errors";
import type { RegistryWrite, WritePhase, WriteResult } from "../blockchain/registry";

type PublicClient = ReturnType<typeof createRegistryPublicClient>;

/** Ações que só o owner pode assinar (tarifa e lista de operadores): nunca passam pelo relayer. */
export type GovernanceWrite = Extract<RegistryWrite, { functionName: "setTariff" | "authorizeOperator" | "revokeOperator" }>;
export type RelayedWrite = Exclude<RegistryWrite, GovernanceWrite>;

export function isGovernanceWrite(action: RegistryWrite): action is GovernanceWrite {
  return action.functionName === "setTariff" || action.functionName === "authorizeOperator" || action.functionName === "revokeOperator";
}

interface OperationDto {
  id: string;
  state: "pending" | "submitted" | "confirmed" | "failed" | "unknown";
  txHash: string | null;
}

interface RelayRequest {
  method: "POST" | "PUT" | "DELETE";
  path: string;
  body?: Record<string, unknown>;
}

function integer(value: bigint, label: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error(`${label} fora do intervalo suportado.`);
  return number;
}

function text(value: `0x${string}`, label: string): string {
  const decoded = bytes32ToText(value);
  if (!decoded) throw new Error(`${label} não é um texto válido.`);
  return decoded;
}

/** Tradução de cada escrita do dApp para a rota da API (a permissão de cada rota é imposta pela API). */
export function requestFor(action: RelayedWrite): RelayRequest {
  switch (action.functionName) {
    case "registerMeter": {
      const [deviceId, deviceIdentity, firmwareVersion] = action.args;
      return {
        method: "POST",
        path: "/v1/meters",
        body: { deviceId: text(deviceId, "O ID do dispositivo"), deviceIdentity: text(deviceIdentity, "A identidade"), firmwareVersion: integer(firmwareVersion, "A versão") }
      };
    }
    case "setMeterCustomer":
      return { method: "PUT", path: `/v1/meters/${integer(action.args[0], "O medidor")}/customer`, body: { customer: action.args[1] } };
    case "proposeMeterCustomer":
      return { method: "POST", path: `/v1/meters/${integer(action.args[0], "O medidor")}/customer-change`, body: { customer: action.args[1] } };
    case "applyMeterCustomerChange":
      return { method: "POST", path: `/v1/meters/${integer(action.args[0], "O medidor")}/customer-change/apply` };
    case "cancelMeterCustomerChange":
      return { method: "DELETE", path: `/v1/meters/${integer(action.args[0], "O medidor")}/customer-change` };
    case "activateMeter":
      return { method: "POST", path: `/v1/meters/${integer(action.args[0], "O medidor")}/activate` };
    case "deactivateMeter":
      return { method: "POST", path: `/v1/meters/${integer(action.args[0], "O medidor")}/deactivate` };
    case "setMeterFirmwareVersion":
      return { method: "PUT", path: `/v1/meters/${integer(action.args[0], "O medidor")}/firmware-version`, body: { firmwareVersion: integer(action.args[1], "A versão") } };
    case "clearTamper":
      return { method: "POST", path: `/v1/meters/${integer(action.args[0], "O medidor")}/tamper/clear`, body: { reason: action.args[1] } };
    case "createBill": {
      const [meterId, start, end, dueDate] = action.args;
      return {
        method: "POST",
        path: "/v1/bills",
        body: { meterId: integer(meterId, "O medidor"), startReadingIndex: integer(start, "A leitura inicial"), endReadingIndex: integer(end, "A leitura final"), dueDate: integer(dueDate, "O vencimento") }
      };
    }
    case "cancelBill":
      return { method: "POST", path: `/v1/bills/${integer(action.args[0], "A cobrança")}/cancel`, body: { reason: action.args[1] } };
  }
}

// A chave só é guardada para repetir o MESMO pedido quando não se sabe se o servidor o recebeu (rede, nó fora, pendente).
// Qualquer resposta definitiva libera a chave: um novo pedido idêntico é, de fato, um novo pedido.
const KEEP_KEY_CODES = new Set(["chain_unavailable", "operation_pending", "network_error"]);

// `crypto.randomUUID` só existe em contexto seguro (HTTPS ou localhost); `getRandomValues` funciona também em HTTP na LAN.
function newIdempotencyKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fingerprint(action: RelayedWrite): string {
  return JSON.stringify([action.functionName, action.args.map(String)]);
}

export interface RelayDeps {
  api: ApiClient;
  publicClient: PublicClient;
  keys: Map<string, string>;
}

export async function relayWrite(deps: RelayDeps, action: RelayedWrite, onPhase: (phase: WritePhase) => void): Promise<WriteResult> {
  const { api, publicClient, keys } = deps;
  onPhase({ phase: "preparing" });
  const request = requestFor(action);
  const id = fingerprint(action);
  let key = keys.get(id);
  if (!key) {
    key = newIdempotencyKey();
    keys.set(id, key);
  }

  let operation: OperationDto;
  try {
    operation = (await api.request<OperationDto>(request.method, request.path, { body: request.body, idempotencyKey: key })).data;
  } catch (error) {
    if (!(error instanceof ApiError) || !KEEP_KEY_CODES.has(error.code)) keys.delete(id);
    throw error;
  }

  if (operation.txHash) {
    onPhase({ phase: "submitted", hash: operation.txHash as Hash });
    onPhase({ phase: "confirming", hash: operation.txHash as Hash });
  }
  if (operation.state !== "confirmed" || !operation.txHash) {
    // Sem confirmação não se reenvia: com hash, o resultado é desconhecido e a recuperação confere o receipt primeiro.
    if (operation.txHash) throw new TransactionOutcomeUnknownError(operation.txHash as Hash, new Error("A API ainda não recebeu o receipt."));
    throw new ApiError(503, "operation_pending", "O pedido foi registrado, mas ainda não foi enviado à rede. Tente de novo em instantes.");
  }

  keys.delete(id);
  const hash = operation.txHash as Hash;
  try {
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 15_000 });
    if (receipt.status !== "success") throw new TransactionRevertedError(hash);
    return { hash, receipt };
  } catch (error) {
    if (error instanceof TransactionRevertedError) throw error;
    throw new TransactionOutcomeUnknownError(hash, error);
  }
}
