import type { Cobranca, Leitura, TrocaCliente, Medidor } from "@tcc/types/src/index";
import { BaseError, ContractFunctionRevertedError, encodeAbiParameters, encodeErrorResult, encodeEventTopics, stringToHex, type Address, type Hash, type TransactionReceipt } from "viem";
import { abiRegistroEnergia } from "../blockchain/conexoes";
import type { VisaoMedidor } from "../blockchain/registro";

export const CLIENTE: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
export const HASH = (n: number): Hash => `0x${n.toString(16).padStart(64, "0")}`;
const CHAVE = `0x${"11".repeat(32)}` as const;
const ZERO = `0x${"00".repeat(32)}` as const;

export function leitura(indice: number, energiaWh: bigint, timestamp = 1_700_000_000n + BigInt(indice) * 86_400n): Leitura {
  return {
    timestamp,
    tensaoMv: 220000n,
    correnteMa: 1000n,
    potenciaAtivaMw: 220000n,
    energiaWh,
    fatorPotencia: 950,
    sequencia: BigInt(indice + 1),
    violacaoDetectada: false,
    hashDados: `0x${(indice + 1).toString(16).padStart(64, "0")}`
  };
}

export function visaoMedidor(opcoes: {
  id: bigint;
  energias?: bigint[];
  cliente?: Address | null;
  // Versão informativa do cadastro (0 = não informada).
  versaoFirmware?: bigint;
  provisionado?: boolean;
  ativo?: boolean;
  violacao?: boolean;
  indiceLeituraEntradaCliente?: bigint;
  trocaCliente?: Partial<TrocaCliente>;
}): VisaoMedidor {
  const medidor: Medidor = {
    id: opcoes.id,
    idDispositivo: stringToHex(`DEV-${opcoes.id}`, { size: 32 }),
    identidadeDispositivo: stringToHex(`identity-${opcoes.id}`, { size: 32 }),
    chavePublica: opcoes.provisionado === false ? ZERO : CHAVE,
    ativo: opcoes.ativo ?? true,
    registradoEm: 1n,
    versaoFirmware: opcoes.versaoFirmware ?? 10_000n,
    violacaoDetectada: opcoes.violacao ?? false,
    ultimaSequencia: 0n,
    ultimoTimestamp: 0n,
    ultimaEnergiaWh: 0n
  };
  return {
    medidor,
    cliente: opcoes.cliente === undefined ? CLIENTE : opcoes.cliente,
    leituras: (opcoes.energias ?? []).map((energia, indice) => leitura(indice, energia)),
    indiceLeituraEntradaCliente: opcoes.indiceLeituraEntradaCliente ?? 0n,
    trocaCliente: { cliente: "0x0000000000000000000000000000000000000000", propostaEm: 0n, efetivaEm: 0n, ...opcoes.trocaCliente }
  };
}

export function cobranca(id: bigint, idMedidor: bigint, comeco: bigint, fim: bigint, paga = false, cancelada = false): Cobranca {
  return {
    id,
    idMedidor,
    cliente: CLIENTE,
    inicioPeriodo: 1n,
    fimPeriodo: 2n,
    indiceLeituraInicial: comeco,
    indiceLeituraFinal: fim,
    consumoWh: 100n,
    tarifaWeiPorWh: 100n,
    valorWei: 10_000n,
    vencimento: 2_000_000_000n,
    paga,
    criadaEm: 1n,
    pagaEm: 0n,
    cancelada
  };
}

// Erro igual ao que o viem lança quando a simulação reverte com um custom error do contrato.
export function contratoReverteu(nomeErro: string): BaseError {
  const dados = encodeErrorResult({ abi: abiRegistroEnergia, errorName: nomeErro });
  return new BaseError("Simulação revertida", {
    cause: new ContractFunctionRevertedError({ abi: abiRegistroEnergia, data: dados, functionName: "criarCobranca" })
  });
}

export function recusaUsuario(): Error {
  return Object.assign(new Error("User rejected the request."), { code: 4001 });
}

export function recibo(logs: TransactionReceipt["logs"] = [], status: TransactionReceipt["status"] = "success"): TransactionReceipt {
  return { status, logs } as unknown as TransactionReceipt;
}

export function logMedidorRegistrado(idMedidor: bigint): TransactionReceipt["logs"][number] {
  const topics = encodeEventTopics({
    abi: abiRegistroEnergia,
    eventName: "MedidorRegistrado",
    args: { idMedidor, idDispositivo: stringToHex("DEV", { size: 32 }) }
  });
  const dados = encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [stringToHex("identity", { size: 32 }), 10_000n]);
  return { topics, data: dados } as unknown as TransactionReceipt["logs"][number];
}

export function logCobrancaCriada(idCobranca: bigint, idMedidor: bigint): TransactionReceipt["logs"][number] {
  const topics = encodeEventTopics({ abi: abiRegistroEnergia, eventName: "CobrancaCriada", args: { idCobranca, idMedidor, cliente: CLIENTE } });
  const dados = encodeAbiParameters(
    [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
    [1n, 2n, 100n, 100n, 10_000n, 2_000_000_000n]
  );
  return { topics, data: dados } as unknown as TransactionReceipt["logs"][number];
}
