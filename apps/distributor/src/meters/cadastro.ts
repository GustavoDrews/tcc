import { getAddress, isAddress, stringToHex, type Address, type Hash, type Hex } from "viem";
import { lerVersaoFirmware } from "./firmware";
import { classificarFalha, type FalhaClassificada } from "../blockchain/erros";
import { idMedidorRegistrado, type EscritaRegistro, type FaseEscrita, type ResultadoEscrita } from "../blockchain/registro";

export interface RascunhoCadastro {
  idDispositivo: string;
  identidadeDispositivo: string;
  versaoFirmware: string;
  cliente: string;
}

export const rascunhoVazio: RascunhoCadastro = { idDispositivo: "", identidadeDispositivo: "", versaoFirmware: "", cliente: "" };

export type ErrosRascunho = Partial<Record<keyof RascunhoCadastro, string>>;

const codificador = new TextEncoder();

function validarTextoBytes32(valor: string, rotulo: string): string | undefined {
  const aparado = valor.trim();
  if (!aparado) return `Informe ${rotulo}.`;
  // O contrato grava bytes32: o limite é de 32 bytes UTF-8, não de 32 caracteres.
  const tamanho = codificador.encode(aparado).length;
  if (tamanho > 32) return `${rotulo[0].toUpperCase()}${rotulo.slice(1)} excede o tamanho máximo (32 caracteres; letras acentuadas ocupam mais espaço).`;
  return undefined;
}

// Mesmo formato exigido pelo Oracle (PADRAO_ID_DISPOSITIVO em services/oracle/src/validacao.ts): um ID fora dele seria
// recusado no enrollment e no certificado mTLS do medidor.
const PADRAO_ID_DISPOSITIVO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

export function codificarBytes32(valor: string): Hex {
  return stringToHex(valor.trim(), { size: 32 });
}

export function validarIdentificacao(rascunho: RascunhoCadastro, idsDispositivosRegistrados: readonly Hex[]): ErrosRascunho {
  const erros: ErrosRascunho = {};
  const erroIdDispositivo = validarTextoBytes32(rascunho.idDispositivo, "o ID do dispositivo");
  if (erroIdDispositivo) erros.idDispositivo = erroIdDispositivo;
  else if (!PADRAO_ID_DISPOSITIVO.test(rascunho.idDispositivo.trim())) {
    erros.idDispositivo = "Use de 1 a 32 caracteres: letras, números, ponto, hífen ou sublinhado, começando por letra ou número.";
  } else if (idsDispositivosRegistrados.some((id) => id.toLowerCase() === codificarBytes32(rascunho.idDispositivo).toLowerCase())) {
    erros.idDispositivo = "Já existe um medidor com este ID de dispositivo.";
  }
  const erroIdentidade = validarTextoBytes32(rascunho.identidadeDispositivo, "a identidade do dispositivo");
  if (erroIdentidade) erros.identidadeDispositivo = erroIdentidade;
  return erros;
}

// A versão é só informativa (o contrato não a usa para aceitar leituras), mas precisa estar no formato x.y.z.
export function validarFirmware(rascunho: RascunhoCadastro): ErrosRascunho {
  if (!rascunho.versaoFirmware.trim()) return { versaoFirmware: "Informe a versão do firmware gravado no dispositivo." };
  if (lerVersaoFirmware(rascunho.versaoFirmware) === null) {
    return { versaoFirmware: "Use o formato 1.2.3 (depois do primeiro ponto, cada parte vai até 99)." };
  }
  return {};
}

export function validarCliente(rascunho: RascunhoCadastro): ErrosRascunho {
  const cliente = rascunho.cliente.trim();
  if (!cliente) return {};
  if (!isAddress(cliente)) return { cliente: "Endereço Ethereum inválido (formato 0x + 40 hexadecimais)." };
  if (/^0x0{40}$/i.test(cliente)) return { cliente: "O endereço zero não é uma carteira válida." };
  return {};
}

export type ChaveEtapa = "cadastrar" | "cliente";

export type EstadoEtapa =
  | { estado: "pendente" }
  | { estado: "ignorada" }
  | { estado: "rodando"; fase: FaseEscrita["fase"]; hash?: Hash }
  | { estado: "confirmada"; hash?: Hash; nota?: string }
  | { estado: "falhou"; falha: FalhaClassificada };

export interface ProgressoCadastro {
  idMedidor: bigint | null;
  identidade: { idDispositivo: Hex; identidadeDispositivo: Hex; versaoFirmware: bigint } | null;
  cliente: Address | null;
  passos: Record<ChaveEtapa, EstadoEtapa>;
}

export const rotulosPasso: Record<ChaveEtapa, string> = {
  cadastrar: "Registrar medidor",
  cliente: "Associar cliente"
};

export const ordemPassos: ChaveEtapa[] = ["cadastrar", "cliente"];

export function planejarCadastro(rascunho: RascunhoCadastro, idMedidorRetomado: bigint | null = null): ProgressoCadastro {
  const cliente = rascunho.cliente.trim() ? getAddress(rascunho.cliente.trim()) : null;
  return {
    idMedidor: idMedidorRetomado,
    identidade: idMedidorRetomado === null
      ? {
        idDispositivo: codificarBytes32(rascunho.idDispositivo),
        identidadeDispositivo: codificarBytes32(rascunho.identidadeDispositivo),
        versaoFirmware: lerVersaoFirmware(rascunho.versaoFirmware) ?? 0n
      }
      : null,
    cliente,
    passos: {
      cadastrar: idMedidorRetomado === null ? { estado: "pendente" } : { estado: "confirmada", nota: `Medidor #${idMedidorRetomado} já registrado` },
      cliente: cliente ? { estado: "pendente" } : { estado: "ignorada" }
    }
  };
}

export interface DependenciasCadastro {
  enviar: (acao: EscritaRegistro, onFase: (fase: FaseEscrita) => void) => Promise<ResultadoEscrita>;
  // Estado on-chain atual do medidor: permite retomar sem repetir uma etapa que já entrou.
  lerEstadoMedidor: (idMedidor: bigint) => Promise<{ cliente: Address | null }>;
  encontrarRecibo: (hash: Hash) => Promise<ResultadoEscrita["recibo"] | null>;
  onProgresso: (progresso: ProgressoCadastro) => void;
}

export function isCadastroCompleto(progresso: ProgressoCadastro): boolean {
  return ordemPassos.every((chave) => ["confirmada", "ignorada"].includes(progresso.passos[chave].estado));
}

export function hasFalhaRecuperavel(progresso: ProgressoCadastro): boolean {
  return ordemPassos.some((chave) => {
    const passo = progresso.passos[chave];
    return passo.estado === "falhou" && passo.falha.recuperavel;
  });
}

// Executa as etapas pendentes em ordem e para na primeira falha: a associação do cliente depende do idMedidor do registro.
// Etapas confirmadas nunca são repetidas; registrarMedidor não é reenviado quando o medidor já existe.
export async function executarCadastro(inicial: ProgressoCadastro, dependencias: DependenciasCadastro): Promise<ProgressoCadastro> {
  let progresso = inicial;
  const atualizarItem = (chave: ChaveEtapa, status: EstadoEtapa, idMedidor = progresso.idMedidor) => {
    progresso = { ...progresso, idMedidor, passos: { ...progresso.passos, [chave]: status } };
    dependencias.onProgresso(progresso);
  };

  for (const chave of ordemPassos) {
    const passo = progresso.passos[chave];
    if (passo.estado === "confirmada" || passo.estado === "ignorada") continue;

    // Resultado desconhecido: confere o hash anterior antes de qualquer reenvio.
    if (passo.estado === "falhou" && passo.falha.tipo === "resultado-desconhecido" && passo.falha.hash) {
      const recibo = await dependencias.encontrarRecibo(passo.falha.hash);
      if (recibo?.status === "success") {
        atualizarItem(chave, { estado: "confirmada", hash: passo.falha.hash }, chave === "cadastrar" ? idMedidorRegistrado(recibo) : progresso.idMedidor);
        continue;
      }
      if (recibo === null) {
        // Ainda sem receipt: a transação anterior pode entrar depois; não reenviar até haver resposta do nó.
        atualizarItem(chave, { estado: "falhou", falha: passo.falha });
        return progresso;
      }
    }

    if (chave !== "cadastrar" && progresso.idMedidor !== null) {
      const atual = await dependencias.lerEstadoMedidor(progresso.idMedidor);
      if (chave === "cliente" && atual.cliente && progresso.cliente && atual.cliente.toLowerCase() === progresso.cliente.toLowerCase()) {
        atualizarItem(chave, { estado: "confirmada", nota: "Cliente já associado" });
        continue;
      }
    }

    const acao = acaoPara(chave, progresso);
    try {
      const resultado = await dependencias.enviar(acao, (fase) => atualizarItem(chave, { estado: "rodando", fase: fase.fase, ...("hash" in fase ? { hash: fase.hash } : {}) }));
      atualizarItem(chave, { estado: "confirmada", hash: resultado.hash }, chave === "cadastrar" ? idMedidorRegistrado(resultado.recibo) : progresso.idMedidor);
    } catch (erro) {
      atualizarItem(chave, { estado: "falhou", falha: classificarFalha(erro) });
      return progresso;
    }
  }
  return progresso;
}

function acaoPara(chave: ChaveEtapa, progresso: ProgressoCadastro): EscritaRegistro {
  if (chave === "cadastrar") {
    if (!progresso.identidade) throw new Error("Dados de identificação ausentes.");
    return { functionName: "registrarMedidor", args: [progresso.identidade.idDispositivo, progresso.identidade.identidadeDispositivo, progresso.identidade.versaoFirmware] };
  }
  if (progresso.idMedidor === null) throw new Error("Medidor ainda não registrado.");
  if (!progresso.cliente) throw new Error("Cliente não informado.");
  return { functionName: "setClienteMedidor", args: [progresso.idMedidor, progresso.cliente] };
}
