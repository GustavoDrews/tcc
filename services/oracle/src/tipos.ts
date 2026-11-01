import type { Address, Hash, Hex } from "viem";

/** Corpo de `POST /leituras` como o ESP32 envia (inteiros grandes em texto decimal). */
export interface PedidoLeitura {
    idMedidor: string;
    idDispositivo: string;
    sequencia: string;
    timestamp: string;
    tensaoMv: string;
    correnteMa: string;
    potenciaAtivaMw: string;
    energiaWh: string;
    fatorPotencia: number;
    violacaoDetectada: boolean;
    assinatura: string;
}

/** Leitura depois de `validarPayloadLeitura`: inteiros on-chain em `bigint` e o dispositivo também em `bytes32`. */
export interface LeituraValidada {
    idMedidor: bigint;
    idDispositivo: string;
    idDispositivoBytes32: Hex;
    sequencia: bigint;
    timestamp: bigint;
    tensaoMv: bigint;
    correnteMa: bigint;
    potenciaAtivaMw: bigint;
    energiaWh: bigint;
    fatorPotencia: number;
    violacaoDetectada: boolean;
    assinatura: string;
}

/** Pedido de `POST /ativacao` validado: chave Ed25519, token de uso único, prova e CSR P-256. */
export interface AtivacaoValidada {
    idMedidor: bigint;
    idDispositivo: string;
    idDispositivoBytes32: Hex;
    chavePublica: Hex;
    tokenAtivacao: string;
    prova: string;
    csrTls: string;
}

export interface ConfigOracle {
    urlRpc: string;
    chavePrivada: Hex;
    enderecoRegistro: Address;
    porta: number;
    portaAtivacao: number;
    hostEscuta: string;
    tlsCaminhoCert: string;
    tlsCaminhoChave: string;
    tlsCaminhoCaCliente: string;
    dirCsrAtivacao: string;
    caminhoTokensAtivacao: string;
    validadeTokenAtivacaoSegundos: number;
    prazoTransacaoMs: number;
}

/** 201 com `registrada`, 200 com `ja-registrada`. */
export interface RespostaLeitura {
    sucesso: true;
    estado: "registrada" | "ja-registrada";
    hashTransacao: Hash | null;
    idDispositivo: string;
    sequencia: string;
}

export interface RespostaConfigDispositivo {
    sucesso: true;
    idMedidor: string;
    // false depois de uma violação = a distribuidora regularizou e o dispositivo pode soltar a trava dele.
    violacaoDetectada: boolean;
}

export interface RespostaAtivacao {
    sucesso: true;
    idDispositivo: string;
    idMedidor: string;
    provisionado: true;
}

/** O ESP32 decide pelo código HTTP, não pelo texto. */
export interface RespostaErro {
    sucesso: false;
    erro: string;
}
