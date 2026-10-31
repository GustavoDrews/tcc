export interface Leitura {
    timestamp: bigint;
    tensaoMv: bigint;
    correnteMa: bigint;
    potenciaAtivaMw: bigint;
    energiaWh: bigint;
    fatorPotencia: number;
    sequencia: bigint;
    violacaoDetectada: boolean;
    hashDados: `0x${string}`;
}

export interface Medidor {
    id: bigint;
    idDispositivo: `0x${string}`;
    identidadeDispositivo: `0x${string}`;
    chavePublica: `0x${string}`;
    ativo: boolean;
    registradoEm: bigint;
    // Só informativa (major * 10000 + minor * 100 + patch).
    versaoFirmware: bigint;
    violacaoDetectada: boolean;
    ultimaSequencia: bigint;
    ultimoTimestamp: bigint;
    ultimaEnergiaWh: bigint;
}

// Vale em `efetivaEm`, ou antes se o cliente atual aceitar. `cliente` zero = nenhuma troca pendente.
export interface TrocaCliente {
    cliente: `0x${string}`;
    propostaEm: bigint;
    efetivaEm: bigint;
}

export interface Cobranca {
    id: bigint;
    idMedidor: bigint;
    cliente: `0x${string}`;
    inicioPeriodo: bigint;
    fimPeriodo: bigint;
    indiceLeituraInicial: bigint;
    indiceLeituraFinal: bigint;
    consumoWh: bigint;
    tarifaWeiPorWh: bigint;
    valorWei: bigint;
    vencimento: bigint;
    paga: boolean;
    criadaEm: bigint;
    pagaEm: bigint;
    cancelada: boolean;
}
