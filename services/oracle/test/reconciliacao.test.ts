import abiRegistroEnergiaJson from "@tcc/abi/RegistroEnergia.json" with { type: "json" };
import {
    ContractFunctionExecutionError,
    ContractFunctionRevertedError,
    encodeErrorResult,
    stringToHex,
    TransactionNotFoundError,
    WaitForTransactionReceiptTimeoutError,
    type Abi,
    type Hash,
    type Hex,
} from "viem";
import { describe, expect, it } from "vitest";
import {
    calcularHashDados,
    ErroBlockchain,
    getEstadoMedidor,
    getEstadoMedidorPorDispositivo,
    registrarLeitura,
    type Blockchain,
} from "../src/blockchain.js";
import type { LeituraValidada } from "../src/tipos.js";

const abi = abiRegistroEnergiaJson as Abi;
let contadorRegistros = 0;

interface EstadoFalso {
    medidor: {
        id: bigint;
        idDispositivo: Hex;
        chavePublica: Hex;
        ativo: boolean;
        violacaoDetectada: boolean;
        ultimaSequencia: bigint;
        ultimoTimestamp: bigint;
        ultimaEnergiaWh: bigint;
    };
    ultima: { sequencia: bigint; hashDados: Hex } | null;
    transacoesConhecidas: Set<Hash>;
    recibo: (hash: Hash) => Promise<{ status: "success" | "reverted" }>;
    erroSimulacao?: unknown;
    // Falha injetada nas leituras de identidade (getMedidor / medidorDoDispositivo).
    erroLeitura?: unknown;
    medidorDoDispositivo?: bigint;
}

function leitura(alteracoes: Partial<LeituraValidada> = {}): LeituraValidada {
    return {
        idMedidor: 1n,
        idDispositivo: "ESP-001",
        idDispositivoBytes32: stringToHex("ESP-001", { size: 32 }),
        sequencia: 5n,
        timestamp: 1_700_086_400n,
        tensaoMv: 220000n,
        correnteMa: 1000n,
        potenciaAtivaMw: 220000000n,
        energiaWh: 5280n,
        fatorPotencia: 1000,
        violacaoDetectada: false,
        assinatura: `0x${"11".repeat(64)}`,
        ...alteracoes,
    };
}

function blockchainFalsa() {
    const chamadas = { simulacoes: 0, escritas: 0, esperas: 0 };
    const estado: EstadoFalso = {
        medidor: {
            id: 1n,
            idDispositivo: stringToHex("ESP-001", { size: 32 }),
            chavePublica: `0x${"22".repeat(32)}`,
            ativo: true,
            violacaoDetectada: false,
            ultimaSequencia: 4n,
            ultimoTimestamp: 1_700_000_000n,
            ultimaEnergiaWh: 0n,
        },
        ultima: null,
        transacoesConhecidas: new Set(),
        recibo: async () => ({ status: "success" }),
    };
    // Um endereço de registro por teste isola o mapa de pendências do módulo.
    contadorRegistros += 1;
    const enderecoRegistro = `0x${contadorRegistros.toString(16).padStart(40, "0")}` as Hex;

    const blockchain = {
        conta: { address: "0x00000000000000000000000000000000000000aa" },
        enderecoRegistro,
        prazoTransacaoMs: 5,
        clientePublico: {
            readContract: async ({ functionName }: { functionName: string }) => {
                if ((functionName === "getMedidor" || functionName === "medidorDoDispositivo") && estado.erroLeitura) {
                    throw estado.erroLeitura;
                }
                if (functionName === "getMedidor") return { ...estado.medidor };
                if (functionName === "medidorDoDispositivo") return estado.medidorDoDispositivo ?? estado.medidor.id;
                if (functionName === "getUltimaLeitura" && estado.ultima) return { ...estado.ultima };
                throw new Error(`leitura inesperada ${functionName}`);
            },
            waitForTransactionReceipt: async ({ hash }: { hash: Hash }) => {
                chamadas.esperas += 1;
                return estado.recibo(hash);
            },
            getTransaction: async ({ hash }: { hash: Hash }) => {
                if (!estado.transacoesConhecidas.has(hash)) throw new TransactionNotFoundError({ hash });
                return { hash };
            },
        },
        clienteCarteira: {
            simulateContract: async (request: unknown) => {
                chamadas.simulacoes += 1;
                if (estado.erroSimulacao) throw estado.erroSimulacao;
                return { request };
            },
            writeContract: async () => {
                chamadas.escritas += 1;
                const hash = `0x${chamadas.escritas.toString(16).padStart(64, "0")}` as Hash;
                estado.transacoesConhecidas.add(hash);
                return hash;
            },
        },
    } as unknown as Blockchain;

    // Simula a mineração: o estado do contrato passa a refletir a leitura.
    const confirmar = (confirmada: LeituraValidada) => {
        estado.medidor.ultimaSequencia = confirmada.sequencia;
        estado.medidor.ultimoTimestamp = confirmada.timestamp;
        estado.medidor.ultimaEnergiaWh = confirmada.energiaWh;
        estado.ultima = { sequencia: confirmada.sequencia, hashDados: calcularHashDados(confirmada) };
    };
    return { blockchain, estado, chamadas, confirmar };
}

function expirar(hash: Hash): Promise<never> {
    return Promise.reject(new WaitForTransactionReceiptTimeoutError({ hash }));
}

async function esperarCodigo(promessa: Promise<unknown>, codigoHttp: number, mensagem?: RegExp) {
    const erro = await promessa.then(() => undefined, (capturado: unknown) => capturado);
    expect(erro).toBeInstanceOf(ErroBlockchain);
    expect((erro as ErroBlockchain).codigoHttp).toBe(codigoHttp);
    if (mensagem) expect((erro as ErroBlockchain).message).toMatch(mensagem);
}

function erroRevert(errorName: string, functionName = "registrarLeitura") {
    const data = encodeErrorResult({ abi, errorName });
    const revert = new ContractFunctionRevertedError({ abi, data, functionName });
    return new ContractFunctionExecutionError(revert, { abi, functionName, args: [] });
}

describe("consulta da identidade do dispositivo (B2)", () => {
    it("trata falha de RPC ao ler o medidor como 502 transitório, para o dispositivo reenviar a mesma leitura", async () => {
        const { blockchain, estado, chamadas } = blockchainFalsa();
        estado.erroLeitura = new Error("connection refused");
        await esperarCodigo(getEstadoMedidor(blockchain, 1n), 502, /Não foi possível ler o medidor 1/);
        await esperarCodigo(getEstadoMedidorPorDispositivo(blockchain, "ESP-001"), 502, /Não foi possível identificar o dispositivo do certificado/);
        await esperarCodigo(registrarLeitura(blockchain, leitura()), 502);
        expect(chamadas.simulacoes).toBe(0);
    });

    it("mantém revert do contrato e dispositivo não cadastrado como 422 definitivo", async () => {
        const { blockchain, estado } = blockchainFalsa();
        estado.erroLeitura = erroRevert("MedidorInvalido", "getMedidor");
        await esperarCodigo(getEstadoMedidor(blockchain, 99n), 422, /MedidorInvalido/);

        estado.erroLeitura = undefined;
        estado.medidorDoDispositivo = 0n;
        await esperarCodigo(getEstadoMedidorPorDispositivo(blockchain, "ESP-404"), 422, /não está cadastrado/);
    });
});

describe("reconciliação de registrarLeitura", () => {
    it("envia uma leitura nova uma vez e responde registrada", async () => {
        const { blockchain, chamadas } = blockchainFalsa();
        const resultado = await registrarLeitura(blockchain, leitura());

        expect(resultado.estado).toBe("registrada");
        expect(resultado.hashTransacao).toMatch(/^0x[0-9a-f]{64}$/);
        expect(resultado.hashDados).toBe(calcularHashDados(leitura()));
        expect(chamadas.escritas).toBe(1);
    });

    it("trata timeout de recibo como desconhecido, espera a mesma transação e confirma quando minerada", async () => {
        const { blockchain, estado, chamadas, confirmar } = blockchainFalsa();
        estado.recibo = expirar;

        await esperarCodigo(registrarLeitura(blockchain, leitura()), 504, /reenvie a mesma leitura/);
        expect(chamadas.escritas).toBe(1);

        // Reenvio com a transação ainda pendente: nada de segunda transmissão.
        await esperarCodigo(registrarLeitura(blockchain, leitura()), 504);
        expect(chamadas.escritas).toBe(1);
        expect(chamadas.esperas).toBe(2);

        confirmar(leitura());
        const resultado = await registrarLeitura(blockchain, leitura());
        expect(resultado).toEqual({ estado: "ja-registrada", hashTransacao: null, hashDados: calcularHashDados(leitura()) });
        expect(chamadas.escritas).toBe(1);
    });

    it("devolve o hash original quando a transação pendente confirma num reenvio", async () => {
        const { blockchain, estado, chamadas } = blockchainFalsa();
        estado.recibo = expirar;
        await esperarCodigo(registrarLeitura(blockchain, leitura()), 504);

        estado.recibo = async () => ({ status: "success" });
        const resultado = await registrarLeitura(blockchain, leitura());
        expect(resultado.estado).toBe("registrada");
        expect(resultado.hashTransacao).toBe(`0x${"1".padStart(64, "0")}`);
        expect(chamadas.escritas).toBe(1);
    });

    it("envia de novo quando o nó esqueceu a transação pendente", async () => {
        const { blockchain, estado, chamadas } = blockchainFalsa();
        estado.recibo = expirar;
        await esperarCodigo(registrarLeitura(blockchain, leitura()), 504);

        estado.transacoesConhecidas.clear();
        estado.recibo = async () => ({ status: "success" });
        const resultado = await registrarLeitura(blockchain, leitura());
        expect(resultado.estado).toBe("registrada");
        expect(chamadas.escritas).toBe(2);
    });

    it("confirma sem transação o reenvio exato da última leitura confirmada", async () => {
        const { blockchain, chamadas, confirmar } = blockchainFalsa();
        confirmar(leitura());

        const resultado = await registrarLeitura(blockchain, leitura());
        expect(resultado.estado).toBe("ja-registrada");
        expect(chamadas.simulacoes).toBe(0);
        expect(chamadas.escritas).toBe(0);
    });

    it("trata outra leitura com a sequência já confirmada como conflito, não como sucesso", async () => {
        const { blockchain, chamadas, confirmar } = blockchainFalsa();
        confirmar(leitura());

        await esperarCodigo(registrarLeitura(blockchain, leitura({ energiaWh: 5300n })), 409, /conflito de sequência/);
        expect(chamadas.escritas).toBe(0);
    });

    it("recusa sequência atrás do estado confirmado", async () => {
        const { blockchain, chamadas, confirmar } = blockchainFalsa();
        confirmar(leitura({ sequencia: 6n }));

        await esperarCodigo(registrarLeitura(blockchain, leitura()), 409, /está atrás/);
        expect(chamadas.escritas).toBe(0);
    });

    it("recusa contador de energia menor e timestamp que não aumenta antes de simular", async () => {
        const { blockchain, estado, chamadas } = blockchainFalsa();
        estado.medidor.ultimaEnergiaWh = 6000n;
        await esperarCodigo(registrarLeitura(blockchain, leitura()), 409, /contador de energia diminuiu/);

        estado.medidor.ultimaEnergiaWh = 0n;
        await esperarCodigo(registrarLeitura(blockchain, leitura({ timestamp: estado.medidor.ultimoTimestamp })), 409, /timestamp/);
        expect(chamadas.simulacoes).toBe(0);
    });

    it("trata revert do contrato como 422 definitivo e falha de RPC como 502 transitório", async () => {
        const { blockchain, estado, chamadas } = blockchainFalsa();
        estado.erroSimulacao = erroRevert("ViolacaoJaDetectada");
        await esperarCodigo(registrarLeitura(blockchain, leitura()), 422, /ViolacaoJaDetectada/);

        estado.erroSimulacao = new Error("connection refused");
        await esperarCodigo(registrarLeitura(blockchain, leitura()), 502);
        expect(chamadas.escritas).toBe(0);
    });

    it("resolve como ja-registrada o recibo revertido por um envio idêntico em paralelo", async () => {
        const { blockchain, estado, confirmar } = blockchainFalsa();
        estado.recibo = async () => {
            confirmar(leitura());
            return { status: "reverted" };
        };

        const resultado = await registrarLeitura(blockchain, leitura());
        expect(resultado.estado).toBe("ja-registrada");
    });

    it("trata como transitório o recibo revertido que não mudou o estado", async () => {
        const { blockchain, estado } = blockchainFalsa();
        estado.recibo = async () => ({ status: "reverted" });

        await esperarCodigo(registrarLeitura(blockchain, leitura()), 502, /reverteu/);
    });
});
