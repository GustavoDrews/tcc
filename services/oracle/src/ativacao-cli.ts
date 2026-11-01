import "dotenv/config";
import {
    carregarConfig,
    criarBlockchain,
    garantirOracleAutorizado,
    garantirRegistroDisponivel,
    getEstadoMedidor,
} from "./blockchain.js";
import { ArmazenamentoTokensAtivacao } from "./ativacao-tokens.js";

/**
 * `npm run ativacao:criar -- --id-medidor <id> [--apenas-tls]`. Sem `--apenas-tls`, o medidor tem que estar ativo e
 * sem chave; com ele, já provisionado (renova o certificado TLS e mantém a chave Ed25519).
 */
async function main(): Promise<void> {
    const argumentos = process.argv.slice(2);
    const posicaoMedidor = argumentos.indexOf("--id-medidor");
    const apenasTls = argumentos.includes("--apenas-tls");
    const textoIdMedidor = posicaoMedidor >= 0 ? argumentos[posicaoMedidor + 1] : undefined;
    if (!textoIdMedidor || !/^\d+$/.test(textoIdMedidor) || BigInt(textoIdMedidor) === 0n) {
        throw new Error("Uso: npm run ativacao:criar -- --id-medidor <inteiro positivo>");
    }

    const idMedidor = BigInt(textoIdMedidor);
    const config = carregarConfig();
    const blockchain = criarBlockchain(config);
    await garantirRegistroDisponivel(blockchain);
    await garantirOracleAutorizado(blockchain);

    const medidor = await getEstadoMedidor(blockchain, idMedidor);
    if (!medidor.ativo) throw new Error(`Medidor ${idMedidor} está inativo`);
    const provisionado = medidor.chavePublica !== `0x${"00".repeat(32)}`;
    if (apenasTls && !provisionado) throw new Error(`Medidor ${idMedidor} ainda não foi provisionado`);
    if (!apenasTls && provisionado) throw new Error(`Medidor ${idMedidor} já foi provisionado`);

    const token = new ArmazenamentoTokensAtivacao(config.caminhoTokensAtivacao)
        .criar(idMedidor, config.validadeTokenAtivacaoSegundos);
    const expiraEm = new Date(Date.now() + config.validadeTokenAtivacaoSegundos * 1000).toISOString();
    console.log(`Token de ativação: ${token}`);
    console.log(`Medidor: ${idMedidor}`);
    console.log(`Expira em: ${expiraEm}`);
}

main().catch((erro: unknown) => {
    const mensagem = erro instanceof Error ? erro.message : String(erro);
    console.error(`[Ativacao] ${mensagem}`);
    process.exitCode = 1;
});
