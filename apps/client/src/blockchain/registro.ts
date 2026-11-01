import type { Cobranca, TrocaCliente, Leitura, Medidor } from "@tcc/types/src/index";
import {
  createWalletClient,
  custom,
  parseEventLogs,
  type Address,
  type Hash,
  type Hex
} from "viem";
import { anvil } from "viem/chains";
import { criarClientePublicoRegistro, abiRegistroEnergia } from "./conexoes";
import type { ConfigBlockchain } from "./config";
import { mesmoEndereco, selecionarCobrancasDoCliente, selecionarIdsMedidoresDoCliente } from "./cliente";
import type { ProvedorInjetado } from "../types/window";
import { ErroTransacaoRevertida } from "./erros";
import type { EventoLeituraChain, LogLeituraChain } from "../records/registros";

type ClientePublico = ReturnType<typeof criarClientePublicoRegistro>;

export interface VisaoMedidorCliente {
  medidor: Medidor;
  leituras: Leitura[];
  // Transferência do medidor para outra carteira, em aviso público (cliente zero = nenhuma).
  trocaCliente: TrocaCliente;
}

export interface ContextoCliente {
  conta: Address;
  medidores: VisaoMedidorCliente[];
  cobrancas: Cobranca[];
  // Horário do último bloco: o prazo do aviso de transferência segue o relógio do registro.
  timestampChain: bigint;
}

export interface ResultadoPagamento {
  hash: Hash;
  eventoCobrancaPagaEncontrado: boolean;
}

/** Confere a rede (chain ID) e a existência de bytecode no endereço configurado antes de ler o contrato. */
export async function garantirRegistroImplantado(clientePublico: ClientePublico, config: ConfigBlockchain): Promise<void> {
  const chainId = await clientePublico.getChainId();
  if (chainId !== config.chainId) {
    throw new Error(`Serviço conectado à rede #${chainId}; esperada a rede #${config.chainId}.`);
  }
  const bytecode = await clientePublico.getBytecode({ address: config.enderecoRegistro });
  if (!bytecode) {
    throw new Error("Registro não encontrado no endereço configurado. Contate o suporte.");
  }
}

async function lerCobranca(clientePublico: ClientePublico, config: ConfigBlockchain, idCobranca: bigint): Promise<Cobranca> {
  return await clientePublico.readContract({
    address: config.enderecoRegistro,
    abi: abiRegistroEnergia,
    functionName: "getCobranca",
    args: [idCobranca]
  }) as Cobranca;
}

// Medidores: o contrato só expõe clienteDoMedidor(idMedidor); varre-se 1..proximoIdMedidor-1 e filtra pela carteira.
// Cobranças: getIdsCobrancasDoCliente(address) + getCobranca(id).
export async function carregarContextoCliente(
  clientePublico: ClientePublico,
  config: ConfigBlockchain,
  conta: Address
): Promise<ContextoCliente> {
  const proximoIdMedidor = await clientePublico.readContract({
    address: config.enderecoRegistro,
    abi: abiRegistroEnergia,
    functionName: "proximoIdMedidor"
  }) as bigint;
  if (proximoIdMedidor > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Há medidores demais para listar com segurança nesta interface local.");
  }

  const idsMedidores = Array.from({ length: Number(proximoIdMedidor - 1n) }, (_, indice) => BigInt(indice + 1));
  const associacoes = await Promise.all(
    idsMedidores.map(async (idMedidor) => ({
      idMedidor,
      cliente: await clientePublico.readContract({
        address: config.enderecoRegistro,
        abi: abiRegistroEnergia,
        functionName: "clienteDoMedidor",
        args: [idMedidor]
      }) as Address
    }))
  );

  const medidores = await Promise.all(
    selecionarIdsMedidoresDoCliente(associacoes, conta).map(async (idMedidor): Promise<VisaoMedidorCliente> => {
      const [medidor, quantidadeLeituras, trocaCliente] = await Promise.all([
        clientePublico.readContract({
          address: config.enderecoRegistro,
          abi: abiRegistroEnergia,
          functionName: "getMedidor",
          args: [idMedidor]
        }) as Promise<Medidor>,
        clientePublico.readContract({
          address: config.enderecoRegistro,
          abi: abiRegistroEnergia,
          functionName: "getQuantidadeLeituras",
          args: [idMedidor]
        }) as Promise<bigint>,
        clientePublico.readContract({
          address: config.enderecoRegistro,
          abi: abiRegistroEnergia,
          functionName: "getTrocaCliente",
          args: [idMedidor]
        }) as Promise<TrocaCliente>
      ]);
      if (quantidadeLeituras > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error(`O histórico do medidor ${idMedidor} é grande demais para esta interface local.`);
      }
      const leituras = await Promise.all(
        Array.from({ length: Number(quantidadeLeituras) }, (_, indice) =>
          clientePublico.readContract({
            address: config.enderecoRegistro,
            abi: abiRegistroEnergia,
            functionName: "getLeitura",
            args: [idMedidor, BigInt(indice)]
          }) as Promise<Leitura>
        )
      );
      return { medidor, leituras, trocaCliente };
    })
  );

  const idsCobrancas = await clientePublico.readContract({
    address: config.enderecoRegistro,
    abi: abiRegistroEnergia,
    functionName: "getIdsCobrancasDoCliente",
    args: [conta]
  }) as bigint[];
  const cobrancas = await Promise.all(idsCobrancas.map((idCobranca) => lerCobranca(clientePublico, config, idCobranca)));

  const ultimoBloco = await clientePublico.getBlock();
  return { conta, medidores, cobrancas: selecionarCobrancasDoCliente(cobrancas, conta), timestampChain: ultimoBloco.timestamp };
}

// pagarCobranca(uint256 idCobranca) payable: valor exato da Cobranca em ETH nativo.
export async function enviarPagamentoCobranca(
  clientePublico: ClientePublico,
  config: ConfigBlockchain,
  conta: Address,
  provedor: ProvedorInjetado,
  idCobranca: bigint,
  onEnviado: (hash: Hash) => void,
  onConfirmando: () => void,
  onAguardandoCarteira: () => void = () => undefined
): Promise<ResultadoPagamento> {
  const cobranca = await lerCobranca(clientePublico, config, idCobranca);
  if (cobranca.cancelada) throw new Error("Esta cobrança foi cancelada pela distribuidora e não pode ser paga.");
  if (cobranca.paga) throw new Error("Esta cobrança já está paga.");
  if (!mesmoEndereco(cobranca.cliente, conta)) {
    throw new Error("Esta cobrança não pertence à carteira conectada.");
  }

  const { request } = await clientePublico.simulateContract({
    address: config.enderecoRegistro,
    abi: abiRegistroEnergia,
    functionName: "pagarCobranca",
    args: [idCobranca],
    value: cobranca.valorWei,
    account: conta
  });
  const clienteCarteira = createWalletClient({ account: conta, chain: anvil, transport: custom(provedor) });
  onAguardandoCarteira();
  const hash = await clienteCarteira.writeContract(request);
  onEnviado(hash);
  onConfirmando();

  const recibo = await clientePublico.waitForTransactionReceipt({ hash });
  if (recibo.status !== "success") {
    throw new ErroTransacaoRevertida(hash);
  }
  const eventos = parseEventLogs({
    abi: abiRegistroEnergia,
    eventName: "CobrancaPaga",
    logs: recibo.logs
  });
  return { hash, eventoCobrancaPagaEncontrado: eventos.some((evento) => (evento.args as { idCobranca?: bigint }).idCobranca === idCobranca) };
}

// Recibo: hash da transação pagarCobranca, obtido do evento CobrancaPaga (idCobranca é indexado).
export async function encontrarTxPagamentoCobranca(clientePublico: ClientePublico, config: ConfigBlockchain, idCobranca: bigint): Promise<Hash | null> {
  const logs = await clientePublico.getContractEvents({
    address: config.enderecoRegistro,
    abi: abiRegistroEnergia,
    eventName: "CobrancaPaga",
    args: { idCobranca },
    fromBlock: 0n
  });
  return logs[0]?.transactionHash ?? null;
}

// O cliente atual aceita a transferência do medidor para outra carteira antes do fim do aviso. O contrato confere que a
// carteira é a cliente do medidor; a simulação traz o motivo de recusa antes de pedir assinatura.
// `novoCliente` é a carteira exibida ao cliente: se a distribuidora trocou a proposta nesse meio-tempo, o contrato
// reverte com PropostaAlterada em vez de transferir para uma carteira que o cliente não viu.
export async function enviarAceiteTrocaCliente(
  clientePublico: ClientePublico,
  config: ConfigBlockchain,
  conta: Address,
  provedor: ProvedorInjetado,
  idMedidor: bigint,
  novoCliente: Address,
  onFase: (fase: { fase: "aguardando-carteira" } | { fase: "enviada" | "confirmando"; hash: Hash }) => void
): Promise<Hash> {
  const { request } = await clientePublico.simulateContract({
    address: config.enderecoRegistro,
    abi: abiRegistroEnergia,
    functionName: "aceitarTrocaCliente",
    args: [idMedidor, novoCliente],
    account: conta
  });
  const clienteCarteira = createWalletClient({ account: conta, chain: anvil, transport: custom(provedor) });
  onFase({ fase: "aguardando-carteira" });
  const hash = await clienteCarteira.writeContract(request);
  onFase({ fase: "enviada", hash });
  onFase({ fase: "confirmando", hash });
  const recibo = await clientePublico.waitForTransactionReceipt({ hash });
  if (recibo.status !== "success") throw new ErroTransacaoRevertida(hash);
  return hash;
}

// Localização on-chain das leituras: eventos LeituraRegistrada do medidor até o bloco capturado no início, com o
// horário de cada bloco distinto. Erros de RPC propagam: falha de consulta não pode virar "registro inexistente".
// shortcut: getLogs de 0 até latest numa chamada; paginar em faixas [from, to] contíguas se a rede impuser limite de faixa ou o histórico passar de alguns milhares de leituras.
export async function carregarRegistrosLeitura(clientePublico: ClientePublico, config: ConfigBlockchain, idMedidor: bigint): Promise<LogLeituraChain> {
  const ultimoBloco = await clientePublico.getBlockNumber();
  const logs = await clientePublico.getContractEvents({
    address: config.enderecoRegistro,
    abi: abiRegistroEnergia,
    eventName: "LeituraRegistrada",
    args: { idMedidor },
    fromBlock: 0n,
    toBlock: ultimoBloco
  });
  for (const log of logs) {
    if (log.blockNumber === null || log.transactionHash === null || log.logIndex === null) {
      throw new Error("Resposta incompleta do serviço: evento sem bloco ou transação.");
    }
  }
  const vezes = new Map<bigint, bigint>();
  await Promise.all([...new Set(logs.map((log) => log.blockNumber))].map(async (blockNumber) => {
    vezes.set(blockNumber, (await clientePublico.getBlock({ blockNumber })).timestamp);
  }));
  const eventos = logs.map((log): EventoLeituraChain => {
    const args = log.args as { sequencia?: bigint; timestamp?: bigint; hashDados?: Hex; violacaoDetectada?: boolean };
    if (args.sequencia === undefined || args.timestamp === undefined || args.hashDados === undefined || args.violacaoDetectada === undefined) {
      throw new Error("Resposta incompleta do serviço: evento sem os campos da leitura.");
    }
    return {
      sequencia: args.sequencia,
      timestamp: args.timestamp,
      hashDados: args.hashDados,
      violacaoDetectada: args.violacaoDetectada,
      blockNumber: log.blockNumber,
      blockTimestamp: vezes.get(log.blockNumber)!,
      transactionHash: log.transactionHash,
      logIndex: log.logIndex
    };
  });
  return { ultimoBloco, eventos };
}
