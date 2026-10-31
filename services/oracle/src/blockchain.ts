import abiRegistroEnergiaJson from "@tcc/abi/RegistroEnergia.json" with { type: "json" };
import "dotenv/config";
import {
    BaseError,
    ContractFunctionRevertedError,
    createPublicClient,
    createWalletClient,
    encodeAbiParameters,
    getAddress,
    http,
    isAddress,
    keccak256,
    parseAbiParameters,
    publicActions,
    stringToHex,
    TransactionNotFoundError,
    WaitForTransactionReceiptTimeoutError,
    type Abi,
    type Hash,
    type Hex
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { anvil } from "viem/chains";
import type { ConfigOracle, LeituraValidada } from "./tipos.js";

const abiRegistroEnergia = abiRegistroEnergiaJson as Abi;
// Mesma ordem e tipos de RegistroEnergia.calcularHashDados (não é o hash canônico que o dispositivo assina).
const parametrosHashDados = parseAbiParameters(
    "uint256, uint256, uint256, uint256, uint256, uint256, uint16, uint256, bool",
);

/** Parte de `RegistroEnergia.Medidor` que o Oracle usa. */
interface EstadoMedidor {
    id: bigint;
    idDispositivo: Hex;
    chavePublica: Hex;
    ativo: boolean;
    violacaoDetectada: boolean;
    ultimaSequencia: bigint;
    ultimoTimestamp: bigint;
    ultimaEnergiaWh: bigint;
}

interface UltimaLeitura {
    sequencia: bigint;
    hashDados: Hex;
}

export interface LeituraRegistrada {
    estado: "registrada" | "ja-registrada";
    // Null quando quem confirmou foi uma requisição anterior, cujo hash de transação este processo não conhece.
    hashTransacao: Hash | null;
    hashDados: Hex;
}

export type Blockchain = ReturnType<typeof criarBlockchain>;

interface EnvioPendente {
    sequencia: bigint;
    hashDados: Hex;
    hashTransacao: Hash;
}

// Melhor esforço, por processo: não transmite uma segunda transação para leitura ainda em andamento. Depois de
// reiniciar não faz falta, porque toda requisição relê o estado confirmado on-chain.
const enviosPendentes = new Map<string, EnvioPendente>();

/** Falha de RPC ou do contrato, com o código HTTP da resposta (502 por padrão, transitória). */
export class ErroBlockchain extends Error {
    constructor(mensagem: string, public readonly codigoHttp = 502) {
        super(mensagem);
        this.name = "ErroBlockchain";
    }
}

/**
 * Lê as variáveis de ambiente (tabela em `services/oracle/README.md`).
 * @throws Error com o nome da variável ausente ou inválida.
 */
export function carregarConfig(env: NodeJS.ProcessEnv = process.env): ConfigOracle {
    const urlRpc = env.ORACLE_URL_RPC?.trim();
    const chavePrivada = env.ORACLE_CHAVE_PRIVADA?.trim();
    const enderecoRegistro = env.ENDERECO_REGISTRO_ENERGIA?.trim();
    const textoPorta = env.ORACLE_PORTA?.trim() || "3001";
    const textoPortaAtivacao = env.ORACLE_PORTA_ATIVACAO?.trim() || "3002";
    const hostEscuta = env.ORACLE_HOST_ESCUTA?.trim() || "0.0.0.0";
    const tlsCaminhoCert = env.TLS_CAMINHO_CERT?.trim();
    const tlsCaminhoChave = env.TLS_CAMINHO_CHAVE?.trim();
    const tlsCaminhoCaCliente = env.TLS_CAMINHO_CA_CLIENTE?.trim();
    const dirCsrAtivacao = env.ORACLE_DIR_CSR_ATIVACAO?.trim() || "./data/csrs-clientes";
    const caminhoTokensAtivacao = env.ORACLE_CAMINHO_TOKENS_ATIVACAO?.trim() || "./data/tokens-ativacao.json";
    const validadeTokenAtivacaoSegundos = Number(env.ORACLE_VALIDADE_TOKEN_ATIVACAO_SEGUNDOS?.trim() || "900");
    const prazoTransacaoMs = Number(env.ORACLE_PRAZO_TRANSACAO_MS?.trim() || "30000");

    if (!urlRpc) throw new Error("Configuração obrigatória ausente: ORACLE_URL_RPC");
    if (!chavePrivada || !/^0x[0-9a-fA-F]{64}$/.test(chavePrivada)) {
        throw new Error("ORACLE_CHAVE_PRIVADA precisa ser uma chave hex de 32 bytes com prefixo 0x");
    }
    if (!enderecoRegistro || !isAddress(enderecoRegistro)) {
        throw new Error("ENDERECO_REGISTRO_ENERGIA precisa ser um endereço EVM válido");
    }

    const porta = Number(textoPorta);
    if (!Number.isInteger(porta) || porta < 1 || porta > 65535) {
        throw new Error("ORACLE_PORTA precisa ser um inteiro de 1 a 65535");
    }
    const portaAtivacao = Number(textoPortaAtivacao);
    if (!Number.isInteger(portaAtivacao) || portaAtivacao < 1 || portaAtivacao > 65535) {
        throw new Error("ORACLE_PORTA_ATIVACAO precisa ser um inteiro de 1 a 65535");
    }
    if (porta === portaAtivacao) throw new Error("ORACLE_PORTA_ATIVACAO precisa ser diferente de ORACLE_PORTA");
    if (!hostEscuta) throw new Error("ORACLE_HOST_ESCUTA não pode ser vazio");
    if (!tlsCaminhoCert) throw new Error("Configuração obrigatória ausente: TLS_CAMINHO_CERT");
    if (!tlsCaminhoChave) throw new Error("Configuração obrigatória ausente: TLS_CAMINHO_CHAVE");
    if (!tlsCaminhoCaCliente) throw new Error("Configuração obrigatória ausente: TLS_CAMINHO_CA_CLIENTE");
    if (!Number.isSafeInteger(validadeTokenAtivacaoSegundos) || validadeTokenAtivacaoSegundos < 1) {
        throw new Error("ORACLE_VALIDADE_TOKEN_ATIVACAO_SEGUNDOS precisa ser um inteiro positivo");
    }
    if (!Number.isSafeInteger(prazoTransacaoMs) || prazoTransacaoMs < 1) {
        throw new Error("ORACLE_PRAZO_TRANSACAO_MS precisa ser um inteiro positivo");
    }

    return {
        urlRpc,
        chavePrivada: chavePrivada as Hex,
        enderecoRegistro: getAddress(enderecoRegistro),
        porta,
        portaAtivacao,
        hostEscuta,
        tlsCaminhoCert,
        tlsCaminhoChave,
        tlsCaminhoCaCliente,
        dirCsrAtivacao,
        caminhoTokensAtivacao,
        validadeTokenAtivacaoSegundos,
        prazoTransacaoMs,
    };
}

/** Clientes viem de leitura e escrita com a conta do Oracle. */
export function criarBlockchain(config: ConfigOracle) {
    const conta = privateKeyToAccount(config.chavePrivada);
    const transporte = http(config.urlRpc);
    // O Anvil 1.8 minera depois que eth_sendRawTransaction retorna, então o recibo quase sempre precisa de uma
    // segunda consulta; com os 4 s padrão do viem sobraria pouco do timeout HTTP de 5 s do ESP32.
    const clientePublico = createPublicClient({ chain: anvil, transport: transporte, pollingInterval: 1_000 });
    const clienteCarteira = createWalletClient({ account: conta, chain: anvil, transport: transporte }).extend(publicActions);

    return {
        conta,
        clientePublico,
        clienteCarteira,
        enderecoRegistro: config.enderecoRegistro,
        prazoTransacaoMs: config.prazoTransacaoMs,
    };
}

/** @throws ErroBlockchain 500 sem bytecode no endereço, 502 sem RPC. */
export async function garantirRegistroDisponivel(blockchain: Blockchain) {
    try {
        const bytecode = await blockchain.clientePublico.getBytecode({ address: blockchain.enderecoRegistro });
        if (!bytecode) {
            throw new ErroBlockchain("RegistroEnergia não tem bytecode no endereço configurado", 500);
        }
    } catch (erro) {
        if (erro instanceof ErroBlockchain) throw erro;
        throw new ErroBlockchain(`Não foi possível acessar o RegistroEnergia: ${formatarErro(erro)}`, 502);
    }
}

/** @throws ErroBlockchain 502 se a carteira do Oracle não estiver em `oraclesAutorizados`. */
export async function garantirOracleAutorizado(blockchain: Blockchain) {
    try {
        const autorizado = await blockchain.clientePublico.readContract({
            address: blockchain.enderecoRegistro,
            abi: abiRegistroEnergia,
            functionName: "oraclesAutorizados",
            args: [blockchain.conta.address],
        });
        if (!autorizado) {
            throw new ErroBlockchain(`A carteira do Oracle ${blockchain.conta.address} não está autorizada`, 502);
        }
    } catch (erro) {
        if (erro instanceof ErroBlockchain) throw erro;
        throw new ErroBlockchain(`Não foi possível conferir a autorização do Oracle: ${formatarErro(erro)}`);
    }
}

/**
 * Registra a leitura de forma idempotente. Para o dispositivo: 201/200 = confirmada (para de reenviar), 502/504 =
 * transitório (reenvia o mesmo payload), 409/422 = recusa definitiva deste payload. Timeout de recibo nunca é
 * falha: a transação ainda pode ser minerada, e o reenvio se reconcilia com o estado on-chain antes de transmitir.
 */
export async function registrarLeitura(blockchain: Blockchain, leitura: LeituraValidada): Promise<LeituraRegistrada> {
    const hashDados = calcularHashDados(leitura);
    const medidor = await getEstadoMedidor(blockchain, leitura.idMedidor);
    if (medidor.idDispositivo.toLowerCase() !== leitura.idDispositivoBytes32.toLowerCase()) {
        throw new ErroBlockchain("idDispositivo não corresponde ao medidor cadastrado", 422);
    }
    if (!medidor.ativo) throw new ErroBlockchain("medidor inativo", 422);
    if (medidor.chavePublica === `0x${"00".repeat(32)}`) throw new ErroBlockchain("dispositivo não provisionado", 422);

    const confirmada = await reconciliarLeituraConfirmada(blockchain, leitura, medidor, hashDados);
    if (confirmada) return confirmada;

    if (leitura.timestamp <= medidor.ultimoTimestamp) {
        throw new ErroBlockchain("o timestamp precisa aumentar", 409);
    }
    if (leitura.energiaWh < medidor.ultimaEnergiaWh) {
        throw new ErroBlockchain("o contador de energia diminuiu", 409);
    }

    const chave = chavePendente(blockchain, leitura.idMedidor);
    const pendente = enviosPendentes.get(chave);
    if (pendente && pendente.sequencia === leitura.sequencia && pendente.hashDados === hashDados) {
        if (await isTransacaoConhecida(blockchain, pendente.hashTransacao)) {
            return aguardarEnvio(blockchain, leitura, hashDados, pendente.hashTransacao);
        }
        // O nó esqueceu a transação anterior (reiniciou, por exemplo): envia de novo.
        enviosPendentes.delete(chave);
    }

    let hashTransacao: Hash;
    try {
        const { request } = await blockchain.clienteCarteira.simulateContract({
            address: blockchain.enderecoRegistro,
            abi: abiRegistroEnergia,
            functionName: "registrarLeitura",
            account: blockchain.conta,
            // Anvil ocioso não minera, então em "latest" o bloco fica com o horário de horas atrás (período de 24 h)
            // e a checagem de timestamp futuro recusaria uma leitura atual. "pending" já usa o horário de agora.
            blockTag: "pending",
            args: [
                leitura.idMedidor,
                leitura.timestamp,
                leitura.tensaoMv,
                leitura.correnteMa,
                leitura.potenciaAtivaMw,
                leitura.energiaWh,
                leitura.fatorPotencia,
                leitura.sequencia,
                leitura.violacaoDetectada,
                hashDados,
            ],
        });
        hashTransacao = await blockchain.clienteCarteira.writeContract(request);
    } catch (erro) {
        const motivo = motivoRevert(erro);
        if (motivo === undefined) {
            throw new ErroBlockchain(`Não foi possível enviar a leitura: ${formatarErro(erro)}`, 502);
        }
        // Um envio idêntico em paralelo pode ter avançado o estado entre a reconciliação e a simulação.
        const corrida = await reconciliarLeituraConfirmada(blockchain, leitura, await getEstadoMedidor(blockchain, leitura.idMedidor), hashDados);
        if (corrida) return corrida;
        throw new ErroBlockchain(`RegistroEnergia recusou a leitura: ${motivo}`, 422);
    }

    enviosPendentes.set(chave, { sequencia: leitura.sequencia, hashDados, hashTransacao });
    return aguardarEnvio(blockchain, leitura, hashDados, hashTransacao);
}

/** Timeout vira 504 (reenviar); revert reconcilia e, se não estiver confirmada, vira 502. */
async function aguardarEnvio(
    blockchain: Blockchain,
    leitura: LeituraValidada,
    hashDados: Hex,
    hashTransacao: Hash,
): Promise<LeituraRegistrada> {
    const chave = chavePendente(blockchain, leitura.idMedidor);
    let estado: "success" | "reverted";
    try {
        const recibo = await blockchain.clientePublico.waitForTransactionReceipt({
            hash: hashTransacao,
            timeout: blockchain.prazoTransacaoMs,
        });
        estado = recibo.status;
    } catch (erro) {
        // A entrada pendente fica: a transação foi transmitida e ainda pode ser minerada.
        if (erro instanceof WaitForTransactionReceiptTimeoutError) {
            throw new ErroBlockchain(`a confirmação da transação expirou, reenvie a mesma leitura: ${hashTransacao}`, 504);
        }
        throw new ErroBlockchain(`Não foi possível confirmar a transação ${hashTransacao}: ${formatarErro(erro)}`, 502);
    }

    enviosPendentes.delete(chave);
    if (estado === "success") return { estado: "registrada", hashTransacao, hashDados };

    const confirmada = await reconciliarLeituraConfirmada(blockchain, leitura, await getEstadoMedidor(blockchain, leitura.idMedidor), hashDados);
    if (confirmada) return confirmada;
    throw new ErroBlockchain(`a transação do RegistroEnergia reverteu, reenvie a mesma leitura: ${hashTransacao}`, 502);
}

/**
 * Devolve um resultado quando esta leitura exata (medidor, sequência e hashDados) já é a última confirmada; null
 * quando a sequência ainda não foi usada. Qualquer outro conflito é 409.
 */
async function reconciliarLeituraConfirmada(
    blockchain: Blockchain,
    leitura: LeituraValidada,
    medidor: EstadoMedidor,
    hashDados: Hex,
): Promise<LeituraRegistrada | null> {
    if (leitura.sequencia > medidor.ultimaSequencia) return null;
    if (leitura.sequencia < medidor.ultimaSequencia) {
        throw new ErroBlockchain("a sequência está atrás do estado confirmado do medidor", 409);
    }

    const ultima = await lerContrato<UltimaLeitura>(blockchain, "getUltimaLeitura", [leitura.idMedidor]);
    if (ultima.sequencia !== leitura.sequencia || ultima.hashDados.toLowerCase() !== hashDados.toLowerCase()) {
        throw new ErroBlockchain("conflito de sequência: outra leitura já foi registrada com esta sequência", 409);
    }
    enviosPendentes.delete(chavePendente(blockchain, leitura.idMedidor));
    return { estado: "ja-registrada", hashTransacao: null, hashDados };
}

/** `keccak256(abi.encode(...))`, igual a `RegistroEnergia.calcularHashDados`. */
export function calcularHashDados(leitura: LeituraValidada): Hex {
    return keccak256(
        encodeAbiParameters(parametrosHashDados, [
            leitura.idMedidor,
            leitura.timestamp,
            leitura.tensaoMv,
            leitura.correnteMa,
            leitura.potenciaAtivaMw,
            leitura.energiaWh,
            leitura.fatorPotencia,
            leitura.sequencia,
            leitura.violacaoDetectada,
        ]),
    );
}

async function isTransacaoConhecida(blockchain: Blockchain, hash: Hash): Promise<boolean> {
    try {
        await blockchain.clientePublico.getTransaction({ hash });
        return true;
    } catch (erro) {
        if (erro instanceof TransactionNotFoundError) return false;
        throw new ErroBlockchain(`Não foi possível consultar a transação pendente ${hash}: ${formatarErro(erro)}`, 502);
    }
}

async function lerContrato<T>(blockchain: Blockchain, functionName: string, args: readonly unknown[]): Promise<T> {
    try {
        return await blockchain.clientePublico.readContract({
            address: blockchain.enderecoRegistro,
            abi: abiRegistroEnergia,
            functionName,
            args,
        }) as T;
    } catch (erro) {
        throw new ErroBlockchain(`Não foi possível ler ${functionName}: ${formatarErro(erro)}`, 502);
    }
}

/** Nome do erro customizado do revert; `undefined` quando a falha não é revert (RPC, rede). */
function motivoRevert(erro: unknown): string | undefined {
    if (!(erro instanceof BaseError)) return undefined;
    const revert = erro.walk((causa) => causa instanceof ContractFunctionRevertedError);
    if (!(revert instanceof ContractFunctionRevertedError)) return undefined;
    return revert.data?.errorName ?? revert.reason ?? "reverteu";
}

// Inclui o endereço do contrato para não misturar implantações diferentes no mesmo processo.
function chavePendente(blockchain: Blockchain, idMedidor: bigint): string {
    return `${blockchain.enderecoRegistro.toLowerCase()}:${idMedidor}`;
}

/**
 * @throws ErroBlockchain 422 quando o contrato reverte (`MedidorInvalido`, por exemplo); 502 em falha de RPC ou
 *         rede, que é transitória e faz o ESP32 reenviar.
 */
export async function getEstadoMedidor(blockchain: Blockchain, idMedidor: bigint): Promise<EstadoMedidor> {
    try {
        const medidor = await blockchain.clientePublico.readContract({
            address: blockchain.enderecoRegistro,
            abi: abiRegistroEnergia,
            functionName: "getMedidor",
            args: [idMedidor],
        });
        return medidor as EstadoMedidor;
    } catch (erro) {
        throw new ErroBlockchain(`Não foi possível ler o medidor ${idMedidor}: ${formatarErro(erro)}`, codigoFalhaIdentidade(erro));
    }
}

/** Medidor do `idDispositivo` do certificado. @throws ErroBlockchain 422 se não cadastrado ou em revert; 502 em falha de RPC. */
export async function getEstadoMedidorPorDispositivo(blockchain: Blockchain, idDispositivo: string): Promise<EstadoMedidor> {
    const idDispositivoBytes32 = stringToHex(idDispositivo, { size: 32 });
    try {
        const idMedidor = await blockchain.clientePublico.readContract({
            address: blockchain.enderecoRegistro,
            abi: abiRegistroEnergia,
            functionName: "medidorDoDispositivo",
            args: [idDispositivoBytes32],
        }) as bigint;
        if (idMedidor === 0n) throw new ErroBlockchain("o dispositivo do certificado não está cadastrado", 422);
        return await getEstadoMedidor(blockchain, idMedidor);
    } catch (erro) {
        if (erro instanceof ErroBlockchain) throw erro;
        throw new ErroBlockchain(`Não foi possível identificar o dispositivo do certificado: ${formatarErro(erro)}`, codigoFalhaIdentidade(erro));
    }
}

// Revert é resposta definitiva sobre este medidor (422); o resto é transitório (502).
function codigoFalhaIdentidade(erro: unknown): number {
    return motivoRevert(erro) === undefined ? 502 : 422;
}

/**
 * Envia `provisionarDispositivo` e espera o recibo, sem timeout próprio (usa o padrão do viem).
 * @throws ErroBlockchain 502 em revert ou falha de RPC.
 */
export async function provisionarDispositivo(blockchain: Blockchain, idMedidor: bigint, chavePublica: Hex): Promise<Hash> {
    try {
        const { request } = await blockchain.clienteCarteira.simulateContract({
            address: blockchain.enderecoRegistro,
            abi: abiRegistroEnergia,
            functionName: "provisionarDispositivo",
            account: blockchain.conta,
            args: [idMedidor, chavePublica],
        });
        const hashTransacao = await blockchain.clienteCarteira.writeContract(request);
        const recibo = await blockchain.clientePublico.waitForTransactionReceipt({ hash: hashTransacao });
        if (recibo.status !== "success") {
            throw new ErroBlockchain(`a transação de ativação no RegistroEnergia reverteu: ${hashTransacao}`);
        }
        return hashTransacao;
    } catch (erro) {
        if (erro instanceof ErroBlockchain) throw erro;
        throw new ErroBlockchain(`RegistroEnergia recusou a ativação: ${formatarErro(erro)}`);
    }
}

function formatarErro(erro: unknown): string {
    if (erro instanceof Error) return erro.message;
    return String(erro);
}
