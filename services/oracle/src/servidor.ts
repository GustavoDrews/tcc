import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type RequestListener, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { TLSSocket } from "node:tls";
import { verificarAssinaturaDispositivo } from "./autenticacao.js";
import {
    carregarConfig,
    criarBlockchain,
    ErroBlockchain,
    garantirOracleAutorizado,
    garantirRegistroDisponivel,
    getEstadoMedidor,
    getEstadoMedidorPorDispositivo,
    provisionarDispositivo,
    registrarLeitura,
    type Blockchain,
} from "./blockchain.js";
import { gravarCsrAtivacao, verificarCsrAtivacao } from "./ativacao-csr.js";
import { ArmazenamentoTokensAtivacao } from "./ativacao-tokens.js";
import { verificarProvaAtivacao } from "./ativacao.js";
import type { AtivacaoValidada, ConfigOracle, RespostaAtivacao, RespostaConfigDispositivo, RespostaErro, RespostaLeitura } from "./tipos.js";
import {
    ErroValidacao,
    PADRAO_ID_DISPOSITIVO,
    validarPayloadAtivacao,
    validarPayloadLeitura,
} from "./validacao.js";

// O maior corpo legítimo é a ativação com CSR (até 8 KiB).
const maxBytesCorpo = 32 * 1024;
const travasDispositivo = new Map<string, Promise<void>>();
const chaveNaoProvisionada = `0x${"00".repeat(32)}`;
const prefixoSan = "urn:tcc:dispositivo:";

/** Erro da ativação com código HTTP próprio: 400 sem HTTPS, 401 token inválido, 409 já provisionado. */
export class ErroAtivacao extends Error {
    constructor(mensagem: string, public readonly codigoHttp: number) {
        super(mensagem);
        this.name = "ErroAtivacao";
    }
}

/**
 * Handler de um dos dois listeners. `leituras` atende `/leituras` e `/config-dispositivo` só com mTLS; a identidade
 * vem do URI SAN do certificado e precisa bater com o corpo e com o cadastro on-chain. `ativacao` atende
 * `/ativacao` em HTTPS sem certificado de cliente (bootstrap com token). `ErroValidacao` vira 422, os outros erros
 * conhecidos usam o próprio código e o resto vira 400. A resposta só leva a mensagem pública; o detalhe vai ao log.
 */
export function criarHandlerOracle(config: ConfigOracle, rota: "leituras" | "ativacao" = "leituras"): RequestListener {
    const blockchain = criarBlockchain(config);
    const tokens = new ArmazenamentoTokensAtivacao(config.caminhoTokensAtivacao);

    return async (requisicao, resposta) => {
        try {
            const caminhos = rota === "leituras" ? ["/leituras", "/config-dispositivo"] : ["/ativacao"];
            if (requisicao.method !== "POST" || !caminhos.includes(requisicao.url ?? "")) {
                enviarJson(resposta, 404, { sucesso: false, erro: "Não encontrado" });
                return;
            }

            if (rota === "ativacao") {
                if (!(requisicao.socket instanceof TLSSocket) || !requisicao.socket.encrypted) {
                    throw new ErroAtivacao("a ativação exige HTTPS", 400);
                }
                const ativacao = validarPayloadAtivacao(await lerJson(requisicao));
                await comTravaDispositivo(`medidor:${ativacao.idMedidor}`, async () => {
                    await ativarDispositivo(blockchain, tokens, config, ativacao);
                    enviarJson(resposta, 201, {
                        sucesso: true,
                        idDispositivo: ativacao.idDispositivo,
                        idMedidor: ativacao.idMedidor.toString(),
                        provisionado: true,
                    });
                });
                return;
            }

            const idDispositivoCertificado = getIdDispositivoAutenticado(requisicao);
            if (requisicao.url === "/config-dispositivo") {
                await responderConfigDispositivo(blockchain, idDispositivoCertificado, requisicao, resposta);
                return;
            }
            await garantirOracleAutorizado(blockchain);
            const medidorCertificado = await getEstadoMedidorPorDispositivo(blockchain, idDispositivoCertificado);
            if (!medidorCertificado.ativo) throw new ErroValidacao("medidor inativo");
            if (medidorCertificado.chavePublica === chaveNaoProvisionada) {
                throw new ErroValidacao("dispositivo não provisionado");
            }

            const leitura = validarPayloadLeitura(await lerJson(requisicao));
            if (leitura.idDispositivo !== idDispositivoCertificado) {
                throw new ErroValidacao("idDispositivo não corresponde à identidade do certificado de cliente");
            }
            if (leitura.idMedidor !== medidorCertificado.id) {
                throw new ErroValidacao("idMedidor não corresponde à identidade do certificado de cliente");
            }
            console.log(`[Oracle] Leitura recebida: medidor=${leitura.idMedidor} dispositivo=${leitura.idDispositivo} sequencia=${leitura.sequencia}`);

            await comTravaDispositivo(idDispositivoCertificado, async () => {
                await garantirOracleAutorizado(blockchain);
                const medidor = await getEstadoMedidorPorDispositivo(blockchain, idDispositivoCertificado);
                if (medidor.idDispositivo.toLowerCase() !== leitura.idDispositivoBytes32.toLowerCase()) {
                    throw new ErroValidacao("idDispositivo não corresponde ao idMedidor cadastrado");
                }
                if (!medidor.ativo) throw new ErroValidacao("medidor inativo");
                if (medidor.chavePublica === chaveNaoProvisionada) {
                    throw new ErroValidacao("dispositivo não provisionado");
                }
                verificarAssinaturaDispositivo(leitura, medidor.chavePublica);
                console.log(`[Oracle] Assinatura do dispositivo conferida: dispositivo=${leitura.idDispositivo}`);
                console.log("[Oracle] Enviando transação...");
                const resultado = await registrarLeitura(blockchain, leitura);
                console.log(resultado.estado === "registrada"
                    ? `[Oracle] Transação confirmada: ${resultado.hashTransacao}`
                    : `[Oracle] Leitura já confirmada on-chain: medidor=${leitura.idMedidor} sequencia=${leitura.sequencia}`);

                const corpo: RespostaLeitura = {
                    sucesso: true,
                    estado: resultado.estado,
                    hashTransacao: resultado.hashTransacao,
                    idDispositivo: leitura.idDispositivo,
                    sequencia: leitura.sequencia.toString(),
                };
                enviarJson(resposta, resultado.estado === "registrada" ? 201 : 200, corpo);
            });
        } catch (erro) {
            const codigo = erro instanceof ErroAtivacao ? erro.codigoHttp
                : erro instanceof ErroValidacao ? 422
                    : erro instanceof ErroBlockchain ? erro.codigoHttp : 400;
            enviarJson(resposta, codigo, { sucesso: false, erro: mensagemErroPublica(erro, codigo) });
            console.error(`[Oracle] Requisição falhou: ${erro instanceof Error ? erro.message : String(erro)}`);
        }
    };
}

/**
 * B5 (docs/seguranca.md): validação, ativação e recusas 4xx da blockchain têm texto escrito pelo Oracle e voltam
 * como estão. 5xx e erros inesperados podem trazer texto do viem (URL do RPC com chave de API) ou caminhos de
 * arquivo, então viram mensagem fixa. O 504 é exceção: só traz o hash público e o pedido de reenvio.
 */
export function mensagemErroPublica(erro: unknown, codigo: number): string {
    if (erro instanceof ErroValidacao || erro instanceof ErroAtivacao) return erro.message;
    if (erro instanceof ErroBlockchain) {
        if (codigo < 500 || codigo === 504) return erro.message;
        return codigo === 502 ? "blockchain indisponível, tente de novo mais tarde" : "erro interno do Oracle";
    }
    return "erro inesperado na requisição";
}

/**
 * Devolve a trava de violação on-chain para o dispositivo soltar a dele quando a distribuidora regulariza. O
 * certificado é a identidade; o corpo é descartado e a consulta só lê o contrato.
 */
async function responderConfigDispositivo(
    blockchain: Blockchain,
    idDispositivo: string,
    requisicao: IncomingMessage,
    resposta: ServerResponse,
): Promise<void> {
    await lerCorpo(requisicao);
    const medidor = await getEstadoMedidorPorDispositivo(blockchain, idDispositivo);
    if (medidor.chavePublica === chaveNaoProvisionada) throw new ErroValidacao("dispositivo não provisionado");

    const corpo: RespostaConfigDispositivo = {
        sucesso: true,
        idMedidor: medidor.id.toString(),
        violacaoDetectada: medidor.violacaoDetectada,
    };
    enviarJson(resposta, 200, corpo);
}

/**
 * Token de uso único, vínculo idMedidor e idDispositivo, prova Ed25519, CSR e `provisionarDispositivo`. Reenviar a
 * mesma chave para um medidor já provisionado é aceito (renova o CSR TLS); chave diferente dá 409. O token só é
 * consumido depois que tudo deu certo.
 */
async function ativarDispositivo(
    blockchain: Blockchain,
    tokens: ArmazenamentoTokensAtivacao,
    config: ConfigOracle,
    ativacao: AtivacaoValidada,
): Promise<void> {
    const token = tokens.buscar(ativacao.tokenAtivacao);
    if (!token) throw new ErroAtivacao("token de ativação inválido, vencido ou já usado", 401);
    if (token.idMedidor !== ativacao.idMedidor) throw new ErroValidacao("o token de ativação não é deste idMedidor");

    const medidor = await getEstadoMedidor(blockchain, ativacao.idMedidor);
    if (!medidor.ativo) throw new ErroValidacao("medidor inativo");
    if (medidor.idDispositivo.toLowerCase() !== ativacao.idDispositivoBytes32.toLowerCase()) {
        throw new ErroValidacao("idDispositivo não corresponde ao idMedidor cadastrado");
    }
    if (medidor.chavePublica !== chaveNaoProvisionada && medidor.chavePublica.toLowerCase() !== ativacao.chavePublica.toLowerCase()) {
        throw new ErroAtivacao("o medidor já foi provisionado", 409);
    }

    verificarProvaAtivacao(ativacao);
    verificarCsrAtivacao(ativacao);
    await garantirOracleAutorizado(blockchain);
    if (medidor.chavePublica === chaveNaoProvisionada) {
        await provisionarDispositivo(blockchain, ativacao.idMedidor, ativacao.chavePublica);
    }
    gravarCsrAtivacao(config.dirCsrAtivacao, ativacao);
    tokens.consumir(ativacao.tokenAtivacao);
    console.log(`[Oracle] CSR da ativação gravado: medidor=${ativacao.idMedidor} dispositivo=${ativacao.idDispositivo}`);
}

/** HTTP sem TLS, só para os testes (a ativação recusa conexão sem TLS). */
export function criarServidorHttpOracle(config: ConfigOracle) {
    return createHttpServer(criarHandlerOracle(config, "ativacao"));
}

/** Leituras e configuração: HTTPS com certificado de cliente obrigatório (mTLS), sem fallback. */
export function criarServidorOracle(config: ConfigOracle) {
    return createHttpsServer({
        cert: readFileSync(config.tlsCaminhoCert),
        key: readFileSync(config.tlsCaminhoChave),
        ca: readFileSync(config.tlsCaminhoCaCliente),
        requestCert: true,
        rejectUnauthorized: true,
    }, criarHandlerOracle(config, "leituras"));
}

/** Ativação: HTTPS autenticado só do lado do servidor; o dispositivo se prova pelo token e pela Ed25519. */
export function criarServidorAtivacaoOracle(config: ConfigOracle) {
    return createHttpsServer({
        cert: readFileSync(config.tlsCaminhoCert),
        key: readFileSync(config.tlsCaminhoChave),
    }, criarHandlerOracle(config, "ativacao"));
}

/** Fila por chave (dispositivo ou medidor) dentro deste processo. */
async function comTravaDispositivo(chave: string, operacao: () => Promise<void>): Promise<void> {
    // Serializa identidade, sequência e envio da transação de um dispositivo, senão dois replays simultâneos correm.
    const anterior = travasDispositivo.get(chave) ?? Promise.resolve();
    let liberar!: () => void;
    const atual = new Promise<void>((resolve) => { liberar = resolve; });
    const enfileirada = anterior.then(() => atual);
    travasDispositivo.set(chave, enfileirada);
    await anterior;
    try {
        await operacao();
    } finally {
        liberar();
        if (travasDispositivo.get(chave) === enfileirada) travasDispositivo.delete(chave);
    }
}

/** @throws ErroValidacao acima de `maxBytesCorpo`. */
async function lerCorpo(requisicao: IncomingMessage): Promise<Buffer> {
    const pedacos: Buffer[] = [];
    let tamanho = 0;

    for await (const pedaco of requisicao) {
        const buffer = Buffer.isBuffer(pedaco) ? pedaco : Buffer.from(pedaco);
        tamanho += buffer.length;
        if (tamanho > maxBytesCorpo) throw new ErroValidacao("corpo da requisição grande demais");
        pedacos.push(buffer);
    }
    return Buffer.concat(pedacos);
}

async function lerJson(requisicao: IncomingMessage): Promise<unknown> {
    try {
        return JSON.parse((await lerCorpo(requisicao)).toString("utf8"));
    } catch (erro) {
        if (erro instanceof ErroValidacao) throw erro;
        throw new ErroValidacao("o corpo da requisição precisa ser JSON válido");
    }
}

function enviarJson(resposta: ServerResponse, codigo: number, corpo: RespostaLeitura | RespostaConfigDispositivo | RespostaAtivacao | RespostaErro) {
    const conteudo = JSON.stringify(corpo);
    resposta.writeHead(codigo, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(conteudo),
    });
    resposta.end(conteudo);
}

/** Valida a configuração, confirma o contrato no RPC e abre os dois listeners. */
export async function iniciarServidor() {
    const config = carregarConfig();
    const blockchain = criarBlockchain(config);
    await garantirRegistroDisponivel(blockchain);

    const servidor = criarServidorOracle(config);
    servidor.listen(config.porta, config.hostEscuta, () => {
        console.log(`[Oracle] Leituras e configuração (HTTPS mTLS) em ${config.hostEscuta}:${config.porta}`);
        console.log(`[Oracle] Carteira: ${blockchain.conta.address}`);
        console.log(`[Oracle] RegistroEnergia: ${config.enderecoRegistro}`);
    });
    const servidorAtivacao = criarServidorAtivacaoOracle(config);
    servidorAtivacao.listen(config.portaAtivacao, config.hostEscuta, () => {
        console.log(`[Oracle] Ativação (HTTPS) em ${config.hostEscuta}:${config.portaAtivacao}`);
    });
    return { servidor, servidorAtivacao };
}

/**
 * `idDispositivo` do único URI SAN `urn:tcc:dispositivo:<id>` do certificado de cliente, já validado pelo TLS, com o
 * mesmo `PADRAO_ID_DISPOSITIVO` da ativação e das leituras.
 * @throws ErroValidacao sem mTLS autorizado ou com SAN inválido.
 */
function getIdDispositivoAutenticado(requisicao: IncomingMessage): string {
    if (!(requisicao.socket instanceof TLSSocket) || !requisicao.socket.encrypted || !requisicao.socket.authorized) {
        throw new ErroValidacao("certificado de cliente mTLS obrigatório");
    }

    const certificadoPar = requisicao.socket.getPeerCertificate();
    if (!certificadoPar.raw) throw new ErroValidacao("certificado de cliente ausente");
    const certificado = new X509Certificate(certificadoPar.raw);
    const sansUri = (certificado.subjectAltName ?? "")
        .split(", ")
        .filter((entrada) => entrada.startsWith("URI:"))
        .map((entrada) => entrada.slice(4));
    if (sansUri.length !== 1 || !sansUri[0].startsWith(prefixoSan)) {
        throw new ErroValidacao("o certificado de cliente precisa ter um único URI SAN de dispositivo");
    }

    const idDispositivo = sansUri[0].slice(prefixoSan.length);
    if (!PADRAO_ID_DISPOSITIVO.test(idDispositivo)) {
        throw new ErroValidacao("identidade de dispositivo inválida no certificado de cliente");
    }
    return idDispositivo;
}

if (import.meta.url === `file://${process.argv[1]}`) {
    iniciarServidor().catch((erro: unknown) => {
        const mensagem = erro instanceof Error ? erro.message : String(erro);
        console.error(`[Oracle] Falha ao iniciar: ${mensagem}`);
        process.exitCode = 1;
    });
}
