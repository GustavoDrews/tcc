import { describe, expect, it } from "vitest";
import { createRegistryPublicClient } from "../blockchain/clients";
import { contractErrorMessage } from "../blockchain/errors";
import { loadCustomerContext, submitCustomerChangeAcceptance } from "../blockchain/registry";
import { createAnvilProvider, deployRegistry } from "../test/anvil";

// Contrato próprio por execução: o cliente atual aceita a transferência proposta pela distribuidora.
describe("Transferência do medidor (Anvil)", () => {
  it("só o cliente atual aceita, e a carteira exibida precisa ser a proposta", async () => {
    const chain = await deployRegistry();
    const [current, next, other] = [chain.accounts[1], chain.accounts[2], chain.accounts[3]];
    const meterId = await chain.registerMeter("TRANSFER-1", { customer: current });
    await chain.ownerWrite("proposeMeterCustomer", [meterId, next]);

    const publicClient = createRegistryPublicClient(chain.config);
    const [pending] = (await loadCustomerContext(publicClient, chain.config, current)).meters;
    expect(pending.customerChange.customer).toBe(next);
    expect(pending.customerChange.effectiveAt).toBeGreaterThan(pending.customerChange.proposedAt);

    const accept = (account: `0x${string}`, wallet: `0x${string}`) =>
      submitCustomerChangeAcceptance(publicClient, chain.config, account, createAnvilProvider(), meterId, wallet, () => undefined);
    const refusal = async (promise: Promise<unknown>) => {
      try { await promise; return null; } catch (error) { return contractErrorMessage(error); }
    };
    expect(await refusal(accept(other, next))).toContain("não é a cliente");
    expect(await refusal(accept(current, other))).toContain("alterou a transferência");

    await accept(current, next);
    expect((await loadCustomerContext(publicClient, chain.config, current)).meters).toHaveLength(0);
    const [moved] = (await loadCustomerContext(publicClient, chain.config, next)).meters;
    expect(moved.meter.id).toBe(meterId);
    expect(moved.customerChange.customer).toBe("0x0000000000000000000000000000000000000000");
    expect(await refusal(accept(next, next))).toContain("Não há mais transferência pendente");
  });
});
