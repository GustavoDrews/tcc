import type { Cobranca, TrocaCliente, Leitura, Medidor } from "@tcc/types/src/index";
import {
  abiRegistroEnergia,
  criarClientePublicoRegistro
} from "./conexoes";
import type { ConfigBlockchain } from "./config";
import type { Address, Hash, Hex, TransactionReceipt } from "viem";
import type { ProvedorInjetado } from "../types/window";
import { createWalletClient, custom, parseEventLogs } from "viem";
import { anvil } from "viem/chains";
import { ErroResultadoTransacaoDesconhecido, ErroTransacaoRevertida } from "./erros";

type ClientePublico = ReturnType<typeof criarClientePublicoRegistro>;

export interface VisaoMedidor {
  medidor: Medidor;
  cliente: Address | null;
  leituras: Leitura[];
  // Leitura de entrada do cliente atual: cobranças dele só começam neste índice ou depois.
  indiceLeituraEntradaCliente: bigint;
  // Troca de cliente em aviso (cliente zero = nenhuma).
  trocaCliente: TrocaCliente;
}

export interface RetratoRegistro {
  owner: Address;
  tarifaWeiPorWh: bigint;
  medidores: VisaoMedidor[];
  cobrancas: Cobranca[];
  // Horário do último bloco: prazos on-chain (aviso de troca de cliente) seguem o relógio da chain, não o do navegador.
  timestampChain: bigint;
}

export type EscritaRegistro =
  | { functionName: "registrarMedidor"; args: readonly [Hex, Hex, bigint] }
  | { functionName: "setVersaoFirmware"; args: readonly [bigint, bigint] }
  | { functionName: "ativarMedidor" | "desativarMedidor"; args: readonly [bigint] }
  | { functionName: "setClienteMedidor" | "proporClienteMedidor"; args: readonly [bigint, Address] }
  | { functionName: "aplicarTrocaCliente" | "cancelarTrocaCliente"; args: readonly [bigint] }
  | { functionName: "setTarifa"; args: readonly [bigint] }
  | { functionName: "autorizarOperador" | "revogarOperador"; args: readonly [Address] }
  | { functionName: "cancelarCobranca" | "regularizarViolacao"; args: readonly [bigint, string] }
  | {
      functionName: "criarCobranca";
      args: readonly [bigint, bigint, bigint, bigint];
    };

/**
 * Confere, antes da primeira leitura do portal, que o RPC configurado está na rede esperada, que há contrato no endereço
 * configurado e devolve o `owner()` atual. Quem autoriza de fato as escritas continua sendo o contrato.
 */
export async function verificarAcessoAdministrador(clientePublico: ClientePublico, config: ConfigBlockchain): Promise<Address> {
  const chainId = await clientePublico.getChainId();
  if (chainId !== config.chainId) {
    throw new Error(`Serviço conectado à rede #${chainId}; esperada a rede #${config.chainId}.`);
  }
  const bytecode = await clientePublico.getBytecode({ address: config.enderecoRegistro });
  if (!bytecode) {
    throw new Error("Registro não encontrado no endereço configurado. Verifique a configuração do sistema.");
  }
  return (await clientePublico.readContract({
    address: config.enderecoRegistro,
    abi: abiRegistroEnergia,
    functionName: "owner"
  })) as Address;
}

/** Lê o estado administrativo do contrato (owner, tarifa, medidores, cobranças e horário do último bloco) para o painel. */
export async function carregarRetratoRegistro(
  clientePublico: ClientePublico,
  config: ConfigBlockchain
): Promise<RetratoRegistro> {
  const [valorOwner, valorProximoIdMedidor, valorTarifa] = await Promise.all([
    clientePublico.readContract({
      address: config.enderecoRegistro,
      abi: abiRegistroEnergia,
      functionName: "owner"
    }),
    clientePublico.readContract({
      address: config.enderecoRegistro,
      abi: abiRegistroEnergia,
      functionName: "proximoIdMedidor"
    }),
    clientePublico.readContract({
      address: config.enderecoRegistro,
      abi: abiRegistroEnergia,
      functionName: "tarifaWeiPorWh"
    })
  ]);
  const owner = valorOwner as Address;
  const proximoIdMedidor = valorProximoIdMedidor as bigint;
  const tarifaWeiPorWh = valorTarifa as bigint;
  if (proximoIdMedidor > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Há medidores demais para listar com segurança nesta interface local.");
  }

  const idsMedidores = Array.from({ length: Number(proximoIdMedidor - 1n) }, (_, indice) => BigInt(indice + 1));
  const medidores = await Promise.all(
    idsMedidores.map(async (idMedidor): Promise<VisaoMedidor> => {
      const [valorMedidor, valorCliente, quantidadeLeituras, clienteDesde, trocaCliente] = await Promise.all([
        clientePublico.readContract({
          address: config.enderecoRegistro,
          abi: abiRegistroEnergia,
          functionName: "getMedidor",
          args: [idMedidor]
        }),
        clientePublico.readContract({
          address: config.enderecoRegistro,
          abi: abiRegistroEnergia,
          functionName: "clienteDoMedidor",
          args: [idMedidor]
        }),
        clientePublico.readContract({
          address: config.enderecoRegistro,
          abi: abiRegistroEnergia,
          functionName: "getQuantidadeLeituras",
          args: [idMedidor]
        }),
        clientePublico.readContract({
          address: config.enderecoRegistro,
          abi: abiRegistroEnergia,
          functionName: "indiceLeituraEntradaCliente",
          args: [idMedidor]
        }),
        clientePublico.readContract({
          address: config.enderecoRegistro,
          abi: abiRegistroEnergia,
          functionName: "getTrocaCliente",
          args: [idMedidor]
        })
      ]);
      const medidor = valorMedidor as Medidor;
      const enderecoCliente = valorCliente as Address;
      const quantidade = quantidadeLeituras as bigint;
      if (quantidade > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error(`O histórico do medidor ${idMedidor} é grande demais para esta interface local.`);
      }

      const leituras = await Promise.all(
        Array.from({ length: Number(quantidade) }, (_, indice) =>
          clientePublico.readContract({
            address: config.enderecoRegistro,
            abi: abiRegistroEnergia,
            functionName: "getLeitura",
            args: [idMedidor, BigInt(indice)]
          }).then((leitura) => leitura as Leitura)
        )
      );

      return {
        medidor,
        cliente: enderecoCliente === "0x0000000000000000000000000000000000000000"
          ? null
          : enderecoCliente,
        leituras,
        indiceLeituraEntradaCliente: clienteDesde as bigint,
        trocaCliente: trocaCliente as TrocaCliente
      };
    })
  );

  const gruposCobranca = await Promise.all(
    idsMedidores.map((idMedidor) =>
      clientePublico.readContract({
        address: config.enderecoRegistro,
        abi: abiRegistroEnergia,
        functionName: "getIdsCobrancasDoMedidor",
        args: [idMedidor]
      }).then((ids) => ids as bigint[])
    )
  );
  const cobrancas = await Promise.all(
    gruposCobranca.flat().map((idCobranca) =>
      clientePublico.readContract({
        address: config.enderecoRegistro,
        abi: abiRegistroEnergia,
        functionName: "getCobranca",
        args: [idCobranca]
      }).then((cobranca) => cobranca as Cobranca)
    )
  );

  const ultimoBloco = await clientePublico.getBlock();
  return { owner, tarifaWeiPorWh, medidores, cobrancas, timestampChain: ultimoBloco.timestamp };
}

export interface ResultadoEscrita {
  hash: Hash;
  recibo: TransactionReceipt;
}

export type FaseEscrita =
  | { fase: "preparando" }
  | { fase: "aguardando-carteira" }
  | { fase: "enviada"; hash: Hash }
  | { fase: "confirmando"; hash: Hash };

// Simula antes de pedir assinatura (erros do contrato chegam decodificados), envia e só retorna com receipt success.
export async function enviarEscritaRegistro(
  clientePublico: ClientePublico,
  config: ConfigBlockchain,
  conta: Address,
  provedor: ProvedorInjetado,
  acao: EscritaRegistro,
  onFase: (fase: FaseEscrita) => void = () => undefined
): Promise<ResultadoEscrita> {
  const clienteCarteira = createWalletClient({
    account: conta,
    chain: anvil,
    transport: custom(provedor)
  });

  onFase({ fase: "preparando" });
  const { request } = await clientePublico.simulateContract({
    address: config.enderecoRegistro,
    abi: abiRegistroEnergia,
    functionName: acao.functionName,
    args: acao.args,
    account: conta
  });
  onFase({ fase: "aguardando-carteira" });
  const hash = await clienteCarteira.writeContract(request);
  onFase({ fase: "enviada", hash });
  onFase({ fase: "confirmando", hash });

  let recibo: TransactionReceipt;
  try {
    recibo = await clientePublico.waitForTransactionReceipt({ hash });
  } catch (erro) {
    throw new ErroResultadoTransacaoDesconhecido(hash, erro);
  }
  if (recibo.status !== "success") throw new ErroTransacaoRevertida(hash);
  return { hash, recibo };
}

// Usado antes de repetir uma operação de resultado desconhecido: nunca reenviar sem saber se a anterior entrou.
export async function encontrarRecibo(clientePublico: ClientePublico, hash: Hash): Promise<TransactionReceipt | null> {
  try {
    return await clientePublico.getTransactionReceipt({ hash });
  } catch {
    return null;
  }
}

/** Extrai o `idMedidor` do evento `MedidorRegistrado` no receipt de `registrarMedidor`. */
export function idMedidorRegistrado(recibo: TransactionReceipt): bigint {
  const [evento] = parseEventLogs({ abi: abiRegistroEnergia, eventName: "MedidorRegistrado", logs: recibo.logs });
  const idMedidor = (evento?.args as { idMedidor?: bigint } | undefined)?.idMedidor;
  if (idMedidor === undefined) throw new Error("O receipt não contém o evento MedidorRegistrado.");
  return idMedidor;
}

/** Extrai o `idCobranca` do evento `CobrancaCriada` no receipt de `criarCobranca`. */
export function idCobrancaCriada(recibo: TransactionReceipt): bigint {
  const [evento] = parseEventLogs({ abi: abiRegistroEnergia, eventName: "CobrancaCriada", logs: recibo.logs });
  const idCobranca = (evento?.args as { idCobranca?: bigint } | undefined)?.idCobranca;
  if (idCobranca === undefined) throw new Error("O receipt não contém o evento CobrancaCriada.");
  return idCobranca;
}

// Estado mínimo usado para retomar o cadastro sem repetir etapas já aplicadas on-chain.
export async function lerEstadoMedidor(
  clientePublico: Pick<ClientePublico, "readContract">,
  config: ConfigBlockchain,
  idMedidor: bigint
): Promise<{ cliente: Address | null }> {
  const cliente = await clientePublico.readContract({ address: config.enderecoRegistro, abi: abiRegistroEnergia, functionName: "clienteDoMedidor", args: [idMedidor] }) as Address;
  return { cliente: /^0x0{40}$/i.test(cliente) ? null : cliente };
}
