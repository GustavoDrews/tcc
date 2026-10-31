import { describe, expect, it } from "vitest";
import { ErroBlockchain } from "../src/blockchain.js";
import { ErroAtivacao, mensagemErroPublica } from "../src/servidor.js";
import { ErroValidacao } from "../src/validacao.js";

// Texto típico do viem numa falha de RPC: traz a URL do nó (e a chave de API, se houver).
const detalheViem = "HTTP request failed.\n\nURL: https://rpc.example/v3/secret-api-key\nDetails: fetch failed";

describe("mensagemErroPublica (B5)", () => {
    it("mantém as mensagens do próprio Oracle em validação, ativação e recusas 4xx da blockchain", () => {
        expect(mensagemErroPublica(new ErroValidacao("campo ausente: sequencia"), 422)).toBe("campo ausente: sequencia");
        expect(mensagemErroPublica(new ErroAtivacao("o medidor já foi provisionado", 409), 409)).toBe("o medidor já foi provisionado");
        expect(mensagemErroPublica(new ErroBlockchain("conflito de sequência: x", 409), 409)).toBe("conflito de sequência: x");
        expect(mensagemErroPublica(new ErroBlockchain("RegistroEnergia recusou a leitura: ViolacaoJaDetectada", 422), 422))
            .toBe("RegistroEnergia recusou a leitura: ViolacaoJaDetectada");
        expect(mensagemErroPublica(new ErroBlockchain("a confirmação da transação expirou, reenvie a mesma leitura: 0xab", 504), 504))
            .toContain("reenvie a mesma leitura");
    });

    it("esconde detalhes de RPC e internos em 5xx e erros inesperados", () => {
        const rpc = mensagemErroPublica(new ErroBlockchain(`Não foi possível ler o medidor 1: ${detalheViem}`, 502), 502);
        const config = mensagemErroPublica(new ErroBlockchain("RegistroEnergia não tem bytecode no endereço configurado", 500), 500);
        const inesperado = mensagemErroPublica(new Error("EACCES: permission denied, open '/repo/data/tokens-ativacao.json'"), 400);
        expect(rpc).toBe("blockchain indisponível, tente de novo mais tarde");
        expect(config).toBe("erro interno do Oracle");
        expect(inesperado).toBe("erro inesperado na requisição");
        expect(mensagemErroPublica("não é um Error", 400)).toBe("erro inesperado na requisição");
        for (const mensagem of [rpc, config, inesperado]) expect(mensagem).not.toMatch(/rpc\.example|secret|\/repo/);
    });
});
