import { describe, expect, it } from "vitest";
import { criarClientePublicoRegistro } from "../blockchain/conexoes";
import { mensagemErroContrato } from "../blockchain/erros";
import { carregarContextoCliente, enviarAceiteTrocaCliente } from "../blockchain/registro";
import { criarProvedorAnvil, implantarRegistro } from "../test/anvil";

// Contrato próprio por execução: o cliente atual aceita a transferência proposta pela distribuidora.
describe("Transferência do medidor (Anvil)", () => {
  it("só o cliente atual aceita, e a carteira exibida precisa ser a proposta", async () => {
    const chain = await implantarRegistro();
    const [atual, proximo, outro] = [chain.accounts[1], chain.accounts[2], chain.accounts[3]];
    const idMedidor = await chain.registrarMedidor("TRANSFER-1", { cliente: atual });
    await chain.escritaOwner("proporClienteMedidor", [idMedidor, proximo]);

    const clientePublico = criarClientePublicoRegistro(chain.config);
    const [pendente] = (await carregarContextoCliente(clientePublico, chain.config, atual)).medidores;
    expect(pendente.trocaCliente.cliente).toBe(proximo);
    expect(pendente.trocaCliente.efetivaEm).toBeGreaterThan(pendente.trocaCliente.propostaEm);

    const aceitar = (conta: `0x${string}`, carteira: `0x${string}`) =>
      enviarAceiteTrocaCliente(clientePublico, chain.config, conta, criarProvedorAnvil(), idMedidor, carteira, () => undefined);
    const recusa = async (promessa: Promise<unknown>) => {
      try { await promessa; return null; } catch (erro) { return mensagemErroContrato(erro); }
    };
    expect(await recusa(aceitar(outro, proximo))).toContain("não é a cliente");
    expect(await recusa(aceitar(atual, outro))).toContain("alterou a transferência");

    await aceitar(atual, proximo);
    expect((await carregarContextoCliente(clientePublico, chain.config, atual)).medidores).toHaveLength(0);
    const [movido] = (await carregarContextoCliente(clientePublico, chain.config, proximo)).medidores;
    expect(movido.medidor.id).toBe(idMedidor);
    expect(movido.trocaCliente.cliente).toBe("0x0000000000000000000000000000000000000000");
    expect(await recusa(aceitar(proximo, proximo))).toContain("Não há mais transferência pendente");
  });
});
