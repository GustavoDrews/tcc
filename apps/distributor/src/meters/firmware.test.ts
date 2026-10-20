import { describe, expect, it } from "vitest";
import { firmware, meterView } from "../test/fixtures";
import {
  MAX_DESCRIPTION_BYTES,
  emptyFirmwareDraft,
  formatFirmwareVersion,
  parseFirmwareHash,
  parseFirmwareVersion,
  parseReportIntervalMinutes,
  sha256OfFile,
  updateState,
  validateFirmwareDraft
} from "./firmware";

describe("versão de firmware (mesma codificação do ESP32 e do publish-firmware.py)", () => {
  it("converte semver ↔ número on-chain", () => {
    expect(parseFirmwareVersion("1.0.0")).toBe(10000n);
    expect(parseFirmwareVersion("v1.2.3")).toBe(10203n);
    expect(formatFirmwareVersion(10203n)).toBe("v1.2.3");
  });

  it("rejeita formatos inválidos e componentes acima de 99", () => {
    for (const text of ["", "1.0", "1.100.0", "1.0.100", "0.0.0", "1.0.0-rc", "abc"]) {
      expect(parseFirmwareVersion(text)).toBeNull();
    }
  });
});

describe("registro de versão", () => {
  const valid = { version: "1.0.0", hash: "ab".repeat(32), securityVersion: "1", description: "Leituras mais estáveis." };

  it("aceita impressão digital com ou sem 0x e rejeita zero ou tamanho errado", () => {
    expect(parseFirmwareHash("AB".repeat(32))).toBe(`0x${"ab".repeat(32)}`);
    expect(parseFirmwareHash(`0x${"00".repeat(32)}`)).toBeNull();
    expect(parseFirmwareHash("ab".repeat(31))).toBeNull();
  });

  it("calcula o SHA-256 do pacote localmente", async () => {
    expect(await sha256OfFile(new Blob(["abc"]))).toBe("0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("valida o rascunho contra o catálogo", () => {
    expect(validateFirmwareDraft(valid, [])).toEqual({});
    expect(validateFirmwareDraft(valid, [firmware(10000n)]).version).toContain("já está no catálogo");
    const errors = validateFirmwareDraft({ ...emptyFirmwareDraft, securityVersion: "0" }, []);
    expect(Object.keys(errors).sort()).toEqual(["description", "hash", "securityVersion", "version"]);
  });

  it("limita as notas em bytes UTF-8, como o contrato", () => {
    expect(validateFirmwareDraft({ ...valid, description: "a".repeat(MAX_DESCRIPTION_BYTES) }, [])).toEqual({});
    // 81 "ç" = 162 bytes: passa no limite de caracteres, mas não no de bytes.
    expect(validateFirmwareDraft({ ...valid, description: "ç".repeat(81) }, []).description).toContain("no máximo");
    expect(validateFirmwareDraft({ ...valid, description: "   " }, []).description).toBeTruthy();
  });
});

describe("intervalo de envio", () => {
  it("converte minutos em segundos dentro dos limites do contrato", () => {
    expect(parseReportIntervalMinutes("")).toBe(0n);
    expect(parseReportIntervalMinutes("1")).toBe(60n);
    expect(parseReportIntervalMinutes("10080")).toBe(604800n);
    expect(parseReportIntervalMinutes("10081")).toBeNull();
    expect(parseReportIntervalMinutes("1.5")).toBeNull();
  });
});

describe("situação de atualização do medidor", () => {
  const now = 1_000_000n;

  it("sem proposta, compara a versão vigente com a informada pelo medidor", () => {
    expect(updateState(meterView({ id: 1n, firmware: null }), now).kind).toBe("unassigned");
    expect(updateState(meterView({ id: 1n, firmware: firmware(10100n) }), now).kind).toBe("unknown");
    expect(updateState(meterView({ id: 1n, firmware: firmware(10100n), runningFirmwareVersion: 10000n }), now).kind).toBe("installing");
    expect(updateState(meterView({ id: 1n, firmware: firmware(10100n), runningFirmwareVersion: 10100n }), now).kind).toBe("updated");
  });

  it("proposta comum aguarda o cliente; de segurança passa por aviso e depois fica liberada", () => {
    expect(updateState(meterView({ id: 1n, firmwareProposal: { version: 10100n, proposedAt: 1n } }), now))
      .toEqual({ kind: "awaiting-customer", version: 10100n });
    expect(updateState(meterView({ id: 1n, firmwareProposal: { version: 10200n, proposedAt: 1n, enforceableAt: now + 1n } }), now))
      .toEqual({ kind: "security-notice", version: 10200n, enforceableAt: now + 1n });
    expect(updateState(meterView({ id: 1n, firmwareProposal: { version: 10200n, proposedAt: 1n, enforceableAt: now } }), now).kind)
      .toBe("security-ready");
  });
});
