import { describe, expect, it } from "vitest";
import { createRegistryPublicClient } from "../blockchain/clients";
import { resolveBlockchainConfig } from "../blockchain/config";
import { contractErrorMessage } from "../blockchain/errors";
import { loadCustomerContext, loadUpdateHistory, submitMeterDecision, type MeterDecision } from "../blockchain/registry";
import { createAnvilProvider } from "../test/anvil";

// Cenário do Seed: medidor 1 (cliente A) com proposta comum 1.1.0 e intervalo de 12 h;
// medidor 2 (cliente B) com atualização de segurança 1.2.0 em aviso de 7 dias.
const CLIENT_A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const CLIENT_B = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const CLIENT_C = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";

function setup() {
  const config = resolveBlockchainConfig(import.meta.env.VITE_ANVIL_RPC_URL, import.meta.env.VITE_ENERGY_REGISTRY_ADDRESS);
  const publicClient = createRegistryPublicClient(config);
  const decide = (account: `0x${string}`, decision: MeterDecision, meterId: bigint, proposed: bigint) =>
    submitMeterDecision(publicClient, config, account, createAnvilProvider(), decision, meterId, proposed, () => undefined);
  return { config, publicClient, decide };
}

async function refusal(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return contractErrorMessage(error);
  }
}

describe("Decisões do cliente sobre atualizações (Anvil, cenário do Seed)", () => {
  it("carrega as propostas pendentes com as notas da versão", async () => {
    const { config, publicClient } = setup();
    const a = await loadCustomerContext(publicClient, config, CLIENT_A);
    const [meter] = a.meters;
    expect(meter.meter.firmwareVersion).toBe(10_000n);
    expect(meter.firmwareProposal.version).toBe(10_100n);
    expect(meter.firmwareProposal.enforceableAt).toBe(0n);
    expect(meter.proposedFirmware?.description).toContain("Wi-Fi");
    expect(meter.intervalProposal).toMatchObject({ exists: true, intervalSeconds: 43_200n });
    expect(a.chainTimestamp).toBeGreaterThan(0n);

    const b = await loadCustomerContext(publicClient, config, CLIENT_B);
    expect(b.meters[0].firmwareProposal.enforceableAt).toBeGreaterThan(b.chainTimestamp);
  });

  it("só o cliente do medidor decide; segurança não pode ser recusada nem aplicada antes do aviso", async () => {
    const { decide } = setup();
    expect(await refusal(decide(CLIENT_B, "approveMeterFirmware", 1n, 10_100n))).toContain("não é a cliente");
    expect(await refusal(decide(CLIENT_B, "rejectMeterFirmware", 2n, 10_200n))).toContain("não podem ser recusadas");
    expect(await refusal(decide(CLIENT_C, "enforceMeterFirmware", 2n, 10_200n))).toContain("ainda não terminou");
  });

  it("aprovar aplica a nova versão; recusar mantém o intervalo; o histórico registra as decisões", async () => {
    const { config, publicClient, decide } = setup();
    expect(await refusal(decide(CLIENT_A, "approveMeterFirmware", 1n, 10_200n))).toContain("alterou a proposta");
    await decide(CLIENT_A, "approveMeterFirmware", 1n, 10_100n);
    await decide(CLIENT_A, "rejectMeterReportInterval", 1n, 43_200n);

    const [meter] = (await loadCustomerContext(publicClient, config, CLIENT_A)).meters;
    expect(meter.meter.firmwareVersion).toBe(10_100n);
    expect(meter.firmware?.version).toBe(10_100n);
    expect(meter.firmwareProposal.version).toBe(0n);
    expect(meter.intervalProposal.exists).toBe(false);
    expect(meter.reportIntervalSeconds).toBe(0n);

    const history = await loadUpdateHistory(publicClient, config, 1n);
    expect(history.slice(0, 2).map((event) => event.kind)).toEqual(["interval-rejected", "approved"]);
    expect(history.some((event) => event.kind === "proposed" && event.value === 10_100n)).toBe(true);

    expect(await refusal(decide(CLIENT_A, "approveMeterFirmware", 1n, 10_100n))).toContain("Não há mais proposta pendente");
  });
});
